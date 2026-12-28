/**
 * The verdicts of an organisation as they are asked for (LOT-023, #34): the stored traffic put to the engine, with the
 * period each verdict stands on. Windows are summed by the database: no day of a proxy is loaded one by one.
 */
import {
  ApigeeExplorerConfig,
  classifyUsage,
  DormancySeverity,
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
  if (!options.exceptionsRead) doubt = 'exceptions-not-read';
  else if (
    now.getTime() - Date.parse(inventoryReadAt) >
    config.usage.inventoryMaxAgeHours * HOUR_MS
  ) {
    doubt = 'inventory-too-old';
  } else if (inventory === 'partial') doubt = 'inventory-partial';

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
  const sums = new Map<
    string,
    { all: number[]; of: Map<string, Record<string, UsageWindow>> }
  >();
  const readable = environments.filter(e => {
    const read = reads.get(e);
    return read?.status === 'ok' && covered(read) > 0;
  });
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
            options.lowest ? undefined : wanted,
          ),
        });
      }),
    );
  }
  const lastSeen = new Map<
    string,
    Awaited<ReturnType<UsageStore['lastSeen']>>
  >();
  for (const call of await store.lastSeen(
    organization,
    options.lowest ? undefined : wanted,
  )) {
    const of = lastSeen.get(call.proxy) ?? [];
    lastSeen.set(call.proxy, of);
    of.push(call);
  }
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
  const column = (environment: string) => {
    const at = environments.indexOf(environment);
    return at < 0 ? environments.length : at;
  };

  const classify = (chunk: string[]) => {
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
      of.get(proxy)!.push({
        ...rest,
        windows: figures,
        ...(doubt
          ? {
              status: 'unknown' as const,
              reason: doubt,
              silencedRule: undefined,
            }
          : {}),
        severity: doubt ? undefined : severity.get(verdict.status),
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
      return {
        name,
        candidate:
          verdicts.some(e => e.severity !== undefined) &&
          verdicts.every(e => e.status !== 'unknown'),
        environments: verdicts,
      };
    });
    return { proxies, undefinedClasses: result.undefinedExceptionClasses };
  };

  let proxies: UsageProxy[] = [];
  const undefinedClasses: UsageResponse['undefinedExceptionClasses'] = [];
  let total = found.length;
  if (options.lowest) {
    const kept: Array<{ name: string; last: string }> = [];
    for (let at = 0; at < wanted.length; at += CHUNK) {
      const chunk = classify(wanted.slice(at, at + CHUNK));
      undefinedClasses.push(...chunk.undefinedClasses);
      kept.push(...candidates(chunk.proxies, options.lowest));
      // Classifying holds the only thread: other requests pass between two chunks.
      await new Promise(resolve => setImmediate(resolve));
    }
    kept.sort((a, b) =>
      a.last === b.last
        ? a.name.localeCompare(b.name)
        : a.last.localeCompare(b.last),
    );
    total = kept.length;
    const page = kept.slice(offset, offset + limit).map(k => k.name);
    const computed = new Map(
      classify(page).proxies.map(p => [p.name, p] as const),
    );
    proxies = page.map(name => computed.get(name)!);
  } else {
    const all = classify(wanted);
    undefinedClasses.push(...all.undefinedClasses);
    proxies = all.proxies;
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
    undefinedExceptionClasses: undefinedClasses,
  };
}

/** The candidates a rule of at least `lowest` names somewhere, with their last call. */
function candidates(proxies: UsageProxy[], lowest: DormancySeverity) {
  const rank = (s: DormancySeverity) => SEVERITIES.indexOf(s);
  return proxies
    .filter(
      p =>
        p.candidate &&
        p.environments.some(
          e => e.severity !== undefined && rank(e.severity) >= rank(lowest),
        ),
    )
    .map(p => ({
      name: p.name,
      last: p.environments
        .map(e => e.lastCallDate ?? '')
        .reduce((a, b) => (a > b ? a : b), ''),
    }));
}
