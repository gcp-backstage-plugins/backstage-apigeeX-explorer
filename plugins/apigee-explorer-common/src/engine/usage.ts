/**
 * Dormancy (LOT-022, #33, ADR 0004 section 6): what the daily traffic says of each deployed proxy, by the adopter's
 * rules. Pure: `now` is an argument.
 *
 * Somebody may delete a proxy a rule names, so "no call" needs every source to agree. A rule holds only over days that
 * were all read, for a proxy deployed for the whole of them; any trace of a call, whatever its source, prevents it; a
 * contradiction, or a date that cannot be read or is of the future, is `unknown` with why.
 */
import type { DormancyException, DormancyRule } from '../config';
import type { UsageSeries } from '../model';

/** The last read of one environment. @public */
export interface UsageRun {
  environment: string;
  /** `partial`: proxies may be missing from what was read. */
  status: 'ok' | 'partial' | 'failed';
  /** Consecutive days read, ending at the day of the read. */
  dataCoverageDays: number;
  /** When it was read. */
  lastRunAt: string;
  /** Where what was read ends, when that is before the read. */
  dataThrough?: string;
}

/** Why a verdict is what it is, when the status alone does not say. @public */
export type UsageReason =
  | 'not-read'
  | 'analytics-unavailable'
  | 'partial-read'
  | 'usage-run-stale'
  | 'read-date-invalid'
  | 'call-date-invalid'
  | `contradiction:${string}`
  | 'exception-date-invalid'
  | 'called-today-only'
  | `coverage:${string}`
  | `too-recent:${string}`
  | `deploy-date-unknown:${string}`
  | 'exception-applied'
  | 'exception-expired'
  | 'exception-class-undefined';

/** @public */
export interface UsageWindow {
  requests: number;
  errors: number;
}

/** @public */
export interface UsageVerdict {
  environment: string;
  proxy: string;
  dataCoverageDays: number;
  /** "No call" is proved through this day at most, never the day of the read; absent when nothing was read. */
  through?: string;
  /** Calls and errors of the days read within each window, counted back from the day of the read. */
  windows: Record<string, UsageWindow>;
  /** The last day with a call, in what was read or remembered; null when none is known. */
  lastCallDate: string | null;
  /** A rule id of the adopter, or `active` (no rule matches), `exempt` or `unknown`. */
  status: string;
  reason?: UsageReason;
  /** With `exempt`: the rule the exception silenced. */
  silencedRule?: string;
}

/** A lifecycle exception declared for a proxy. @public */
export interface UsageException {
  proxy: string;
  lifecycleException: string;
  expiresAt?: string;
}

/** @public */
export interface UsageInput {
  /** The proxies deployed, per environment. */
  deployments: Array<{
    environment: string;
    proxy: string;
    deployStartTime?: string;
  }>;
  runs: UsageRun[];
  series: UsageSeries[];
  /** The last call of proxies whose traffic has left what is kept. */
  lastSeen: Array<{ environment: string; proxy: string; date: string }>;
  windows: number[];
  rules: DormancyRule[];
  exceptions: Record<string, DormancyException>;
  assignments: UsageException[];
  /** A read older than this says nothing anymore. */
  toleranceHours: number;
  now: Date;
}

const DAY_MS = 86_400_000;
const dayNumber = (at: number) => Math.floor(at / DAY_MS);
/** A clock a few minutes ahead is not the future. */
const SKEW_MS = 5 * 60_000;

/** The instant a date says; undefined when it says none, or one after `now`. */
function instant(text: string | undefined, now: Date): number | undefined {
  const at = text === undefined ? Number.NaN : Date.parse(text);
  return at <= now.getTime() + SKEW_MS ? at : undefined;
}

/** The number of a `YYYY-MM-DD` day; undefined for anything else, `2026-02-30` included. */
function calendarDay(text: string): number | undefined {
  const at = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === text
    ? dayNumber(at)
    : undefined;
}

interface Outcome {
  status: string;
  reason?: UsageReason;
}

/** What is known of one proxy in one environment, as the rules are tried on it. */
interface Facts {
  environment: string;
  covered: number;
  /** Calls and errors of the read days of the last `days`. */
  total(days: number): UsageWindow;
  /** Days from the last call to the day the data ends at, negative after it; undefined when none is known. */
  sinceLastCall: number | undefined;
  /** Whole days deployed at the time of the read; undefined when Apigee gives no date. */
  age: number | undefined;
}

