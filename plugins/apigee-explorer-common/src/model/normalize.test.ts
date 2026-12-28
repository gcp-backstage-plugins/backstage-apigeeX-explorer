import {
  normalizeSnapshot,
  normalizeUsage,
  RawOrganization,
} from './normalize';
import type { RawStats } from './rawSchemas';

const base = (deployments: unknown[]): RawOrganization =>
  ({
    organization: 'my-org',
    apisList: { proxies: [{ name: 'orders-api' }] },
    sharedFlowsList: {},
    deploymentsList: { deployments },
    sharedFlowDeploymentsList: {},
    revisions: [],
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: {},
    environments: [],
  } as RawOrganization);

const NOW = '2026-11-30T12:00:00.000Z';

describe('normalizeSnapshot deployments', () => {
  it('keeps a missing deployStartTime missing, never the epoch', () => {
    const snapshot = normalizeSnapshot(
      base([{ environment: 'env-dev', apiProxy: 'orders-api', revision: '1' }]),
      NOW,
    );
    expect(snapshot.deployments).toEqual([
      {
        kind: 'proxy',
        name: 'orders-api',
        environment: 'env-dev',
        revision: '1',
      },
    ]);
    expect('deployStartTime' in snapshot.deployments[0]).toBe(false);
  });

  it.each(['apiProxy', 'revision', 'environment'])(
    'rejects a deployment without %s, naming its path',
    field => {
      const item: Record<string, string> = {
        environment: 'env-dev',
        apiProxy: 'orders-api',
        revision: '1',
        deployStartTime: '1700000000000',
      };
      delete item[field];
      expect(() =>
        normalizeSnapshot(
          base([{ environment: 'x', apiProxy: 'y', revision: '1' }, item]),
          NOW,
        ),
      ).toThrow(`deploymentsList.deployments[1].${field}`);
    },
  );

  it('rejects a shared flow deployment without a name, naming its path', () => {
    const raw = base([]);
    raw.sharedFlowDeploymentsList = {
      deployments: [{ environment: 'env-dev', revision: '1' }],
    };
    expect(() => normalizeSnapshot(raw, NOW)).toThrow(
      'sharedFlowDeploymentsList.deployments[0].apiProxy',
    );
  });
});

describe('normalizeSnapshot environments not checked', () => {
  it('lists the environments a deployment names and that were not read', () => {
    const raw = base([
      { environment: 'env-prod', apiProxy: 'orders-api', revision: '1' },
      { environment: 'env-dev', apiProxy: 'orders-api', revision: '1' },
    ]);
    raw.environments = [
      {
        environment: 'env-dev',
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      },
    ];
    expect(normalizeSnapshot(raw, NOW).notCheckedEnvironments).toEqual([
      'env-prod',
    ]);
  });
});

describe('normalizeUsage', () => {
  const stats = (count: Array<[number, string]>): RawStats => ({
    environments: [
      {
        name: 'env-prod',
        dimensions: [
          {
            name: 'orders-api',
            individualNames: ['orders-api'],
            metrics: [
              {
                name: 'sum(message_count)',
                values: count.map(([timestamp, value]) => ({
                  timestamp,
                  value,
                })),
              },
              {
                name: 'sum(is_error)',
                values: count.map(([timestamp]) => ({
                  timestamp,
                  value: '0.0',
                })),
              },
            ],
          },
        ],
      },
    ],
  });

  it('keeps a zero bucket as a day with zero requests', () => {
    const [series] = normalizeUsage(
      'env-prod',
      stats([
        [Date.parse('2026-11-30T00:00:00Z'), '0.0'],
        [Date.parse('2026-11-29T00:00:00Z'), '5.0'],
      ]),
    );
    expect(series.days).toEqual([
      { date: '2026-11-30', requests: 0, errors: 0 },
      { date: '2026-11-29', requests: 5, errors: 0 },
    ]);
  });
});
