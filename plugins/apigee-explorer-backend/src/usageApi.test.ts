/** The traffic and the candidates through the started plugin (LOT-023, #34). */
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import type { ObservedSnapshot } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import {
  createSimulatedUsageSource,
  SimulatedFaults,
  SimulatedTraffic,
} from './apigee/analyticsSimulator';
import { createApigeeExplorerPlugin } from './plugin';
import { prepareDatabase } from './store/database';
import { SnapshotStore } from './store/snapshotStore';
import { describePostgres, postgres } from './store/__testUtils__/testDatabase';

jest.setTimeout(120_000);

const BASE = '/api/apigee-explorer';
const OPENAPI = path.resolve(__dirname, '../openapi.json');

function conforms(url: string, status: number, body: unknown) {
  const document = JSON.parse(fs.readFileSync(OPENAPI, 'utf8'));
  const route = url.split('?')[0];
  let template = route;
  if (/^\/v1\/spaces\/[^/]+\/usage$/.test(route)) {
    template = '/v1/spaces/{id}/usage';
  }
  const response = document.paths[template].get.responses[String(status)];
  const schema = response.$ref
    ? document.components.responses[response.$ref.split('/').pop()]
    : response;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile({
    ...schema.content['application/json'].schema,
    components: document.components,
  });
  if (!validate(body)) {
    throw new Error(
      `${url} ${status} does not match openapi.json: ${ajv.errorsText(
        validate.errors,
      )}`,
    );
  }
}

const DAY = 86_400_000;
const date = (back: number) =>
  new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const daily = (days: number) =>
  Array.from({ length: days }, (_, i) => ({
    date: date(i),
    requests: 4,
    errors: 1,
  }));

const ENVIRONMENTS = ['env-dev', 'env-prod'];
/** `pay-api` and `order-api` deployed everywhere, long ago; `fresh-api` in prod, three days ago. */
function snapshot(): ObservedSnapshot {
  const old = new Date(Date.now() - 400 * DAY).toISOString();
  return {
    organization: 'my-org',
    collectedAt: new Date().toISOString(),
    coverage: 'complete',
    unlisted: [],
    proxies: ['pay-api', 'order-api', 'fresh-api'].map(name => ({
      name,
      revisions: ['1'],
    })),
    sharedFlows: [],
    deployments: [
      ...['pay-api', 'order-api'].flatMap(name =>
        ENVIRONMENTS.map(environment => ({
          kind: 'proxy' as const,
          name,
          environment,
          revision: '1',
          deployStartTime: old,
        })),
      ),
      {
        kind: 'proxy' as const,
        name: 'fresh-api',
        environment: 'env-prod',
        revision: '1',
        deployStartTime: new Date(Date.now() - 3 * DAY).toISOString(),
      },
    ],
    revisionInfo: [],
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: [],
    environments: ENVIRONMENTS.map(environment => ({
      environment,
      targetServers: [],
      flowHooks: [],
      keyValueMaps: [],
    })),
  };
}

const SPACES = {
  schemaVersion: '1.0',
  spaces: [
    {
      id: 'payments',
      title: 'P',
      owner: 'team',
      proxies: [
        { name: 'pay-api' },
        { name: 'order-api' },
        { name: 'fresh-api' },
      ],
    },
  ],
};

/** `order-api` has no call in prod; it is still called in dev. */
const TRAFFIC: SimulatedTraffic = {
  'env-dev': { 'pay-api': daily(91), 'order-api': daily(91) },
  'env-prod': { 'pay-api': daily(91) },
};

const DORMANCY = {
  rules: [
    { id: 'dead', windowDays: 90, maxRequests: 0, severity: 'high' },
    { id: 'dormant', windowDays: 30, maxRequests: 0, severity: 'medium' },
  ],
};

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function manualScheduler() {
  const tasks = new Map<string, (signal: AbortSignal) => unknown>();
  const run = async (id: string) => {
    await tasks.get(id)!(new AbortController().signal);
  };
  const factory = createServiceFactory({
    service: coreServices.scheduler,
    deps: {},
    factory: () =>
      ({
        scheduleTask: async (task: any) => {
          tasks.set(task.id, task.fn);
          if (task.id !== 'inventory') await run(task.id);
        },
        triggerTask: async () => {},
      } as any),
  });
  return { factory, run, tasks };
}

