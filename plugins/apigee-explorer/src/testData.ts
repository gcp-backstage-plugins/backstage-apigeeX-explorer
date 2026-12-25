/**
 * Neutral answers of the API for the tests: built by the engines of `-common`, so that no shape or field is invented,
 * and checked against the contracts of the API by `testData.test.ts`.
 */
import {
  buildMatrix,
  checkAllowedEnvironments,
  ObservedSnapshot,
  resolveSpaces,
  SpaceMatrixResponse,
  SpacesDocument,
  SpacesResponse,
  StatusResponse,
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

export function statusAnswer(): StatusResponse {
  return {
    status: 'ok',
    configured: true,
    demo: false,
    invalidSections: [],
    invalidKeys: [],
    storage: { status: 'ok' },
    collector: { enabled: true },
    organizations: [{ name: 'example-org', environments: ['dev'] }],
    sources: {
      spaces: { status: 'ok', errorCount: 0, errors: [], warningCount: 0 },
      annotations: { status: 'ok', warningCount: 0, warnings: [] },
    },
  };
}

export function fakeApi(
  overrides: Partial<ApigeeExplorerApi> = {},
): jest.Mocked<ApigeeExplorerApi> {
  return {
    getStatus: jest.fn(overrides.getStatus ?? (async () => statusAnswer())),
    listSpaces: jest.fn(overrides.listSpaces ?? (async () => spacesAnswer())),
    getSpaceMatrix: jest.fn(
      overrides.getSpaceMatrix ?? (async () => matrixAnswer()),
    ),
  };
}
