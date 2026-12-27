/**
 * The daily traffic of every proxy, from the Apigee Analytics `stats` API (LOT-021, #32, ADR 0003 decisions 3 and 4).
 *
 * A proxy read as having no call may be deleted by somebody, so everything here errs towards "not read": an answer
 * that cannot be read whole is refused, and a listing that may have skipped a proxy says so (`complete: false`).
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
  normalizeUsage,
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
  /** One series per proxy that has a bucket, newest day first. */
  series: UsageSeries[];
  /** False when a proxy may be missing from `series`: nothing may then be concluded from an absence. */
  complete: boolean;
}

/** Where the traffic comes from. */
export interface UsageSource {
  /** The days from that of `from` (00:00 UTC) to `to`. */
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
}

const two = (n: number) => String(n).padStart(2, '0');
/** `MM/DD/YYYY HH:MM` in GMT. */
const stamp = (at: Date) =>
  `${two(at.getUTCMonth() + 1)}/${two(
    at.getUTCDate(),
  )}/${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(
    at.getUTCMinutes(),
  )}`;

/** The range in slices of at most 92 days, oldest first. */
function slices(from: Date, to: Date): string[] {
  const out: string[] = [];
  let start = Date.UTC(
    from.getUTCFullYear(),
    from.getUTCMonth(),
    from.getUTCDate(),
  );
  while (start <= to.getTime()) {
    const next = start + MAX_RANGE_DAYS * DAY_MS;
    // "Do not use 24:00": the last minute of the last day.
    const end = next > to.getTime() ? to : new Date(next - 60_000);
    out.push(`${stamp(new Date(start))}~${stamp(end)}`);
    start = next;
  }
  return out;
}

/** Why an answer cannot be read whole; undefined when it can. */
function unreadable(body: RawStats, environment: string): string | undefined {
  if (body.metaData?.errors?.length) return 'the answer reports errors';
  for (const env of body.environments ?? []) {
    if (env.name !== undefined && env.name !== environment) {
      return 'the answer is about another environment';
    }
    for (const dim of env.dimensions ?? []) {
      if (!(dim.individualNames?.[0] ?? dim.name)) {
        return 'a row names no proxy';
      }
      let known = false;
      for (const metric of dim.metrics ?? []) {
        if (
          metric.name !== 'sum(message_count)' &&
          metric.name !== 'sum(is_error)'
        ) {
          continue;
        }
        known = true;
        for (const value of metric.values ?? []) {
          if (typeof value === 'string') return 'a value has no time';
          const count = Number(value.value);
          if (!Number.isFinite(count) || count < 0) {
            return 'a value is not a count';
          }
        }
      }
      if (!known) return 'a row holds no metric that was asked for';
    }
  }
  return undefined;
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

  const page = async (
    organization: string,
    environment: string,
    timeRange: string,
    offset: number,
    signal: AbortSignal | undefined,
  ): Promise<RawStats> => {
    let body: RawStats;
    try {
      body = await reads.proxyStats(
        organization,
        environment,
        timeRange,
        offset,
        { signal, onAttempt: options.onRequest },
      );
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
    const why = unreadable(body, environment);
    if (why) throw new AnalyticsUnavailable(environment, 'unreadable', why);
    return body;
  };

  return {
    async collectUsage(organization, environment, { from, to, signal }) {
      const byProxy = new Map<string, Map<string, UsageSeries['days'][0]>>();
      let complete = true;
      for (const timeRange of slices(from, to)) {
        let ended = false;
        for (let at = 0; at < MAX_PAGES && !ended; at++) {
          const body = await page(
            organization,
            environment,
            timeRange,
            at * STATS_PAGE,
            signal,
          );
          let added = 0;
          let again = 0;
          for (const series of normalizeUsage(environment, body)) {
            const days = byProxy.get(series.proxy) ?? new Map();
            byProxy.set(series.proxy, days);
            for (const day of series.days) {
              if (days.has(day.date)) again++;
              else added++;
              days.set(day.date, day);
            }
          }
          // Rows seen twice: the pages moved under us, and a proxy may have been skipped.
          if (again) complete = false;
          // The reference does not say that a short page is the last: one more call says so.
          ended = !added;
        }
        if (!ended) complete = false;
      }
      const series = [...byProxy.entries()].map(([proxy, days]) => ({
        environment,
        proxy,
        days: [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1)),
      }));
      return { series, complete };
    },
  };
}