describePostgres('the traffic in the started plugin', () => {
  const database = postgres();

  async function start(
    options: {
      enabled?: boolean;
      traffic?: SimulatedTraffic;
      faults?: Record<string, SimulatedFaults>;
      extra?: object;
    } = {},
  ) {
    const knex = await database();
    await prepareDatabase(
      { getClient: async () => knex },
      mockServices.logger.mock(),
    );
    const store = new SnapshotStore(knex);
    const id = await store.startRun('inventory', 'my-org', new Date());
    await store.saveInventory(id, {
      snapshot: snapshot(),
      failedEnvironments: [],
      warnings: [],
      apiCalls: 1,
      endedAt: new Date(),
      revisions: [],
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-api-'));
    dirs.push(dir);
    // test: temporary directory, name written in the test
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    fs.writeFileSync(path.join(dir, 'spaces.json'), JSON.stringify(SPACES));
    const asked: string[] = [];
    const scheduler = manualScheduler();
    const { server } = await startTestBackend({
      features: [
        createApigeeExplorerPlugin({
          usageSource: () => ({
            collectUsage: (organization, environment, range) => {
              asked.push(environment);
              return createSimulatedUsageSource(
                options.traffic ?? TRAFFIC,
                options.faults?.[environment],
              ).collectUsage(organization, environment, range);
            },
          }),
        }),
        mockServices.logger.mock().factory,
        createServiceFactory({
          service: coreServices.database,
          deps: {},
          factory: () => ({ getClient: async () => knex }),
        }),
        catalogServiceMock.factory({ entities: [] }),
        scheduler.factory,
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: {
              organizations: [{ name: 'my-org', environments: ENVIRONMENTS }],
              sources: { baseDir: dir, spaces: { path: 'spaces.json' } },
              dormancy: DORMANCY,
              ...(options.enabled === false
                ? {}
                : { usage: { enabled: true } }),
              ...options.extra,
            },
          },
        }),
      ],
    });
    const get = async (url: string) => {
      const res = await request(server).get(`${BASE}${url}`);
      conforms(url, res.status, res.body);
      return res;
    };
    return { get, asked, knex };
  }

  const verdicts = (body: any, proxy: string) =>
    Object.fromEntries(
      body.proxies
        .find((p: any) => p.name === proxy)!
        .environments.map((e: any) => [e.environment, e]),
    );

  it('reads nothing and says so while it is off', async () => {
    const { get, asked } = await start({ enabled: false });
    const { body } = await get('/v1/usage/candidates');
    expect(body.status).toBe('disabled');
    expect(body.proxies).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('gives each proxy of a Space with the period, the environments and the day of the reading', async () => {
    const { get } = await start();
    const { body } = await get('/v1/spaces/payments/usage');
    expect(body.status).toBe('ok');
    expect(body.environments).toEqual(
      ENVIRONMENTS.map(environment =>
        expect.objectContaining({
          environment,
          status: 'ok',
          days: 90,
          from: date(90),
          to: date(1),
          readAt: expect.any(String),
        }),
      ),
    );
    const order = verdicts(body, 'order-api');
    expect(order['env-prod']).toMatchObject({
      status: 'dead',
      severity: 'high',
      dataCoverageDays: 90,
      from: date(90),
      to: date(1),
      through: date(1),
      lastCallDate: null,
      windows: { '90': { requests: 0, errors: 0 } },
    });
    // Still called elsewhere: said beside it.
    expect(order['env-dev']).toMatchObject({
      status: 'active',
      // The seven proved days, and today's calls with them.
      windows: { '7': { requests: 32, errors: 8 } },
    });
    expect(verdicts(body, 'fresh-api')['env-prod']).toMatchObject({
      status: 'unknown',
      reason: 'too-recent:dead',
    });
  });

  it('lists no proxy that was called today, whatever the older days say', async () => {
    const { get } = await start({
      traffic: {
        ...TRAFFIC,
        'env-prod': {
          'pay-api': daily(91),
          'order-api': [{ date: date(0), requests: 1, errors: 0 }],
        },
      },
    });
    expect((await get('/v1/usage/candidates')).body.proxies).toEqual([]);
  });

  it('lists as candidates only the proxies a rule names, with every environment they are in', async () => {
    const { get } = await start();
    const { body } = await get('/v1/usage/candidates');
    expect(body.proxies.map((p: any) => p.name)).toEqual(['order-api']);
    expect(body.proxies[0].environments).toHaveLength(2);
    expect(
      (await get('/v1/usage/candidates?severity=high')).body.page.total,
    ).toBe(1);
  });

  it.each([
    ['refused', { disabled: true }, 'failed', 'analytics-unavailable'],
    ['not read whole', { total: () => ({}) }, 'partial', 'partial-read'],
  ] as Array<[string, SimulatedFaults, string, string]>)(
    'names no rule in an environment that was %s, and says why',
    async (_n, faults, status, reason) => {
      const { get } = await start({ faults: { 'env-prod': faults } });
      const { body } = await get('/v1/spaces/payments/usage');
      expect(body.environments[1]).toMatchObject({ status, days: 0 });
      expect(body.environments[1].because.length).toBeGreaterThan(0);
      expect(verdicts(body, 'order-api')['env-prod']).toMatchObject({
        status: 'unknown',
        reason,
      });
      expect((await get('/v1/usage/candidates')).body.proxies).toEqual([]);
    },
  );

  it('keeps an exception of spaces.json: the rule it silences is named, the proxy is not listed', async () => {
    const spaces = JSON.parse(JSON.stringify(SPACES));
    spaces.spaces[0].proxies[1].lifecycleException = 'batch';
    SPACES.spaces[0].proxies[1] = spaces.spaces[0].proxies[1];
    const { get } = await start({
      extra: {
        dormancy: { ...DORMANCY, exceptions: { batch: { skipRules: 'all' } } },
      },
    });
    const { body } = await get('/v1/spaces/payments/usage');
    expect(verdicts(body, 'order-api')['env-prod']).toMatchObject({
      status: 'exempt',
      silencedRule: 'dead',
    });
    delete (SPACES.spaces[0].proxies[1] as any).lifecycleException;
  });
});
