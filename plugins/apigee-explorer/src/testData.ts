/**
 * Neutral answers of the API for the tests: built by the engines of `-common`, so that no shape or field is invented,
 * and checked against the contracts of the API by `testData.test.ts`.
 */
import {
  buildMatrix,
  checkAllowedEnvironments,
  computeDrift,
  countDriftFindings,
  DriftFinding,
  DriftUnplacedResponse,
  parseDesiredState,
  SpaceDriftResponse,
  ObservedSnapshot,
  resolveSpaces,
  SpaceMatrixResponse,
  SpacesDocument,
  SpacesResponse,
  StatusResponse,
  UsageResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { ApigeeExplorerApi } from './api';

export const COLLECTED_AT = '2026-01-15T08:30:00.000Z';

export interface FixtureOptions {
  proxies?: number;
  environments?: string[];
  allowed?: string[];
}

export function fixtureDocument(
  names: string[],
  allowed?: string[],
): SpacesDocument {
  return {
    schemaVersion: '1.1',
    spaces: [
      {
        id: 'payments',
        title: 'Payments',
        owner: 'group:default/team-a',
        proxies: names.map(name => ({ name })),
        ...(allowed ? { allowedEnvironments: allowed } : {}),
      },
      {
        id: 'orders',
        title: 'Orders',
        owner: 'group:default/team-b',
        proxies: [{ name: 'shared-name' }],
      },
    ],
  };
}

export function proxyNames(count: number): string[] {
  const named = ['billing-api', 'refunds-api', 'invoices-api', 'ledger-api'];
  return Array.from(
    { length: count },
    (_, i) => named[i] ?? `service-${String(i).padStart(3, '0')}-api`,
  );
}

export function fixtureSnapshot(
  names: string[],
  environments: string[],
): ObservedSnapshot {
  return {
    organization: 'example-org',
    collectedAt: COLLECTED_AT,
    coverage: 'complete',
    unlisted: [],
    proxies: [...names, 'shared-name'].map(name => ({
      name,
      revisions: ['1', '2', '3'],
    })),
    sharedFlows: [{ name: 'common-security', revisions: ['4'] }],
    deployments: [
      // billing-api is everywhere and differs; refunds-api is only in the first environment.
      ...names.flatMap((name, p) =>
        environments
          .filter((_, e) => !(p === 1 && e > 0))
          .map((environment, e) => ({
            kind: 'proxy' as const,
            name,
            environment,
            revision: p === 0 && e > 0 ? '2' : '3',
            deployStartTime: '2026-01-02T10:00:00.000Z',
          })),
      ),
      ...environments.map(environment => ({
        kind: 'sharedFlow' as const,
        name: 'common-security',
        environment,
        revision: '4',
      })),
    ],
    revisionInfo: ['2', '3'].map(revision => ({
      proxy: names[0],
      revision,
      sharedFlows: ['common-security'],
      targetServers: ['backend'],
    })),
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: [],
    environments: environments.map(environment => ({
      environment,
      targetServers: [
        { name: 'backend', host: 'backend.example.com', port: 443 },
      ],
      flowHooks: [
        { hookPoint: 'PreProxyFlowHook', sharedFlow: 'common-security' },
      ],
      keyValueMaps: ['settings'],
    })),
  };
}

export function matrixAnswer(
  options: FixtureOptions = {},
  overrides: Partial<SpaceMatrixResponse> = {},
): SpaceMatrixResponse {
  const environments = options.environments ?? ['dev', 'test', 'prod'];
  const names = proxyNames(options.proxies ?? 3);
  const document = fixtureDocument(names, options.allowed);
  const snapshot = fixtureSnapshot(names, environments);
  const resolution = resolveSpaces(document, [...names, 'shared-name']);
  const matrix = buildMatrix(snapshot, environments, resolution);
  const rows = matrix.rows.filter(
    r =>
      r.kind === 'sharedFlow' ||
      (r.space?.status === 'assigned' && r.space.space === 'payments'),
  );
  const restriction = checkAllowedEnvironments(document, resolution, snapshot, {
    knownEnvironments: environments,
  });
  return {
    status: 'ok',
    organization: 'example-org',
    freshness: {
      collectedAt: COLLECTED_AT,
      coverage: 'complete',
      notCheckedEnvironments: [],
      unlistedCount: 0,
      staleEnvironments: [],
      failedEnvironments: [],
      warnings: [],
    },
    sources: {
      spaces: { status: 'ok' },
      annotations: { status: 'ok' },
    },
    space: {
      id: 'payments',
      declared: true,
      title: 'Payments',
      owner: 'group:default/team-a',
      proxyCount: names.length,
      conflictCount: 0,
    },
    matrix: { ...matrix, rows },
    page: { limit: 1000, offset: 0, total: rows.length },
    conflicts: resolution.conflicts,
    ...(options.allowed
      ? {
          environmentRestriction: {
            allowedEnvironments: options.allowed,
            coverage: restriction.coverage,
            notCheckedEnvironments: restriction.notCheckedEnvironments,
            notCheckedProxies: [],
            findings: restriction.findings,
            findingCount: restriction.findings.length,
            warnings: restriction.warnings,
          },
        }
      : {}),
    staleDeployments: [],
    revision: 'r1',
    ...overrides,
  };
}

export function spacesAnswer(
  overrides: Partial<SpacesResponse> = {},
  proxies = 3,
): SpacesResponse {
  return {
    status: 'ok',
    organization: 'example-org',
    sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
    revision: 'r1',
    spaces: [
      {
        id: 'orders',
        declared: true,
        title: 'Orders',
        proxyCount: 0,
        conflictCount: 1,
      },
      {
        id: 'payments',
        declared: true,
        title: 'Payments',
        proxyCount: proxies,
        conflictCount: 1,
      },
    ],
    conflicts: [
      { proxy: 'shared-name', spaces: ['orders', 'payments'], layer: 'name' },
    ],
    conflictCount: 1,
    unassigned: ['legacy-api', 'probe-api'],
    unassignedCount: 2,
    ignoredExceptions: [],
    ignoredExceptionCount: 0,
    page: { limit: 200, offset: 0, total: 2 },
    ...overrides,
  };
}

const OBSERVED = '2026-01-15T09:00:00.000Z';

/**
 * A desired state beside `fixtureSnapshot` of three proxies: `billing-api` differs in test and prod, `refunds-api`
 * is not declared, `ledger-api` is declared and missing.
 */
export function driftFindings(generatedAt = COLLECTED_AT): DriftFinding[] {
  const declared = [
    {
      name: 'billing-api',
      revision: '3',
      sourceUrl: 'https://git.example.com/billing.tf',
    },
    { name: 'invoices-api', revision: '3' },
  ];
  const parsed = parseDesiredState({
    schemaVersion: '1.1',
    organization: 'example-org',
    generatedAt,
    generator: 'ci',
    environments: ['dev', 'test', 'prod'].map(name => ({
      name,
      proxies:
        name === 'dev'
          ? [...declared, { name: 'ledger-api', revision: '1' }]
          : declared,
    })),
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return computeDrift(
    { status: 'loaded', document: parsed.data },
    fixtureSnapshot(proxyNames(3), ['dev', 'test', 'prod']),
    {
      now: OBSERVED,
      maxDesiredAgeHours: 48,
      exclusions: [
        {
          resourceType: 'sharedFlow',
          name: 'common-security',
          reason: 'owned by the platform team',
        },
      ],
    },
  ).findings;
}

const RANK = ['changed', 'missing', 'unmanaged', 'unknown', 'excluded'];
const rank = (f: DriftFinding) =>
  RANK.includes(f.kind) ? RANK.indexOf(f.kind) : RANK.length;

export function driftAnswer(
  overrides: Partial<SpaceDriftResponse> = {},
  findings: DriftFinding[] = driftFindings(),
): SpaceDriftResponse {
  return {
    status: 'ok',
    organization: 'example-org',
    sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
    desired: {
      status: 'loaded',
      generatedAt: COLLECTED_AT,
      lastRead: 'ok',
      errorCount: 0,
    },
    evaluation: { evaluatedAt: OBSERVED, outdated: false },
    deviations: [],
    warnings: [],
    coverage: 'complete',
    notCheckedEnvironments: [],
    allClear: false,
    reasons: ['deviations'],
    space: { id: 'payments', title: 'Payments' },
    findings: [...findings].sort((a, b) => rank(a) - rank(b)),
    counts: countDriftFindings(
      findings.filter(f => f.resourceType === 'proxy'),
    ),
    sharedCounts: countDriftFindings(
      findings.filter(f => f.resourceType !== 'proxy'),
    ),
    page: { limit: 1000, offset: 0, total: findings.length },
    ...overrides,
  };
}

export function unplacedAnswer(
  overrides: Partial<DriftUnplacedResponse> = {},
  findings: DriftFinding[] = [],
): DriftUnplacedResponse {
  const { space, sharedCounts, ...answer } = driftAnswer({}, findings);
  return {
    ...answer,
    counts: countDriftFindings(findings),
    reasons: findings.some(f => ['changed', 'missing'].includes(f.kind))
      ? ['deviations']
      : [],
    ...overrides,
  };
}

/** The `drift` field of the matrix that goes with these findings. */
export function matrixDrift(
  findings: DriftFinding[] = driftFindings(),
): NonNullable<SpaceMatrixResponse['drift']> {
  return {
    status: 'ok',
    deviations: [],
    allClear: false,
    reasons: ['deviations'],
    cells: findings.flatMap(f =>
      (f.resourceType === 'proxy' || f.resourceType === 'sharedFlow') &&
      f.environment !== null
        ? [
            {
              kind: f.resourceType,
              name: f.name,
              environment: f.environment,
              finding: f.kind,
            },
          ]
        : [],
    ),
  };
}

export function statusAnswer(): StatusResponse {
  return {
    status: 'ok',
    configured: true,
    demo: false,
    invalidSections: [],
    invalidKeys: [],
    storage: { status: 'ok' },
    collector: { enabled: true },
    usage: { enabled: false },
    organizations: [{ name: 'example-org', environments: ['dev'] }],
    sources: {
      spaces: { status: 'ok', errorCount: 0, errors: [], warningCount: 0 },
      annotations: { status: 'ok', warningCount: 0, warnings: [] },
    },
  };
}

export function usageAnswer(over: Partial<UsageResponse> = {}): UsageResponse {
  return {
    status: 'disabled',
    traffic:
      'Every call Apigee counts: errors, health checks and robots included.',
    windows: [7, 30, 90],
    rules: [],
    environments: [],
    proxies: [],
    silencedBy: [],
    inventory: 'complete',
    undefinedExceptionClasses: [],
    page: { limit: 1000, offset: 0, total: 0 },
    ...over,
  };
}

export function fakeApi(
  overrides: Partial<ApigeeExplorerApi> = {},
): jest.Mocked<ApigeeExplorerApi> {
  return {
    getStatus: jest.fn(overrides.getStatus ?? (async () => statusAnswer())),
    requestRefresh: jest.fn(
      overrides.requestRefresh ??
        (async () => ({ runId: 'run', coalesced: false })),
    ),
    getRefreshRun: jest.fn(
      overrides.getRefreshRun ??
        (async () => ({
          id: 'run',
          scope: 'inventory' as const,
          state: 'succeeded' as const,
          requestedAt: COLLECTED_AT,
        })),
    ),
    getSpaceUsage: jest.fn(
      overrides.getSpaceUsage ?? (async () => usageAnswer()),
    ),
    getProxyUsage: jest.fn(
      overrides.getProxyUsage ?? (async () => usageAnswer()),
    ),
    listSpaces: jest.fn(overrides.listSpaces ?? (async () => spacesAnswer())),
    getSpaceMatrix: jest.fn(
      overrides.getSpaceMatrix ?? (async () => matrixAnswer()),
    ),
    getSpaceDrift: jest.fn(
      overrides.getSpaceDrift ?? (async () => driftAnswer()),
    ),
    getUnplacedDrift: jest.fn(
      overrides.getUnplacedDrift ??
        (async () =>
          unplacedAnswer({
            status: 'not-configured',
            counts: undefined,
            reasons: ['not-configured'],
          })),
    ),
    getProxy: jest.fn(
      overrides.getProxy ??
        (async () => ({
          status: 'ok' as const,
          sources: {
            spaces: { status: 'ok' as const },
            annotations: { status: 'ok' as const },
          },
        })),
    ),
  };
}