/** Does `rule` hold over `days`? Undefined when what was read cannot tell. */
function holds(
  rule: DormancyRule,
  days: number,
  facts: Facts,
): boolean | 'contradiction' | undefined {
  const { requests, errors } = facts.total(days);
  const since = facts.sinceLastCall;
  if (rule.maxRequests === undefined) {
    return facts.covered >= days
      ? requests > 0 &&
          requests >= (rule.minRequests ?? 0) &&
          errors / requests >= (rule.minErrorRate ?? 0)
      : undefined;
  }
  // No call in the sums, and yet one is told, by an error or by a call of the days that were read.
  if (
    requests === 0 &&
    (errors > 0 ||
      (since !== undefined && since < Math.min(days, facts.covered)))
  ) {
    return 'contradiction';
  }
  if (facts.covered >= days) {
    return (
      requests <= rule.maxRequests &&
      (rule.minRequests === undefined || requests >= rule.minRequests)
    );
  }
  // Only evidence that it cannot hold decides: too many calls, or (none allowed) a call within the window.
  const seen = rule.maxRequests === 0 && since !== undefined && since < days;
  return requests > rule.maxRequests || seen ? false : undefined;
}

/** The rules in order, the first that holds; `skip` and `override` are those of an exception. */
function evaluate(
  rules: DormancyRule[],
  facts: Facts,
  skip: string[] | 'all' = [],
  override?: number,
): Outcome {
  let tooRecent: string | undefined;
  for (const rule of rules) {
    if (
      skip === 'all' ||
      skip.includes(rule.id) ||
      (rule.environments && !rule.environments.includes(facts.environment))
    ) {
      continue;
    }
    const own = holds(rule, rule.windowDays, facts);
    if (own === undefined) {
      return { status: 'unknown', reason: `coverage:${rule.id}` };
    }
    if (own === 'contradiction') {
      return { status: 'unknown', reason: `contradiction:${rule.id}` };
    }
    // An override the data does not cover makes the rule not hold, never unknown.
    const also =
      override === undefined ||
      (facts.covered >= override && holds(rule, override, facts) === true);
    if (!own || !also) continue;
    // "No call in N days" is only true of a proxy that was there for N days.
    const needed =
      rule.maxRequests === undefined
        ? rule.minDeployedDays
        : Math.max(rule.windowDays, rule.minDeployedDays ?? 0);
    if (needed !== undefined) {
      if (facts.age === undefined) {
        return { status: 'unknown', reason: `deploy-date-unknown:${rule.id}` };
      }
      if (facts.age < needed) {
        tooRecent ??= rule.id;
        continue;
      }
    }
    return { status: rule.id };
  }
  return tooRecent
    ? { status: 'unknown', reason: `too-recent:${tooRecent}` }
    : { status: 'active' };
}

const isRule = (status: string) => status !== 'active' && status !== 'unknown';

/** Why nothing can be said of an environment, whatever its figures. */
function unread(
  run: UsageRun | undefined,
  now: Date,
  toleranceHours: number,
): UsageReason | undefined {
  if (!run) return 'not-read';
  if (run.status === 'failed') return 'analytics-unavailable';
  if (run.status === 'partial') return 'partial-read';
  const readAt = instant(run.lastRunAt, now);
  if (
    readAt === undefined ||
    (run.dataThrough !== undefined &&
      instant(run.dataThrough, now) === undefined)
  ) {
    return 'read-date-invalid';
  }
  // The age is that of the data: an old export behind a fresh reading says nothing more.
  const dataAt = instant(run.dataThrough, now) ?? readAt;
  if (now.getTime() - dataAt > toleranceHours * 3_600_000) {
    return 'usage-run-stale';
  }
  return run.dataCoverageDays > 0 ? undefined : 'not-read';
}

/**
 * The verdict of every deployed proxy, and the exception classes declared that the configuration does not define.
 *
 * @public
 */
