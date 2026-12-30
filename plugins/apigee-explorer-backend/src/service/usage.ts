/**
 * The verdicts of an organisation as they are asked for (LOT-023, #34): the stored traffic put to the engine, with the
 * period each verdict stands on. Windows are summed by the database: no day of a proxy is loaded one by one.
 */
import {
  ApigeeExplorerConfig,
  classifyUsage,
  DormancySeverity,
  Freshness,
  UsageException,
  UsageProxy,
  UsageResponse,
  UsageSeries,
  UsageWindow,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { dayText, UsageEnvironment, UsageStore } from '../store/usageStore';
import type { OrganizationView } from './views';

export const TRAFFIC =
  'Every call Apigee counts: errors, health checks and robots included.';

const DAY_MS = 86_400_000;
export const SEVERITIES: DormancySeverity[] = ['info', 'low', 'medium', 'high'];

const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;

/** The windows the rules, the exceptions and the page ask for. */
export function windowsOf(config: ApigeeExplorerConfig): number[] {
  const { windows, rules, exceptions } = config.dormancy;
  return [
    ...new Set([
      ...windows,
      ...rules.map(r => r.windowDays),
      ...Object.values(exceptions).flatMap(e => e.windowDaysOverride ?? []),
    ]),
  ].sort((a, b) => a - b);
}

/**
 * The sums of the windows as days again: what is between two windows is put on its oldest day, so that each window the
 * engine sums gives its figure back. The last call is the remembered one, which is never older.
 */
export function asSeries(
  environment: string,
  asOf: string,
  windows: number[],
  sums: Map<string, Record<string, UsageWindow>>,
): UsageSeries[] {
  return [...sums].map(([proxy, of]) => {
    let inner = { requests: 0, errors: 0 };
    const days = windows.flatMap(window => {
      const total = of[String(window)] ?? inner;
      const between = {
        date: dayText(Date.parse(asOf) - (window - 1) * DAY_MS),
        requests: total.requests - inner.requests,
        errors: total.errors - inner.errors,
      };
      inner = total;
      return between.requests || between.errors ? [between] : [];
    });
    return { environment, proxy, days };
  });
}

/** Every exception of `spaces.json` and of the catalog that counts: any valid one protects its proxy. */
function assignments(view: OrganizationView): UsageException[] {
  return [
    ...view.claims.lifecycleExceptions.map(claim => ({
      proxy: claim.proxy,
      lifecycleException: claim.exception,
    })),
    ...view.document.spaces.flatMap(space =>
      (space.proxies ?? []).flatMap(proxy =>
        proxy.lifecycleException
          ? [
              {
                proxy: proxy.name,
                lifecycleException: proxy.lifecycleException,
              },
            ]
          : [],
      ),
    ),
  ];
}

export interface UsageReport {
  environments: UsageResponse['environments'];
  proxies: UsageProxy[];
  /** The proxies found, of which `proxies` is the page. */
  total: number;
  inventoryReadAt: string;
  inventory: 'complete' | 'partial';
  silencedBy: UsageResponse['silencedBy'];
  undefinedExceptionClasses: UsageResponse['undefinedExceptionClasses'];
}

/** Proxies classified at a time: what is held does not grow with the organisation. */
const CHUNK = 250;
const QUERIES = 4;
const HOUR_MS = 3_600_000;
const UNREAD = new Set([
  'not-read',
  'analytics-unavailable',
  'partial-read',
  'usage-run-stale',
  'read-date-invalid',
]);

export async function usageReport(options: {
  config: ApigeeExplorerConfig;
  organization: string;
  view: OrganizationView;
  store: UsageStore;
  /** The proxies asked about. */
  names: ReadonlySet<string>;
  /** Whether the exceptions of `spaces.json` and of the catalog were all read. */
  exceptionsRead: boolean;
  /** Proxies an exception annotation names that cannot be applied, and why. */
  unreadable?: Array<{ proxy: string; cause: string }>;
  /** Exceptions whose proxies cannot be told: nothing is concluded then. */
  lost?: string[];
  freshness?: Freshness;
  /** Keeps the candidates between two changes; without it they are computed each time. */
  cache?: CandidateCache;
  /** Only the candidates of at least this severity, those silent the longest first. */
  lowest?: DormancySeverity;
  offset: number;
  limit: number;
  now: Date;
}): Promise<UsageReport> {
  const { config, organization, view, store, names, now, offset, limit } =
    options;
  const { snapshot, staleEnvironments } = view.stored;
  const environments = view.columns;
  const inventoryReadAt = [snapshot, ...staleEnvironments]
    .map(e => e.collectedAt)
    .reduce((a, b) => (b < a ? b : a));
  const inventory =
    snapshot.coverage === 'complete' ? 'complete' : ('partial' as const);
  // Why nothing at all can be concluded from the absence of calls.
  let doubt: string | undefined;
  if (!options.exceptionsRead || options.lost?.length) {
    doubt = 'exceptions-not-read';
  } else if (
    now.getTime() - Date.parse(inventoryReadAt) >
    config.usage.inventoryMaxAgeHours * HOUR_MS
  ) {
    doubt = 'inventory-too-old';
  } else if (inventory === 'partial') doubt = 'inventory-partial';
  else if (!snapshot.notCheckedDeployments) {
    doubt = 'inventory-of-earlier-version';
  }
  const unreadable = new Set((options.unreadable ?? []).map(u => u.proxy));

  const deployments = new Map<
    string,
    Array<{ environment: string; proxy: string; deployStartTime?: string }>
  >();
  const seenDeployed = new Set<string>();
  for (const d of [
    ...snapshot.deployments,
    ...staleEnvironments.flatMap(e => e.deployments),
  ]) {
    if (d.kind !== 'proxy' || !names.has(d.name)) continue;
    seenDeployed.add(`${d.environment}\n${d.name}`);
    const of = deployments.get(d.name) ?? [];
    deployments.set(d.name, of);
    of.push({
      environment: d.environment,
      proxy: d.name,
      deployStartTime: d.deployStartTime,
    });
  }
  const notChecked = new Map<string, string[]>();
  for (const d of snapshot.notCheckedDeployments ?? []) {
    if (!names.has(d.name)) continue;
    if (seenDeployed.has(`${d.environment}\n${d.name}`)) continue;
    notChecked.set(d.name, [...(notChecked.get(d.name) ?? []), d.environment]);
  }
  const found = [
    ...new Set([...deployments.keys(), ...notChecked.keys()]),
  ].sort((a, b) => (a < b ? -1 : 1));
  // Without a filter only the page is computed.
  const wanted = options.lowest ? found : found.slice(offset, offset + limit);

  const reads = new Map(
    (await store.runs(organization)).map(r => [r.environment, r]),
  );
  const covered = (read: UsageEnvironment | undefined) =>
    read?.lastDay && read.coveredFrom
      ? daysFrom(read.coveredFrom, read.lastDay)
      : 0;
  const windows = windowsOf(config);
  const readable = environments.filter(e => {
    const read = reads.get(e);
    return read?.status === 'ok' && covered(read) > 0;
  });
  /** What is stored for these proxies, or for all of them. */
  const load = async (proxies: string[] | undefined) => {
    const sums: Sums = new Map();
    // A few at a time: the pool of the database is shared with every other request.
    for (let at = 0; at < readable.length; at += QUERIES) {
      await Promise.all(
        readable.slice(at, at + QUERIES).map(async environment => {
          const read = reads.get(environment)!;
          // The covered days are a window of their own: no sum straddles their start.
          const all = [...new Set([...windows, covered(read)])].sort(
            (a, b) => a - b,
          );
          sums.set(environment, {
            all,
            of: await store.windows(
              organization,
              environment,
              read.lastDay!,
              all,
              proxies,
            ),
          });
        }),
      );
    }
    const lastSeen = new Map<
      string,
      Awaited<ReturnType<UsageStore['lastSeen']>>
    >();
    for (const call of await store.lastSeen(organization, proxies)) {
      const of = lastSeen.get(call.proxy) ?? [];
      lastSeen.set(call.proxy, of);
      of.push(call);
    }
    return { sums, lastSeen };
  };
  const assigned = assignments(view);
  const runs = [...reads.values()].map(read => {
    const readAt = read.readAt ?? now.toISOString();
    const end = read.lastDay
      ? Math.min(Date.parse(readAt), Date.parse(`${read.lastDay}T23:59:00Z`))
      : Date.parse(readAt);
    return {
      environment: read.environment,
      status: read.status,
      dataCoverageDays: read.status === 'ok' ? covered(read) : 0,
      lastRunAt: readAt,
      dataThrough: new Date(end).toISOString(),
    };
  });
  const severity = new Map(config.dormancy.rules.map(r => [r.id, r.severity]));
  const ruleDays = new Map(
    config.dormancy.rules.map(r => [r.id, r.windowDays]),
  );
  const column = (environment: string) => {
    const at = environments.indexOf(environment);
    return at < 0 ? environments.length : at;
  };

  const classify = (
    chunk: string[],
    { sums, lastSeen }: Awaited<ReturnType<typeof load>>,
  ) => {
    const inChunk = new Set(chunk);
    const result = classifyUsage({
      deployments: chunk.flatMap(name => deployments.get(name) ?? []),
      runs,
      series: [...sums].flatMap(([environment, { all, of }]) =>
        asSeries(
          environment,
          reads.get(environment)!.lastDay!,
          all,
          new Map(
            chunk.flatMap(name => {
              const one = of.get(name);
              return one ? [[name, one] as const] : [];
            }),
          ),
        ),
      ),
      lastSeen: chunk.flatMap(name => lastSeen.get(name) ?? []),
      windows: windows,
      rules: config.dormancy.rules,
      exceptions: config.dormancy.exceptions,
      assignments: assigned.filter(a => inChunk.has(a.proxy)),
      toleranceHours: config.usage.toleranceHours,
      now,
    });
    const of = new Map<string, UsageProxy['environments']>(
      chunk.map(name => [name, []]),
    );
    for (const verdict of result.verdicts) {
      const { proxy, ...rest } = verdict;
      const read = reads.get(verdict.environment);
      // No figure for what was not read: a window longer than the days covered is not "0 calls".
      const readDays = UNREAD.has(verdict.reason ?? '')
        ? 0
        : verdict.dataCoverageDays;
      const figures = Object.fromEntries(
        Object.entries(verdict.windows).filter(([w]) => Number(w) <= readDays),
      );
      const mine = assigned.filter(a => a.proxy === proxy);
      let why = doubt;
      if (unreadable.has(proxy)) why = 'exceptions-not-read';
      else if (mine.some(a => undefinedNow(config, a, now))) {
        why = 'exception-class-undefined';
      }
      const classes = mine
        .filter(a =>
          Object.hasOwn(config.dormancy.exceptions, a.lifecycleException),
        )
        .map(a => a.lifecycleException);
      of.get(proxy)!.push({
        ...rest,
        ...(verdict.status === 'exempt'
          ? { exceptionClass: [...new Set(classes)].join(', ') }
          : {}),
        windows: figures,
        ...(why
          ? {
              status: 'unknown' as const,
              reason: why,
              silencedRule: undefined,
            }
          : {}),
        severity: why ? undefined : severity.get(verdict.status),
        ...(verdict.dataCoverageDays
          ? {
              from: read?.coveredFrom,
              to: read?.lastDay,
              readAt: read?.readAt,
            }
          : {}),
      });
    }
    const proxies: UsageProxy[] = chunk.map(name => {
      for (const environment of notChecked.get(name) ?? []) {
        of.get(name)!.push({
          environment,
          status: 'unknown',
          reason: 'environment-not-read',
          lastCallDate: null,
          dataCoverageDays: 0,
          windows: {},
        });
      }
      const verdicts = of
        .get(name)!
        .sort(
          (a, b) =>
            column(a.environment) - column(b.environment) ||
            a.environment.localeCompare(b.environment),
        );
      // Per environment: what is unused in one may be in use in another.
      const unusedIn = verdicts
        .filter(e => {
          const days = ruleDays.get(e.status);
          return (
            e.severity !== undefined &&
            days !== undefined &&
            e.windows[String(days)]?.requests === 0
          );
        })
        .map(e => e.environment);
      const usedIn = verdicts
        .filter(
          e =>
            !unusedIn.includes(e.environment) &&
            (e.lastCallDate !== null ||
              Object.values(e.windows).some(w => w.requests > 0)),
        )
        .map(e => e.environment);
      return {
        name,
        candidate: unusedIn.length > 0 && unusedIn.length === verdicts.length,
        unusedIn,
        usedIn,
        environments: verdicts,
      };
    });
    return { proxies, undefinedClasses: result.undefinedExceptionClasses };
  };

  let proxies: UsageProxy[] = [];
  let undefinedClasses: UsageResponse['undefinedExceptionClasses'] = [];
  let total = found.length;
  if (options.lowest) {
    const compute = async (): Promise<Listed> => {
      const data = await load(undefined);
      const out: Listed = { kept: [], undefinedClasses: [] };
      for (let at = 0; at < found.length; at += CHUNK) {
        const chunk = classify(found.slice(at, at + CHUNK), data);
        out.undefinedClasses.push(...chunk.undefinedClasses);
        out.kept.push(...listed(chunk.proxies));
        // Classifying holds the only thread: other requests pass between two chunks.
        await new Promise(resolve => setImmediate(resolve));
      }
      out.kept.sort((a, b) =>
        a.last === b.last
          ? a.name.localeCompare(b.name)
          : a.last.localeCompare(b.last),
      );
      return out;
    };
    // Everything the list is made of: the inventory, the traffic, the exceptions and why nothing is concluded.
    const key = JSON.stringify([
      view.revision,
      inventoryReadAt,
      [...reads.values()],
      doubt,
      options.unreadable,
      assigned,
    ]);
    const result = options.cache
      ? await options.cache.get(
          organization,
          key,
          now,
          validUntil(config, now, inventoryReadAt, [...reads.values()]),
          compute,
        )
      : await compute();
    const rank = SEVERITIES.indexOf(options.lowest);
    const kept = result.kept.filter(k => k.rank >= rank);
    total = kept.length;
    undefinedClasses = result.undefinedClasses;
    const page = kept.slice(offset, offset + limit).map(k => k.name);
    const computed = new Map(
      classify(page, await load(page)).proxies.map(p => [p.name, p] as const),
    );
    proxies = page.map(name => computed.get(name)!);
  } else {
    const all = classify(wanted, await load(wanted));
    undefinedClasses = all.undefinedClasses;
    proxies = all.proxies;
  }

  const silencedBy = silenced(options, doubt, reads, wanted);
  const asked = new Set(wanted);
  for (const a of assigned) {
    if (asked.has(a.proxy) && undefinedNow(config, a, now)) {
      silencedBy.push({
        reason: `the exception class "${a.lifecycleException}" of ${a.proxy} is not defined: define it or remove it`,
      });
    }
  }

  return {
    environments: environments.map(environment => {
      const read = reads.get(environment);
      if (!read) return { environment, status: 'not-read' as const, days: 0 };
      const days = read.status === 'ok' ? covered(read) : 0;
      return {
        environment,
        status: read.status,
        readAt: read.readAt,
        ...(days ? { from: read.coveredFrom, to: read.lastDay } : {}),
        days,
        because: read.because,
      };
    }),
    proxies,
    total,
    inventoryReadAt,
    inventory,
    silencedBy,
    undefinedExceptionClasses: undefinedClasses,
  };
}

/** Those a rule names somewhere with everything needed read, with their last call and their highest severity. */
function listed(proxies: UsageProxy[]): Listed['kept'] {
  return proxies.flatMap(p => {
    const rank = Math.max(
      -1,
      ...p.environments.map(e =>
        e.severity ? SEVERITIES.indexOf(e.severity) : -1,
      ),
    );
    if (rank < 0 || p.environments.some(e => e.status === 'unknown')) return [];
    const last = p.environments
      .map(e => e.lastCallDate ?? '')
      .reduce((a, b) => (a > b ? a : b), '');
    return [{ name: p.name, last, rank }];
  });
}

/** An exception still running whose class the configuration does not define. */
function undefinedNow(
  config: ApigeeExplorerConfig,
  exception: UsageException,
  now: Date,
): boolean {
  if (Object.hasOwn(config.dormancy.exceptions, exception.lifecycleException)) {
    return false;
  }
  return !(Date.parse(exception.expiresAt ?? '') + DAY_MS <= now.getTime());
}

/** Until when a list holds without anything changing: a day turns, a reading or the inventory gets too old. */
function validUntil(
  config: ApigeeExplorerConfig,
  now: Date,
  inventoryReadAt: string,
  reads: UsageEnvironment[],
): number {
  const tolerance = config.usage.toleranceHours * HOUR_MS;
  return Math.min(
    ...[
      (Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS,
      Date.parse(inventoryReadAt) + config.usage.inventoryMaxAgeHours * HOUR_MS,
      ...reads.flatMap(r =>
        r.lastDay ? [Date.parse(`${r.lastDay}T23:59:00Z`) + tolerance] : [],
      ),
    ].filter(at => at > now.getTime()),
  );
}

const DOUBTS: Record<string, string> = {
  'exceptions-not-read':
    'the exceptions of spaces.json or of the catalog were not all read',
  'inventory-too-old': 'the inventory is too old',
  'inventory-partial':
    'the inventory is partial: proxies or deployments may be missing',
  'inventory-of-earlier-version':
    'the inventory was stored by an earlier version: wait for the next collection',
};

/** What silences verdicts, in words. */
function silenced(
  options: {
    view: OrganizationView;
    freshness?: Freshness;
    unreadable?: Array<{ proxy: string; cause: string }>;
    lost?: string[];
  },
  doubt: string | undefined,
  reads: Map<string, UsageEnvironment>,
  asked: string[],
): UsageResponse['silencedBy'] {
  const { view, freshness } = options;
  const { snapshot, failedEnvironments } = view.stored;
  const failed = new Map(
    failedEnvironments.map(f => [f.environment, f.errorClass]),
  );
  const out: UsageResponse['silencedBy'] = [];
  if (doubt) out.push({ reason: DOUBTS[doubt] });
  for (const reason of new Set(options.lost ?? [])) out.push({ reason });
  if (freshness?.lastRun?.status === 'failed') {
    out.push({ reason: 'the last collection of the inventory failed' });
  }
  for (const environment of new Set([
    ...(snapshot.notCheckedEnvironments ?? []),
    ...failed.keys(),
  ])) {
    const errorClass = failed.get(environment);
    out.push({
      environment,
      reason: `not read by the inventory${
        errorClass ? ` (${errorClass})` : ': not configured, or not found'
      }`,
    });
  }
  for (const environment of view.columns) {
    const read = reads.get(environment);
    if (read && read.status !== 'ok') {
      out.push({
        environment,
        reason: `traffic not read${
          read.status === 'partial' ? ' whole' : ''
        }: ${read.because?.join(' ') ?? read.errorClass ?? 'no reason given'}`,
      });
    }
  }
  const names = new Set(asked);
  for (const reason of new Set(
    (options.unreadable ?? [])
      .filter(u => names.has(u.proxy))
      .map(u => u.cause),
  )) {
    out.push({ reason });
  }
  return out;
}

type Sums = Map<
  string,
  { all: number[]; of: Map<string, Record<string, UsageWindow>> }
>;

interface Listed {
  kept: Array<{ name: string; last: string; rank: number }>;
  undefinedClasses: UsageResponse['undefinedExceptionClasses'];
}

/**
 * The candidates of each organisation, computed one at a time and kept until what they are made of changes. Those who
 * ask together wait for the same computation.
 */
export class CandidateCache {
  private readonly entries = new Map<
    string,
    { key: string; until: number; value: Promise<Listed> }
  >();
  private queue: Promise<unknown> = Promise.resolve();

  get(
    organization: string,
    key: string,
    now: Date,
    until: number,
    compute: () => Promise<Listed>,
  ): Promise<Listed> {
    const entry = this.entries.get(organization);
    if (entry && entry.key === key && now.getTime() < entry.until) {
      return entry.value;
    }
    const value = this.queue.then(compute);
    this.queue = value.catch(() => {});
    this.entries.set(organization, { key, until, value });
    value.catch(() => {
      if (this.entries.get(organization)?.value === value) {
        this.entries.delete(organization);
      }
    });
    return value;
  }
}
