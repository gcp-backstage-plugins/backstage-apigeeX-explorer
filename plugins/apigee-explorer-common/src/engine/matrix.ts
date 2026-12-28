import type {
  Matrix,
  MatrixCell,
  MatrixDeployedRevision,
  MatrixEnvironment,
  MatrixRow,
  MatrixRowKind,
  MatrixSpaceAssignment,
  MatrixSpacesInput,
} from '../api';
import type { Deployment, ObservedSnapshot, ProxyRevisionInfo } from '../model';
import { environmentsNotChecked } from './environments';

const byText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};
const sorted = (items: Iterable<string>): string[] => [...items].sort(byText);

const DIGITS = /^\d+$/;
/** Revision ids are opaque; digit-only ones sort by number, then the others as text. Total and deterministic. */
function byRevision(a: string, b: string): number {
  const da = DIGITS.test(a);
  const db = DIGITS.test(b);
  if (da && db) return a.length - b.length || byText(a, b);
  if (da !== db) return da ? -1 : 1;
  return byText(a, b);
}

/** Deployments of one row, by environment, one entry per distinct revision. */
type ByEnvironment = Map<string, Map<string, Deployment>>;

/** Groups the deployments by kind, name and environment in one pass; ignores unconfigured environments. */
function groupDeployments(
  deployments: readonly Deployment[],
  configured: ReadonlySet<string>,
): Record<MatrixRowKind, Map<string, ByEnvironment>> {
  const out: Record<MatrixRowKind, Map<string, ByEnvironment>> = {
    proxy: new Map(),
    sharedFlow: new Map(),
  };
  for (const d of deployments) {
    if (!configured.has(d.environment)) continue;
    const rows = out[d.kind];
    let envs = rows.get(d.name);
    if (!envs) rows.set(d.name, (envs = new Map()));
    let revisions = envs.get(d.environment);
    if (!revisions) envs.set(d.environment, (revisions = new Map()));
    if (!revisions.has(d.revision)) revisions.set(d.revision, d);
  }
  return out;
}

/** The names of a row set: the listed ones in snapshot order, then the deployed-but-unlisted ones by name. */
function rowNames(
  listed: ReadonlyArray<{ name: string }>,
  deployed: ReadonlyMap<string, unknown>,
  unlisted: readonly string[] = [],
): Array<{ name: string; listed: boolean }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; listed: boolean }> = [];
  for (const { name } of listed) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, listed: true });
  }
  for (const name of sorted(new Set([...deployed.keys(), ...unlisted]))) {
    if (!seen.has(name)) out.push({ name, listed: false });
  }
  return out;
}

/** Union of one resource list over the deployed revisions, or undefined when any revision did not provide it. */
function resourceUnion(
  revisions: readonly string[],
  info: ReadonlyMap<string, ProxyRevisionInfo> | undefined,
  field: 'sharedFlows' | 'targetServers',
): string[] | undefined {
  const names = new Set<string>();
  for (const revision of revisions) {
    const list = info?.get(revision)?.[field];
    if (list === undefined) return undefined;
    for (const n of list) names.add(n);
  }
  return sorted(names);
}

function spaceAssignments(
  spaces: MatrixSpacesInput,
): Map<string, MatrixSpaceAssignment> {
  const out = new Map<string, MatrixSpaceAssignment>();
  for (const space of spaces.bySpace) {
    for (const { name } of space.proxies) {
      if (!out.has(name))
        out.set(name, { status: 'assigned', space: space.id });
    }
  }
  // The resolver's verdict wins: a conflicting proxy is assigned to none.
  for (const c of spaces.conflicts ?? []) {
    out.set(c.proxy, { status: 'conflict', spaces: sorted(c.spaces) });
  }
  return out;
}

function skew(distinctRevisions: number, unknownCell: boolean) {
  if (distinctRevisions > 1) return 'yes' as const;
  return unknownCell ? ('unknown' as const) : ('no' as const);
}

/**
 * Builds the cross-environment matrix (ADR 0004 section 4): one row per API proxy and per shared flow, one cell per
 * configured environment, in the configured order. Pure: no I/O, no clock, the snapshot is not modified, and the work
 * is linear in the deployments.
 *
 * - A cell is `deployed` (every revision observed there), `absent`, or `unknown` when the environment is not in the
 *   snapshot or when the snapshot is `partial` (nothing proves an absence then, ADR 0003 section 9).
 * - Environment names are opaque: order and membership come only from `environments`.
 * - `spaces` (the resolver output, optional) only adds the assignment of each proxy row.
 */