export function classifyUsage(input: UsageInput): {
  verdicts: UsageVerdict[];
  undefinedExceptionClasses: Array<{ proxy: string; class: string }>;
} {
  const id = (environment: string, proxy: string) => `${environment}\n${proxy}`;
  const runs = new Map(input.runs.map(r => [r.environment, r]));
  // Two entries for one proxy are added up, never one for the other.
  const series = new Map<string, UsageSeries['days']>();
  for (const s of input.series) {
    const key = id(s.environment, s.proxy);
    series.set(key, [...(series.get(key) ?? []), ...s.days]);
  }
  const lastSeen = new Map<string, string[]>();
  for (const s of input.lastSeen) {
    const key = id(s.environment, s.proxy);
    lastSeen.set(key, [...(lastSeen.get(key) ?? []), s.date]);
  }
  const assigned = new Map<string, UsageException[]>();
  for (const a of input.assignments) {
    assigned.set(a.proxy, [...(assigned.get(a.proxy) ?? []), a]);
  }
  const defined = (name: string) =>
    Object.prototype.hasOwnProperty.call(input.exceptions, name);
  const today = dayNumber(input.now.getTime() + SKEW_MS);

  // Revisions deployed side by side are one proxy: the newest date, and none when one of them cannot be read.
  const deployed = new Map<
    string,
    { environment: string; proxy: string; since: number | undefined }
  >();
  for (const d of input.deployments) {
    const key = id(d.environment, d.proxy);
    const since = instant(d.deployStartTime, input.now);
    const other = deployed.get(key);
    let newest = since;
    if (other) {
      newest =
        since === undefined || other.since === undefined
          ? undefined
          : Math.max(since, other.since);
    }
    deployed.set(key, {
      environment: d.environment,
      proxy: d.proxy,
      since: newest,
    });
  }

  const verdicts = [...deployed.values()].map(deployment => {
    const { environment, proxy } = deployment;
    const run = runs.get(environment);
    const anchor =
      instant(run?.dataThrough ?? run?.lastRunAt, input.now) ??
      input.now.getTime();
    const covered = run && run.status !== 'failed' ? run.dataCoverageDays : 0;
    const days = series.get(id(environment, proxy)) ?? [];
    const remembered = lastSeen.get(id(environment, proxy)) ?? [];
    // Every trace of a call, from the days read and from what is remembered.
    const traces = [
      ...days.filter(d => d.requests > 0 || d.errors > 0).map(d => d.date),
      ...remembered,
    ];
    const unreadable = [...days.map(d => d.date), ...remembered].some(date => {
      const day = calendarDay(date);
      return day === undefined || day > today;
    });
    const ageOfDay = (date: string) =>
      dayNumber(anchor) - (calendarDay(date) ?? Number.NaN);
    const total = (window: number) =>
      days.reduce(
        (sum, day) => {
          const age = ageOfDay(day.date);
          return age < window && age < covered
            ? {
                requests: sum.requests + day.requests,
                errors: sum.errors + day.errors,
              }
            : sum;
        },
        { requests: 0, errors: 0 },
      );
    const lastCallDate =
      traces
        .filter(date => calendarDay(date) !== undefined)
        .sort()
        .pop() ?? null;
    const base = {
      environment,
      proxy,
      dataCoverageDays: covered,
      windows: Object.fromEntries(
        input.windows.map(w => [String(w), total(w)]),
      ),
      lastCallDate,
    };

    const nothing = unread(run, input.now, input.toleranceHours);
    if (nothing) {
      return { ...base, status: 'unknown', reason: nothing };
    }
    if (unreadable) {
      return {
        ...base,
        status: 'unknown',
        reason: 'call-date-invalid' as const,
      };
    }

    Object.assign(base, {
      through: new Date(
        Math.min(dayNumber(anchor), dayNumber(Date.parse(run!.lastRunAt)) - 1) *
          DAY_MS,
      )
        .toISOString()
        .slice(0, 10),
    });

    const facts: Facts = {
      environment,
      covered,
      total,
      sinceLastCall: lastCallDate ? ageOfDay(lastCallDate) : undefined,
      age:
        deployment.since === undefined
          ? undefined
          : Math.floor((anchor - deployment.since) / DAY_MS),
    };
    let without = evaluate(input.rules, facts);
    const readDay = dayNumber(Date.parse(run!.lastRunAt));
    if (
      without.status === 'active' &&
      traces.length &&
      traces.every(date => calendarDay(date) === readDay)
    ) {
      without = { status: 'active', reason: 'called-today-only' };
    }

    const declared = (assigned.get(proxy) ?? []).map(a => {
      const until =
        a.expiresAt === undefined ? undefined : Date.parse(a.expiresAt);
      return {
        known: defined(a.lifecycleException),
        name: a.lifecycleException,
        unreadable: until !== undefined && !Number.isFinite(until),
        // It protects until the end of the day it ends.
        expired:
          until !== undefined &&
          (dayNumber(until) + 1) * DAY_MS <= input.now.getTime(),
      };
    });
    if (!declared.length) return { ...base, ...without };
    const valid = declared.filter(d => d.known && !d.unreadable && !d.expired);
    if (valid.length) {
      // Any of them protects: what they silence adds up, and the longest override asks the most.
      const classes = valid.map(d => input.exceptions[d.name]);
      const skip = classes.some(c => c.skipRules === 'all')
        ? ('all' as const)
        : classes.flatMap(c => c.skipRules as string[]);
      const overrides = classes.flatMap(c => c.windowDaysOverride ?? []);
      const withThem = evaluate(
        input.rules,
        facts,
        skip,
        overrides.length ? Math.max(...overrides) : undefined,
      );
      // An exception only makes a verdict less severe: a rule it silences, or leaves undecided, gives `exempt`.
      if (isRule(without.status) && withThem.status !== without.status) {
        return {
          ...base,
          status: 'exempt',
          reason: 'exception-applied' as const,
          silencedRule: without.status,
        };
      }
      return { ...base, ...withThem };
    }
    if (isRule(without.status) && declared.some(d => d.known && d.unreadable)) {
      return {
        ...base,
        status: 'unknown',
        reason: 'exception-date-invalid' as const,
      };
    }
    const why = declared.some(d => d.known && d.expired)
      ? ('exception-expired' as const)
      : ('exception-class-undefined' as const);
    return { ...base, ...without, reason: without.reason ?? why };
  });

  return {
    verdicts,
    undefinedExceptionClasses: input.assignments
      .filter(a => !defined(a.lifecycleException))
      .map(a => ({ proxy: a.proxy, class: a.lifecycleException })),
  };
}
