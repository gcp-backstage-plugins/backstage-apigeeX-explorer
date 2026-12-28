/** The daily traffic kept (LOT-023, #34), and from which day on every day of an environment is covered. */
import type {
  UsageSeries,
  UsageWindow,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { Knex } from './database';

/** Days kept: the 92 of the longest range, and some margin. */
export const USAGE_RETENTION_DAYS = 100;
/** How long the last call of a deleted proxy is kept. */
export const DELETED_PROXY_DAYS = 180;
/** More consecutive days than this without any call in an environment: nothing before them is taken for covered. */
export const MAX_SILENT_DAYS = 7;
const DAY_MS = 86_400_000;
const BATCH = 500;

export const dayText = (at: number) => new Date(at).toISOString().slice(0, 10);
const addDays = (day: string, n: number) =>
  dayText(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

export interface UsageEnvironment {
  environment: string;
  status: 'ok' | 'partial' | 'failed';
  errorClass?: string;
  because?: string[];
  readAt?: string;
  lastDay?: string;
  coveredFrom?: string;
  triedAt?: string;
}

/**
 * The first day from which every day is covered: `since` (what the reads reach back to without a hole), moved after
 * every silence of the whole environment. Undefined when the days up to `last` show nothing to stand on: an API that
 * has no data, for lack of retention or of the add-on, answers like an environment nobody calls.
 */
export function coveredFrom(
  since: string,
  last: string,
  daysWithCalls: string[],
): string | undefined {
  let start: string | undefined;
  let previous: string | undefined;
  for (const day of [...daysWithCalls].sort()) {
    if (day < since || day > last) continue;
    if (!previous || daysBetween(previous, day) - 1 > MAX_SILENT_DAYS) {
      start = day;
    }
    previous = day;
  }
  return previous && daysBetween(previous, last) <= MAX_SILENT_DAYS
    ? start
    : undefined;
}

export class UsageStore {
  constructor(private readonly knex: Knex) {}

  async runs(organization: string): Promise<UsageEnvironment[]> {
    const rows = await this.knex('apigee_usage_environments')
      .where({ organization })
      .orderBy('environment');
    return rows.map(r => ({
      environment: r.environment,
      status: r.status,
      ...(r.error_class ? { errorClass: r.error_class } : {}),
      ...(r.because ? { because: JSON.parse(r.because) } : {}),
      ...(r.read_at ? { readAt: new Date(r.read_at).toISOString() } : {}),
      ...(r.last_day ? { lastDay: r.last_day } : {}),
      ...(r.covered_from ? { coveredFrom: r.covered_from } : {}),
      ...(r.tried_at ? { triedAt: new Date(r.tried_at).toISOString() } : {}),
    }));
  }

  /** A read that is whole: it replaces the days of its range, and may extend what is covered. */
  async save(options: {
    organization: string;
    environment: string;
    series: UsageSeries[];
    /** The range that was read. */
    from: string;
    to: string;
    readAt: Date;
  }): Promise<void> {
    const { organization, environment, series, from, to, readAt } = options;
    const where = { organization, environment };
    await this.knex.transaction(async trx => {
      const before = await trx('apigee_usage_environments')
        .where(where)
        .forUpdate()
        .first();
      // Today's rows go too, even when the range is proved through yesterday only.
      await trx('apigee_usage_days')
        .where(where)
        .where('day', '>=', from)
        .delete();
      const rows = series.flatMap(s =>
        s.days
          .filter(d => d.requests > 0 || d.errors > 0)
          .map(d => ({
            ...where,
            proxy: s.proxy,
            day: d.date,
            requests: d.requests,
            errors: d.errors,
          })),
      );
      for (let at = 0; at < rows.length; at += BATCH) {
        await trx('apigee_usage_days').insert(rows.slice(at, at + BATCH));
      }
      await seen(trx, where, series);
      // What was covered goes on only when this read starts where it ended, or earlier.
      const joined =
        before?.covered_from &&
        before.last_day &&
        from <= addDays(before.last_day, 1) &&
        before.covered_from < from;
      const days: Array<{ day: string }> = await trx('apigee_usage_days')
        .where(where)
        .where('requests', '>', 0)
        .distinct('day');
      const covered = coveredFrom(
        joined ? before.covered_from : from,
        to,
        days.map(d => d.day),
      );
      await trx('apigee_usage_environments')
        .insert({
          ...where,
          status: 'ok',
          error_class: null,
          because: null,
          read_at: readAt,
          last_day: to,
          covered_from: covered ?? null,
          tried_at: readAt,
        })
        .onConflict(['organization', 'environment'])
        .merge();
    });
  }

  /**
   * A read that failed or is not whole: no day changes and nothing more is covered. Who was seen calling is still
   * remembered: that is a fact, whatever else is missing.
   */
  async notRead(options: {
    organization: string;
    environment: string;
    status: 'partial' | 'failed';
    errorClass?: string;
    because?: string[];
    series?: UsageSeries[];
    at?: Date;
  }): Promise<void> {
    const { organization, environment, status } = options;
    const where = { organization, environment };
    await this.knex.transaction(async trx => {
      await seen(trx, where, options.series ?? []);
      await trx('apigee_usage_environments')
        .insert({
          ...where,
          status,
          error_class: options.errorClass ?? null,
          because: options.because ? JSON.stringify(options.because) : null,
          tried_at: options.at ?? new Date(),
        })
        .onConflict(['organization', 'environment'])
        .merge(['status', 'error_class', 'because', 'tried_at']);
    });
  }

  /** Days past the retention, whatever became of their environment. */
  async prune(now: Date): Promise<void> {
    await this.knex('apigee_usage_days')
      .where('day', '<', dayText(now.getTime() - USAGE_RETENTION_DAYS * DAY_MS))
      .delete();
  }

  /** The last call of a proxy that is in the inventory no more is kept 180 days. Without an inventory, all stay. */
  async forget(
    organization: string,
    now: Date,
    proxies: string[],
  ): Promise<void> {
    if (!proxies.length) return;
    await this.knex('apigee_usage_seen')
      .where({ organization })
      .where(
        'last_call',
        '<',
        dayText(now.getTime() - DELETED_PROXY_DAYS * DAY_MS),
      )
      .whereRaw('not (proxy = any(?))', [proxies])
      .delete();
  }

  async lastSeen(
    organization: string,
    proxies?: string[],
  ): Promise<Array<{ environment: string; proxy: string; date: string }>> {
    const query = this.knex('apigee_usage_seen').where({ organization });
    if (proxies) query.whereRaw('proxy = any(?)', [proxies]);
    return (await query).map(r => ({
      environment: r.environment,
      proxy: r.proxy,
      date: r.last_call,
    }));
  }

  /**
   * Calls and errors of every proxy within each window of days that ends at `asOf`, both counted, and of any day after:
   * a call seen since is a use, whatever the reading proves. One query: the database adds the days up.
   */
  async windows(
    organization: string,
    environment: string,
    asOf: string,
    windows: number[],
    proxies?: string[],
  ): Promise<Map<string, Record<string, UsageWindow>>> {
    const starts = windows.map(w => addDays(asOf, 1 - w));
    const query = this.knex('apigee_usage_days')
      .where({ organization, environment })
      .where('day', '>=', addDays(asOf, 1 - Math.max(...windows)))
      .groupBy('proxy')
      .select('proxy')
      .select(
        starts.flatMap((start, i) => [
          this.knex.raw('sum(requests) filter (where day >= ?) as ??', [
            start,
            `r${i}`,
          ]),
          this.knex.raw('sum(errors) filter (where day >= ?) as ??', [
            start,
            `e${i}`,
          ]),
        ]),
      );
    if (proxies) query.whereRaw('proxy = any(?)', [proxies]);
    const out = new Map<string, Record<string, UsageWindow>>();
    for (const row of (await query) as Array<Record<string, string | null>>) {
      const of: Record<string, UsageWindow> = {};
      windows.forEach((window, i) => {
        if (row[`r${i}`] === null) return;
        of[String(window)] = {
          requests: Number(row[`r${i}`]),
          errors: Number(row[`e${i}`]),
        };
      });
      out.set(row.proxy!, of);
    }
    return out;
  }
}

/** The last day with a call of each proxy of a read; it only moves forward. */
async function seen(
  trx: Knex,
  where: { organization: string; environment: string },
  series: UsageSeries[],
) {
  const rows = series.flatMap(s => {
    const last = s.days
      .filter(d => d.requests > 0)
      .reduce((max, d) => (d.date > max ? d.date : max), '');
    return last ? [{ ...where, proxy: s.proxy, last_call: last }] : [];
  });
  for (let at = 0; at < rows.length; at += BATCH) {
    await trx('apigee_usage_seen')
      .insert(rows.slice(at, at + BATCH))
      .onConflict(['organization', 'environment', 'proxy'])
      .merge({
        last_call: trx.raw(
          'greatest(apigee_usage_seen.last_call, excluded.last_call)',
        ),
      });
  }
}
