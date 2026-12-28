/**
 * The daily traffic of every proxy, from the Apigee Analytics `stats` API (LOT-021, #32, ADR 0003 decisions 3 and 4).
 *
 * A proxy read as having no call may be deleted by somebody, so a number is given only when it was read. Everything
 * else is `AnalyticsUnavailable` with its reason, or `complete: false`; no figure is ever a default.
 *
 * What the reference documents
 * (https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get): the
 * parameters sent below, `timeRange` in GMT as `MM/DD/YYYY HH:MM~MM/DD/YYYY HH:MM`, `limit` and `offset`, the
 * permission `apigee.environments.getStats`. Limits (https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits):
 * 100 calls a minute, 92 days a request. Data "may take up to 10 minutes" to appear
 * (https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance).
 * What it does not document is listed in `docs/analytics.md`.
 */
import type {
  UsageSeries,
  RawStats,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import {
  APIGEE_EXPLORER_CONFIG_DEFAULTS,
  UsageDay,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { AccessTokenProvider, createAdcTokenProvider } from './auth';
import {
  AnalyticsUnavailable,
  ApigeeAuthError,
  ApigeeNotFoundError,
  ApigeeRequestError,
  ApigeeResponseError,
} from './errors';
import { ApigeeHttp, ApigeeLogger } from './http';
import { Clock, RateLimiter, systemClock } from './rateLimiter';
import { createReads } from './reads';
import { STATS_PAGE } from './requests';
import { ApigeeTransport, fetchTransport } from './transport';

/** "The maximum time range of a synchronous report is 92 days for Apigee" (the limits page). */
const MAX_RANGE_DAYS = 92;
/** A listing longer than this is partial: 20,000 proxies in one environment. */
const MAX_PAGES = 20;
const DAY_MS = 86_400_000;

/** The traffic of one environment over a range. */
export interface UsageRead {
  /** One series per proxy that has a bucket, newest day first; the day that was not over says `partial`. */
  series: UsageSeries[];
  /** False when a proxy or a day may be missing from `series`: nothing may then be concluded from an absence. */
  complete: boolean;
  /** With `complete: false`: why, for an operator. */
  because?: string[];
  /** The first day asked for, and the instant the range ends at. */
  from: string;
  to: string;
}

/** Where the traffic comes from. */
export interface UsageSource {
  /** The days from that of `from` (00:00 UTC) to `to`; a `to` at midnight ends the day before. */
  collectUsage(
    organization: string,
    environment: string,
    range: { from: Date; to: Date; signal?: AbortSignal },
  ): Promise<UsageRead>;
}

export interface ApigeeUsageSourceOptions {
  baseUrl?: string;
  /** `apigeeExplorer.apigee.rateLimits.analyticsPerMinute`; default 30, the documented limit being 100. */
  analyticsPerMinute?: number;
  tokenProvider?: AccessTokenProvider;
  transport?: ApigeeTransport;
  logger?: ApigeeLogger;
  clock?: Clock;
  random?: () => number;
  requestTimeoutMs?: number;
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Each request sent, for the run log. */
  onRequest?: () => void;
  /** `limit` of a request; default 1000. */
  pageSize?: number;
}

const two = (n: number) => String(n).padStart(2, '0');
/** `MM/DD/YYYY HH:MM` in GMT. */
const stamp = (at: Date) =>
  `${two(at.getUTCMonth() + 1)}/${two(
    at.getUTCDate(),
  )}/${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(
    at.getUTCMinutes(),
  )}`;

interface Slice {
  timeRange: string;
  /** Days since 1970, both included. */
  first: number;
  last: number;
}

const dayNumber = (ms: number) => Math.floor(ms / DAY_MS);
const isoDay = (day: number) =>
  new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The range in slices of at most 92 days, oldest first. */
function slices(start: number, end: number): Slice[] {
  const out: Slice[] = [];
  for (let at = start; at <= end; at += MAX_RANGE_DAYS * DAY_MS) {
    const next = at + MAX_RANGE_DAYS * DAY_MS;
    // "Do not use 24:00": the last minute of the last day.
    const until = next > end ? end : next - 60_000;
    out.push({
      timeRange: `${stamp(new Date(at))}~${stamp(new Date(until))}`,
      first: dayNumber(at),
      last: dayNumber(until),
    });
  }
  return out;
}

/** A count as the API writes one ("39.0"); undefined for anything else. */
function count(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?([eE]\+?\d+)?$/.test(value)) {
    return undefined;
  }
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A row of no proxy: what the API could not attribute, or did not list by name. */
const NOT_SET = '(not set)';
const OTHER = '(other)';
const METRICS = ['sum(message_count)', 'sum(is_error)'] as const;

/** The days of one row, each with both figures; a string when the row cannot be read whole. */
function rowDays(
  metrics: NonNullable<
    NonNullable<
      NonNullable<RawStats['environments']>[number]['dimensions']
    >[number]['metrics']
  >,
  slice: Slice,
): Map<number, { requests: number; errors: number }> | string {
  const figures = METRICS.map(() => new Map<number, number>());
  for (const metric of metrics) {
    const at = METRICS.indexOf(metric.name as (typeof METRICS)[number]);
    if (at < 0) continue;
    for (const value of metric.values ?? []) {
      if (typeof value === 'string') return 'a value has no time';
      const day = dayNumber(value.timestamp);
      // Not milliseconds, or not what was asked: either way the day is not known.
      if (!(day >= slice.first && day <= slice.last)) {
        return 'a value is of a day outside the range asked';
      }
      const n = count(value.value);
      if (n === undefined) return 'a value is not a count';
      if (figures[at].has(day)) return 'a day is given twice';
      figures[at].set(day, n);
    }
  }
  const [requests, errors] = figures;
  if (!requests.size) return 'a row holds no count of calls';
  const days = new Map<number, { requests: number; errors: number }>();
  for (const [day, n] of requests) {
    const failed = errors.get(day);
    if (failed === undefined) return 'a day has calls and no count of errors';
    days.set(day, { requests: n, errors: failed });
  }
  if (errors.size !== days.size)
    return 'a day has errors and no count of calls';
  return days;
}

interface Page {
  /** Rows received, those of no proxy included. */
  rows: number;
  /** Days received, over all rows. */
  points: number;
  proxies: Array<[string, Map<number, { requests: number; errors: number }>]>;
  /** Calls and errors of every row per day, those of no proxy included: what the total is compared with. */
  sums: Map<number, { requests: number; errors: number }>;
  other: boolean;
}

/** The total of an environment: one figure per day, or one over the range; a string says why it is neither. */
type Total =
  | { days: Map<number, { requests: number; errors: number }> }
  | { range: { requests: number; errors: number } }
  | string;

function readTotal(body: RawStats, environment: string, slice: Slice): Total {
  if (body.metaData?.errors?.length) return 'the answer reports errors';
  const env = body.environments?.find(
    e => e.name === undefined || e.name === environment,
  );
  if (!env?.metrics?.length) return 'the answer holds no figure';
  const values = METRICS.map(
    name => env.metrics!.find(m => m.name === name)?.values ?? [],
  );
  if (values.every(v => v.length === 1 && typeof v[0] === 'string')) {
    const [requests, errors] = values.map(v => count(v[0]));
    return requests === undefined || errors === undefined
      ? 'a value is not a count'
      : { range: { requests, errors } };
  }
  const days = rowDays(env.metrics, slice);
  return typeof days === 'string' ? days : { days };
}

/** Where the total and the sum of the rows differ, over the days that were over; undefined when they do not. */
function difference(
  total: Exclude<Total, string>,
  sums: Page['sums'],
  first: number,
  last: number,
): string | undefined {
  const at = (day: number) => sums.get(day) ?? { requests: 0, errors: 0 };
  const said = (
    when: string,
    whole: { requests: number; errors: number },
    rows: { requests: number; errors: number },
  ) => {
    const what = whole.requests === rows.requests ? 'errors' : 'calls';
    const key = what === 'calls' ? 'requests' : 'errors';
    return whole[key] === rows[key]
      ? undefined
      : `${when} the environment counts ${whole[key]} ${what} and the proxies ${rows[key]}: the listing is not whole, or changed while it was read; run again (issue #175)`;
  };
  if ('range' in total) {
    const rows = { requests: 0, errors: 0 };
    for (let day = first; day <= last; day++) {
      rows.requests += at(day).requests;
      rows.errors += at(day).errors;
    }
    return said(`from ${isoDay(first)} to ${isoDay(last)}`, total.range, rows);
  }
  for (let day = first; day <= last; day++) {
    const whole = total.days.get(day);
    if (!whole && sums.has(day)) {
      return `on ${isoDay(
        day,
      )} the proxies have calls and the total of the environment has no figure; run again`;
    }
    const why = whole && said(`on ${isoDay(day)}`, whole, at(day));
    if (why) return why;
  }
  return undefined;
}

/** An answer read whole, or why it cannot be. */
function readPage(
  body: RawStats,
  environment: string,
  slice: Slice,
): Page | string {
  if (body.metaData?.errors?.length) return 'the answer reports errors';
  const page: Page = {
    rows: 0,
    points: 0,
    proxies: [],
    sums: new Map(),
    other: false,
  };
  for (const env of body.environments ?? []) {
    if (env.name !== undefined && env.name !== environment) {
      return 'the answer is about another environment';
    }
    for (const dim of env.dimensions ?? []) {
      const proxy = dim.individualNames?.[0] ?? dim.name;
      if (!proxy) return 'a row names no proxy';
      const days = rowDays(dim.metrics ?? [], slice);
      if (typeof days === 'string') return days;
      page.rows++;
      page.points += days.size;
      for (const [day, figures] of days) {
        const sum = page.sums.get(day) ?? { requests: 0, errors: 0 };
        page.sums.set(day, {
          requests: sum.requests + figures.requests,
          errors: sum.errors + figures.errors,
        });
      }
      if (proxy === OTHER) page.other = true;
      else if (proxy !== NOT_SET) page.proxies.push([proxy, days]);
    }
  }
  return page;
}

export function createApigeeUsageSource(
  options: ApigeeUsageSourceOptions = {},
): UsageSource {
  const defaults = APIGEE_EXPLORER_CONFIG_DEFAULTS;
  const clock = options.clock ?? systemClock;
  const reads = createReads(
    new ApigeeHttp({
      baseUrl: options.baseUrl ?? defaults.apigee.baseUrl,
      transport: options.transport ?? fetchTransport,
      tokenProvider: options.tokenProvider ?? createAdcTokenProvider(),
      // A limiter of its own: the Analytics quota is not the Management one.
      limiter: new RateLimiter(
        options.analyticsPerMinute ??
          defaults.apigee.rateLimits.analyticsPerMinute,
        clock,
      ),
      clock,
      random: options.random ?? Math.random,
      logger: options.logger,
      // A 90-day query took 2 to 8 s per environment (ADR 0003, M6).
      requestTimeoutMs: options.requestTimeoutMs ?? 60_000,
      maxAttempts: options.maxAttempts ?? 3,
      backoffBaseMs: options.backoffBaseMs ?? 500,
      backoffMaxMs: options.backoffMaxMs ?? 8_000,
    }),
  );

  const pageSize = options.pageSize ?? STATS_PAGE;

  /** An answer, or why the Analytics of the environment is not to be had. */
  const asked = async (
    environment: string,
    request: () => Promise<RawStats>,
  ): Promise<RawStats> => {
    try {
      return await request();
    } catch (error) {
      if (error instanceof ApigeeAuthError) {
        throw new AnalyticsUnavailable(environment, 'refused', error.message);
      }
      if (error instanceof ApigeeResponseError) {
        throw new AnalyticsUnavailable(
          environment,
          'unreadable',
          error.message,
        );
      }
      // Which status an environment without Analytics gives is not documented: any refusal of the request.
      if (
        error instanceof ApigeeNotFoundError ||
        (error instanceof ApigeeRequestError &&
          error.status !== undefined &&
          error.status !== 429 &&
          error.status < 500)
      ) {
        throw new AnalyticsUnavailable(
          environment,
          'unavailable',
          error.message,
        );
      }
      throw error;
    }
  };

  const page = async (
    organization: string,
    environment: string,
    slice: Slice,
    offset: number,
    signal: AbortSignal | undefined,
  ): Promise<Page> => {
    const body = await asked(environment, () =>
      reads.proxyStats(
        organization,
        environment,
        slice.timeRange,
        offset,
        { signal, onAttempt: options.onRequest },
        pageSize,
      ),
    );
    const read = readPage(body, environment, slice);
    if (typeof read === 'string') {
      throw new AnalyticsUnavailable(environment, 'unreadable', read);
    }
    return read;
  };

  return {
    async collectUsage(organization, environment, { from, to, signal }) {
      const nothing = (detail: string) =>
        new AnalyticsUnavailable(environment, 'nothing-said', detail);
      const start = dayNumber(from.getTime()) * DAY_MS;
      // A range that ends at midnight holds nothing of the day that starts there.
      const end =
        to.getTime() % DAY_MS === 0 ? to.getTime() - 60_000 : to.getTime();
      if (!(start <= end)) throw nothing('the range asked for is empty');

      const byProxy = new Map<string, Map<number, UsageDay>>();
      const because: string[] = [];
      const sums: Page['sums'] = new Map();
      let said = false;
      /** Proved whole for the days that were over only: nothing is concluded from the absence of a call today. */
      let closedOnly = false;
      const closed = (day: number) => (day + 1) * DAY_MS - 60_000 <= end;
      const keep = (read: Page) => {
        if (read.other) {
          because.push(
            'a row is named (other): calls of proxies that the API does not list by name',
          );
        }
        for (const [day, figures] of read.sums) {
          const sum = sums.get(day) ?? { requests: 0, errors: 0 };
          sums.set(day, {
            requests: sum.requests + figures.requests,
            errors: sum.errors + figures.errors,
          });
        }
        for (const [proxy, days] of read.proxies) {
          const kept = byProxy.get(proxy) ?? new Map<number, UsageDay>();
          byProxy.set(proxy, kept);
          for (const [day, figures] of days) {
            if (kept.has(day)) {
              throw new AnalyticsUnavailable(
                environment,
                'unreadable',
                `the day ${isoDay(day)} of "${proxy}" is given twice`,
              );
            }
            kept.set(day, {
              date: isoDay(day),
              ...figures,
              ...(closed(day) ? {} : { partial: true }),
            });
          }
        }
      };

      for (const slice of slices(start, end)) {
        const range = `from ${isoDay(slice.first)} to ${isoDay(slice.last)}`;
        /** Signs that the listing was cut: the total of the environment may still prove it whole. */
        const cuts = new Set<string>();
        let offset = 0;
        let ended = false;
        let rows = 0;
        for (let at = 0; at < MAX_PAGES && !ended; at++) {
          const read = await page(
            organization,
            environment,
            slice,
            offset,
            signal,
          );
          keep(read);
          // Nobody knows what `limit` counts: a limit reached, by rows or by days, is a sign of a cut.
          if (
            read.rows >= pageSize ||
            read.points === pageSize ||
            read.points * METRICS.length === pageSize
          ) {
            cuts.add(
              `the listing ${range} reached the limit of ${pageSize} (rows or days)`,
            );
          }
          // Rows after a short page say that something cut it.
          if (at > 0 && read.rows > 0 && rows < pageSize) {
            cuts.add(
              `rows came after a short page ${range}: the API cuts its answers below the limit asked`,
            );
          }
          ended = read.rows === 0;
          offset += read.rows;
          rows += read.rows;
        }
        if (!ended) {
          cuts.add(`the listing ${range} did not end after ${MAX_PAGES} pages`);
        }
        // Nothing at all in this slice: what it holds is not known.
        if (!rows) {
          because.push(
            `no row ${range}: nothing says whether there was traffic; check the retention of the organization and the Analytics add-on`,
          );
          continue;
        }
        said = true;

        // The total of the environment over the days that were over: what no silent cut passes.
        let last = slice.last;
        while (last >= slice.first && !closed(last)) last--;
        let unproven: string | undefined;
        if (last < slice.first) {
          unproven = `no day ${range} was over: there is no total to check against`;
        } else {
          const total = readTotal(
            await asked(environment, () =>
              reads.environmentStats(
                organization,
                environment,
                `${stamp(new Date(slice.first * DAY_MS))}~${stamp(
                  new Date((last + 1) * DAY_MS - 60_000),
                )}`,
                { signal, onAttempt: options.onRequest },
              ),
            ),
            environment,
            { ...slice, last },
          );
          unproven =
            typeof total === 'string'
              ? `the total of the environment could not be read (${total}): run again`
              : difference(total, sums, slice.first, last);
        }
        if (unproven) because.push(...cuts, unproven);
        else if (cuts.size && last < slice.last) closedOnly = true;
      }
      if (!said) throw nothing('the answer holds no row');
      const series = [...byProxy.entries()].map(([proxy, days]) => ({
        environment,
        proxy,
        // Today's calls stay even when `to` says yesterday: a day that is not over proves a use, never an absence.
        days: [...days.entries()]
          .sort(([a], [b]) => b - a)
          .map(([, day]) => day),
      }));
      return {
        series,
        complete: !because.length,
        ...(because.length ? { because } : {}),
        from: isoDay(dayNumber(start)),
        to: new Date(
          closedOnly ? dayNumber(end) * DAY_MS - 60_000 : end,
        ).toISOString(),
      };
    },
  };
}
