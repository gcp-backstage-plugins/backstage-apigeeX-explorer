import type {
  RawApiProductsList,
  RawApiProxyRevision,
  RawApisList,
  RawDeploymentsList,
  RawFlowHook,
  RawSharedFlowsList,
  RawStats,
  RawTargetServer,
} from './rawSchemas';
import type {
  ApiProductInfo,
  Deployment,
  EnvironmentResources,
  FlowHookPoint,
  ObservedSnapshot,
  ProxyInfo,
  TargetServer,
  TlsInfo,
  UsageSeries,
} from './types';

/** The raw responses of one organisation, assembled by the caller (the fixture loader, later the collectors). */
export interface RawOrganization {
  /** The organisation id: it is in the request path, not in any response. */
  organization: string;
  apisList: RawApisList;
  sharedFlowsList: RawSharedFlowsList;
  /** `deployments.list` without `sharedFlows`: API proxy deployments. */
  deploymentsList: RawDeploymentsList;
  /** `deployments.list?sharedFlows=true`: shared flow deployments. */
  sharedFlowDeploymentsList: RawDeploymentsList;
  revisions: RawApiProxyRevision[];
  organizationKeyValueMaps: string[];
  proxyKeyValueMaps: Record<string, string[]>;
  environments: Array<{
    environment: string;
    targetServers: RawTargetServer[];
    flowHooks: RawFlowHook[];
    keyValueMaps: string[];
  }>;
  /**
   * `apiproducts.list?expand=true`, when asked for. `complete` is false when the read was refused or truncated (the
   * caller knows; the response carries no page token).
   */
  apiProducts?: { response?: RawApiProductsList; complete: boolean };
}

const iso = (ms: string | number): string => new Date(Number(ms)).toISOString();

function listed(p: NonNullable<RawApisList['proxies']>[number]): ProxyInfo {
  const out: ProxyInfo = { name: p.name, revisions: p.revision ?? [] };
  if (p.latestRevisionId !== undefined)
    out.latestRevisionId = p.latestRevisionId;
  if (p.metaData?.createdAt !== undefined)
    out.createdAt = iso(p.metaData.createdAt);
  if (p.metaData?.lastModifiedAt !== undefined)
    out.lastModifiedAt = iso(p.metaData.lastModifiedAt);
  if (p.space !== undefined) out.space = p.space;
  return out;
}

function tls(t: NonNullable<RawTargetServer['sSLInfo']>): TlsInfo {
  const out: TlsInfo = {};
  for (const k of [
    'enabled',
    'clientAuthEnabled',
    'keyStore',
    'keyAlias',
    'trustStore',
    'ignoreValidationErrors',
    'protocols',
    'ciphers',
    'enforce',
  ] as const) {
    if (t[k] !== undefined) (out as Record<string, unknown>)[k] = t[k];
  }
  if (t.commonName) out.commonName = { ...t.commonName };
  return out;
}

function targetServer(t: RawTargetServer): TargetServer {
  const out: TargetServer = { name: t.name, host: t.host, port: t.port };
  if (t.isEnabled !== undefined) out.enabled = t.isEnabled;
  if (t.protocol !== undefined) out.protocol = t.protocol;
  if (t.sSLInfo !== undefined) out.tls = tls(t.sSLInfo);
  return out;
}

function apiProduct(
  p: NonNullable<RawApiProductsList['apiProduct']>[number],
): ApiProductInfo {
  const out: ApiProductInfo = {
    name: p.name,
    environments: p.environments ?? [],
    proxies: p.proxies ?? [],
  };
  const groups = [
    p.operationGroup,
    p.graphqlOperationGroup,
    p.grpcOperationGroup,
    p.llmOperationGroup,
    p.payloadOperationGroup,
  ];
  if (groups.some(g => g !== undefined)) out.operationGroups = true;
  if (p.displayName !== undefined) out.displayName = p.displayName;
  if (p.approvalType !== undefined) out.approvalType = p.approvalType;
  const quota: NonNullable<ApiProductInfo['quota']> = {};
  if (p.quota !== undefined) quota.limit = p.quota;
  if (p.quotaInterval !== undefined) quota.interval = p.quotaInterval;
  if (p.quotaTimeUnit !== undefined) quota.timeUnit = p.quotaTimeUnit;
  if (Object.keys(quota).length) out.quota = quota;
  return out;
}

function deployments(
  raw: RawDeploymentsList,
  kind: Deployment['kind'],
  listName: string,
): Deployment[] {
  return (raw.deployments ?? []).map((d, i) => {
    // A deployment is identified by these three fields: an item without one is refused, never given a default.
    for (const field of ['apiProxy', 'revision', 'environment'] as const) {
      if (d[field] === undefined)
        throw new Error(
          `${listName}.deployments[${i}].${field}: missing in the response`,
        );
    }
    const out: Deployment = {
      kind,
      name: d.apiProxy!,
      environment: d.environment!,
      revision: d.revision!,
    };
    if (d.serviceAccount) out.serviceAccount = d.serviceAccount;
    // Optional in the API definition: absent means the age of the deployment is unknown, not 1970.
    if (d.deployStartTime !== undefined)
      out.deployStartTime = iso(d.deployStartTime);
    return out;
  });
}

