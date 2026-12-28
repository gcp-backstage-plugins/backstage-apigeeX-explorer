/**
 * Dormancy (LOT-022, #33, ADR 0004 section 6): what the daily traffic says of each deployed proxy, by the adopter's
 * rules. Pure: `now` is an argument.
 *
 * Somebody may delete a proxy a rule names, so a rule names one only over days that were all read, and only when the
 * proxy was deployed for the whole of them. Everything else is `unknown`, with why.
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
  lastRunAt: string;
}

/** Why a verdict is what it is, when the status alone does not say. @public */
export type UsageReason =
  | 'not-read'
  | 'analytics-unavailable'
  | 'partial-read'
  | 'usage-run-stale'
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
  /** Days from the last call to the day of the read; undefined when none is known. */
  sinceLastCall: number | undefined;
  /** Whole days deployed at the time of the read; undefined when Apigee gives no date. */
  age: number | undefined;
}

/** Does `rule` hold over `days`? Undefined when what was read cannot tell. */
function holds(rule: DormancyRule, days: number, facts: Facts) {
  const { requests, errors } = facts.total(days);
  if (facts.covered >= days) {
    if (rule.maxRequests !== undefined) {
      return (
        requests <= rule.maxRequests &&
        (rule.minRequests === undefined || requests >= rule.minRequests)
      );
    }
    return (
      requests > 0 &&
      requests >= (rule.minRequests ?? 0) &&
      errors / requests >= (rule.minErrorRate ?? 0)
    );
  }
  if (rule.maxRequests === undefined) return undefined;
  // Only evidence that it cannot hold decides: too many calls, or (none allowed) a call within the window.
  const seen =
    rule.maxRequests === 0 &&
    facts.sinceLastCall !== undefined &&
    facts.sinceLastCall < days;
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
  if (now.getTime() - Date.parse(run.lastRunAt) > toleranceHours * 3_600_000) {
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
  const series = new Map(
    input.series.map(s => [id(s.environment, s.proxy), s.days]),
  );
  const lastSeen = new Map(
    input.lastSeen.map(s => [id(s.environment, s.proxy), s.date]),
  );
  const assigned = new Map(input.assignments.map(a => [a.proxy, a]));
  const defined = (name: string) =>
    Object.prototype.hasOwnProperty.call(input.exceptions, name);

  const verdicts = input.deployments.map(deployment => {
    const { environment, proxy } = deployment;
    const run = runs.get(environment);
    const readAt = run ? Date.parse(run.lastRunAt) : input.now.getTime();
    const covered = run && run.status !== 'failed' ? run.dataCoverageDays : 0;
    const days = series.get(id(environment, proxy)) ?? [];
    const ageOfDay = (date: string) =>
      dayNumber(readAt) - dayNumber(Date.parse(`${date}T00:00:00Z`));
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
    const calls = [
      ...days.filter(d => d.requests > 0).map(d => d.date),
      lastSeen.get(id(environment, proxy)),
    ].filter((d): d is string => !!d);
    const lastCallDate = calls.sort().pop() ?? null;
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

    const facts: Facts = {
      environment,
      covered,
      total,
      sinceLastCall: lastCallDate ? ageOfDay(lastCallDate) : undefined,
      age: deployment.deployStartTime
        ? Math.floor((readAt - Date.parse(deployment.deployStartTime)) / DAY_MS)
        : undefined,
    };
    const without = evaluate(input.rules, facts);
    const exception = assigned.get(proxy);
    if (!exception) return { ...base, ...without };
    if (!defined(exception.lifecycleException)) {
      return {
        ...base,
        ...without,
        reason: without.reason ?? ('exception-class-undefined' as const),
      };
    }
    if (
      exception.expiresAt &&
      Date.parse(exception.expiresAt) < input.now.getTime()
    ) {
      return {
        ...base,
        ...without,
        reason: without.reason ?? ('exception-expired' as const),
      };
    }
    const cls = input.exceptions[exception.lifecycleException];
    const withIt = evaluate(
      input.rules,
      facts,
      cls.skipRules ?? [],
      cls.windowDaysOverride,
    );
    // An exception only makes a verdict less severe: a rule it silences, or leaves undecided, gives `exempt`.
    if (isRule(without.status) && withIt.status !== without.status) {
      return {
        ...base,
        status: 'exempt',
        reason: 'exception-applied' as const,
        silencedRule: without.status,
      };
    }
    return { ...base, ...withIt };
  });

  return {
    verdicts,
    undefinedExceptionClasses: input.assignments
      .filter(a => !defined(a.lifecycleException))
      .map(a => ({ proxy: a.proxy, class: a.lifecycleException })),
  };
}