export function buildMatrix(
  snapshot: ObservedSnapshot,
  environments: readonly string[],
  spaces?: MatrixSpacesInput,
): Matrix {
  const names = [...new Set(environments)];
  const configured = new Set(names);
  const collected = new Map(snapshot.environments.map(e => [e.environment, e]));
  const partial = snapshot.coverage === 'partial';

  const columns: MatrixEnvironment[] = names.map(name => {
    const env = collected.get(name);
    if (!env) return { name, collected: false };
    return {
      name,
      collected: true,
      resources: {
        targetServers: sorted(env.targetServers.map(t => t.name)),
        flowHooks: env.flowHooks.map(h => ({ ...h })),
        keyValueMaps: sorted(env.keyValueMaps),
      },
    };
  });

  const grouped = groupDeployments(snapshot.deployments, configured);

  const revisionInfo = new Map<string, Map<string, ProxyRevisionInfo>>();
  for (const info of snapshot.revisionInfo) {
    let revisions = revisionInfo.get(info.proxy);
    if (!revisions) revisionInfo.set(info.proxy, (revisions = new Map()));
    revisions.set(info.revision, info);
  }
  const proxyKvms = new Map<string, Set<string>>();
  for (const { proxy, name } of snapshot.proxyKeyValueMaps) {
    let set = proxyKvms.get(proxy);
    if (!set) proxyKvms.set(proxy, (set = new Set()));
    set.add(name);
  }
  const assignments = spaces ? spaceAssignments(spaces) : undefined;

  const buildRow = (
    kind: MatrixRowKind,
    name: string,
    listed: boolean,
  ): MatrixRow => {
    const deployed = grouped[kind].get(name);
    const distinct = new Set<string>();
    let unknownCell = false;
    const cells: MatrixCell[] = names.map(environment => {
      const revisions = deployed?.get(environment);
      if (!revisions) {
        if (!collected.has(environment) || partial) unknownCell = true;
        if (!collected.has(environment))
          return {
            environment,
            status: 'unknown',
            reason: 'environment-not-collected',
          };
        if (partial)
          return {
            environment,
            status: 'unknown',
            reason: 'inventory-incomplete',
          };
        return { environment, status: 'absent' };
      }
      const ids = [...revisions.keys()].sort(byRevision);
      ids.forEach(id => distinct.add(id));
      const cell: MatrixCell = {
        environment,
        status: 'deployed',
        revisions: ids.map((id): MatrixDeployedRevision => {
          const { deployStartTime } = revisions.get(id)!;
          return deployStartTime === undefined
            ? { revision: id }
            : { revision: id, deployStartTime };
        }),
      };
      if (kind === 'proxy') {
        const info = revisionInfo.get(name);
        const sharedFlows = resourceUnion(ids, info, 'sharedFlows');
        const targetServers = resourceUnion(ids, info, 'targetServers');
        if (sharedFlows) cell.sharedFlows = sharedFlows;
        if (targetServers) cell.targetServers = targetServers;
      }
      return cell;
    });
    const row: MatrixRow = {
      kind,
      name,
      listed,
      cells,
      revisionSkew: skew(distinct.size, unknownCell),
    };
    if (kind === 'proxy') {
      row.proxyKeyValueMaps = sorted(proxyKvms.get(name) ?? []);
      if (assignments)
        row.space = assignments.get(name) ?? { status: 'unassigned' };
    }
    return row;
  };

  // Row membership comes from every deployment, before the environment filter (a deployment-only row survives
  // when its only environment is not configured); cells stay limited to the configured environments.
  const deployedSharedFlows = new Map<string, true>();
  for (const d of snapshot.deployments)
    if (d.kind === 'sharedFlow') deployedSharedFlows.set(d.name, true);

  const rows: MatrixRow[] = [
    ...rowNames(snapshot.proxies, grouped.proxy, snapshot.unlisted).map(r =>
      buildRow('proxy', r.name, r.listed),
    ),
    ...rowNames(snapshot.sharedFlows, deployedSharedFlows).map(r =>
      buildRow('sharedFlow', r.name, r.listed),
    ),
  ];

  return {
    organization: snapshot.organization,
    collectedAt: snapshot.collectedAt,
    coverage: snapshot.coverage,
    unlisted: [...snapshot.unlisted],
    notCheckedEnvironments: environmentsNotChecked(snapshot, names),
    environments: columns,
    organizationKeyValueMaps: sorted(snapshot.organizationKeyValueMaps),
    rows,
  };
}
