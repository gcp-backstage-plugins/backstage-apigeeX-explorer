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
  undefinedExceptionClasses: UsageResponse['undefinedExceptionClasses'];
}

export async function usageReport(options: {
  config: ApigeeExplorerConfig;
  organization: string;
  view: OrganizationView;
  store: UsageStore;
  /** The proxies asked about. */
  names: ReadonlySet<string>;
  now: Date;
}): Promise<UsageReport> {
  const { config, organization, view, store, names, now } = options;
  const { snapshot, staleEnvironments } = view.stored;
  const deployments = [
    ...snapshot.deployments,
    ...staleEnvironments.flatMap(e => e.deployments),
  ]
    .filter(d => d.kind === 'proxy')
    .map(d => ({
      environment: d.environment,
      proxy: d.name,
      deployStartTime: d.deployStartTime,
    }));
  const environments = view.columns;
  const reads = new Map(
    (await store.runs(organization)).map(r => [r.environment, r]),
  );
  const covered = (read: UsageEnvironment | undefined) =>
    read?.lastDay && read.coveredFrom
      ? daysFrom(read.coveredFrom, read.lastDay)
      : 0;

  const series: UsageSeries[] = [];
  const windows = windowsOf(config);
  for (const environment of environments) {
    const read = reads.get(environment);
    const days = covered(read);
    if (read?.status !== 'ok' || !days) continue;
    // The covered days are a window of their own: no sum straddles their start.
    const all = [...new Set([...windows, days])].sort((a, b) => a - b);
    series.push(
      ...asSeries(
        environment,
        read.lastDay!,
        all,
        await store.windows(organization, environment, read.lastDay!, all),
      ),
    );
  }

  const result = classifyUsage({
    deployments: deployments.filter(d => names.has(d.proxy)),
    runs: [...reads.values()].map(read => {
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
    }),
    series,
    lastSeen: await store.lastSeen(organization),
    windows: config.dormancy.windows,
    rules: config.dormancy.rules,
    exceptions: config.dormancy.exceptions,
    assignments: assignments(view),
    toleranceHours: config.usage.toleranceHours,
    now,
  });

  const severity = new Map(config.dormancy.rules.map(r => [r.id, r.severity]));
  const proxies = new Map<string, UsageProxy['environments']>();
  for (const verdict of result.verdicts) {
    const { proxy, ...rest } = verdict;
    const read = reads.get(verdict.environment);
    const of = proxies.get(proxy) ?? [];
    proxies.set(proxy, of);
    of.push({
      ...rest,
      severity: severity.get(verdict.status),
      ...(verdict.dataCoverageDays
        ? {
            from: read?.coveredFrom,
            to: read?.lastDay,
            readAt: read?.readAt,
          }
        : {}),
    });
  }
  const column = (environment: string) => environments.indexOf(environment);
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
    proxies: [...proxies]
      .map(([name, of]) => ({
        name,
        environments: of.sort(
          (a, b) => column(a.environment) - column(b.environment),
        ),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
    undefinedExceptionClasses: result.undefinedExceptionClasses,
  };
}

/** The proxies a rule of at least `lowest` names somewhere, those silent the longest first. */
export function candidates(
  proxies: UsageProxy[],
  lowest: DormancySeverity,
): UsageProxy[] {
  const rank = (s: DormancySeverity) => SEVERITIES.indexOf(s);
  const last = (p: UsageProxy) =>
    p.environments
      .map(e => e.lastCallDate ?? '')
      .reduce((a, b) => (a > b ? a : b), '');
  return proxies
    .filter(p =>
      p.environments.some(
        e => e.severity !== undefined && rank(e.severity) >= rank(lowest),
      ),
    )
    .sort((a, b) =>
      last(a) === last(b)
        ? a.name.localeCompare(b.name)
        : last(a).localeCompare(last(b)),
    );
}