/**
 * Normalises the raw responses of one organisation. A proxy named by a deployment but absent from `apis.list` makes the
 * snapshot `partial` (ADR 0003 section 9). Pure: the instant is an argument.
 */
export function normalizeSnapshot(
  raw: RawOrganization,
  collectedAt: string,
): ObservedSnapshot {
  const proxies = (raw.apisList.proxies ?? []).map(listed);
  const known = new Set(proxies.map(p => p.name));
  const proxyDeployments = deployments(
    raw.deploymentsList,
    'proxy',
    'deploymentsList',
  );
  const unlisted = [
    ...new Set(proxyDeployments.map(d => d.name).filter(n => !known.has(n))),
  ].sort();
  // A proxy that no deployment names but `apis.list` omits cannot be seen; only deployments reveal a gap.
  const environments: EnvironmentResources[] = raw.environments.map(e => ({
    environment: e.environment,
    targetServers: e.targetServers.map(targetServer),
    flowHooks: e.flowHooks.map(h => ({
      hookPoint: h.flowHookPoint as FlowHookPoint,
      ...(h.sharedFlow ? { sharedFlow: h.sharedFlow } : {}),
    })),
    keyValueMaps: e.keyValueMaps,
  }));
  const allDeployments = [
    ...proxyDeployments,
    ...deployments(
      raw.sharedFlowDeploymentsList,
      'sharedFlow',
      'sharedFlowDeploymentsList',
    ),
  ];
  const read = new Set(environments.map(e => e.environment));
  const notChecked = [
    ...new Set(
      allDeployments.map(d => d.environment).filter(n => !read.has(n)),
    ),
  ].sort();
  return {
    organization: raw.organization,
    collectedAt,
    coverage: unlisted.length ? 'partial' : 'complete',
    unlisted,
    ...(notChecked.length ? { notCheckedEnvironments: notChecked } : {}),
    proxies,
    sharedFlows: (raw.sharedFlowsList.sharedFlows ?? []).map(listed),
    deployments: allDeployments,
    revisionInfo: raw.revisions.map(r => ({
      proxy: r.name ?? '',
      revision: r.revision ?? '',
      ...(r.basepaths ? { basepaths: r.basepaths } : {}),
      ...(r.sharedFlows ? { sharedFlows: r.sharedFlows } : {}),
      ...(r.targetServers ? { targetServers: r.targetServers } : {}),
    })),
    organizationKeyValueMaps: raw.organizationKeyValueMaps,
    proxyKeyValueMaps: Object.entries(raw.proxyKeyValueMaps).flatMap(
      ([proxy, names]) => names.map(name => ({ proxy, name })),
    ),
    environments,
    ...(raw.apiProducts
      ? {
          apiProducts: {
            coverage: raw.apiProducts.complete
              ? ('complete' as const)
              : ('partial' as const),
            items: (raw.apiProducts.response?.apiProduct ?? []).map(apiProduct),
          },
        }
      : {}),
  };
}

const METRIC_FIELDS: Record<string, 'requests' | 'errors' | undefined> = {
  'sum(message_count)': 'requests',
  'sum(is_error)': 'errors',
};

/**
 * Normalises one `stats` response (dimension `apiproxy`, `timeUnit=day`, `select=sum(message_count),sum(is_error)`)
 * into one daily series per proxy, newest day first. Values arrive as strings ("39.0"); a day with no bucket is
 * absent, never zero-filled.
 *
 * @public
 */
export function normalizeUsage(
  environment: string,
  stats: RawStats,
): UsageSeries[] {
  const out: UsageSeries[] = [];
  for (const env of stats.environments ?? []) {
    if (env.name !== undefined && env.name !== environment) continue;
    for (const dim of env.dimensions ?? []) {
      const proxy = dim.individualNames?.[0] ?? dim.name ?? '';
      const byDate = new Map<string, { requests: number; errors: number }>();
      for (const m of dim.metrics ?? []) {
        const field = METRIC_FIELDS[m.name ?? ''];
        if (!field) continue;
        for (const v of m.values ?? []) {
          if (typeof v === 'string') continue;
          const date = new Date(v.timestamp).toISOString().slice(0, 10);
          const day = byDate.get(date) ?? { requests: 0, errors: 0 };
          day[field] = Number(v.value);
          byDate.set(date, day);
        }
      }
      const days = [...byDate.entries()]
        .sort(([a], [b]) => (a < b ? 1 : -1))
        .map(([date, d]) => ({ date, ...d }));
      if (days.length) out.push({ environment, proxy, days });
    }
  }
  return out;
}
