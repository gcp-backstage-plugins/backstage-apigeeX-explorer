/** The traffic and the candidates through the started plugin (LOT-023, #34). */
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  APIGEE_ANNOTATIONS,
  type ObservedSnapshot,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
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

import { UsageStore } from './store/usageStore';

jest.setTimeout(120_000);

const BASE = '/api/apigee-explorer';
const OPENAPI = path.resolve(__dirname, '../openapi.json');

function conforms(url: string, status: number, body: unknown) {
  const document = JSON.parse(fs.readFileSync(OPENAPI, 'utf8'));
  const route = url.split('?')[0];
  let template = route;
  if (/^\/v1\/usage\/proxies\/[^/]+$/.test(route)) {
    template = '/v1/usage/proxies/{name}';
  }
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
    notCheckedDeployments: [],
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
      /** Changes the stored inventory. */
      inventory?: (s: ObservedSnapshot) => ObservedSnapshot;
      /** The spaces file as written; default the one of this suite. */
      spaces?: string;
      /** The catalog entities. */
      entities?: any[];
      /** A catalog that answers nothing. */
      catalogDown?: boolean;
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
      snapshot: (options.inventory ?? (s => s))(snapshot()),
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
    fs.writeFileSync(
      // test: temporary directory, name written in the test
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      path.join(dir, 'spaces.json'),
      options.spaces ?? JSON.stringify(SPACES),
    );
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
        options.catalogDown
          ? createServiceFactory({
              service: catalogServiceRef,
              deps: {},
              factory: () =>
                ({
                  getEntities: async () => {
                    throw new Error('the catalog is down');
                  },
                  queryEntities: async () => {
                    throw new Error('the catalog is down');
                  },
                } as any),
            })
          : catalogServiceMock.factory({ entities: options.entities ?? [] }),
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

  it('gives the traffic of one proxy, and nothing for a name nobody deployed', async () => {
    const { get } = await start();
    const { body } = await get('/v1/usage/proxies/order-api');
    expect(body.proxies.map((p: any) => p.name)).toEqual(['order-api']);
    expect((await get('/v1/usage/proxies/no-such-api')).body.proxies).toEqual(
      [],
    );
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

  // A candidate is a proxy for which everything needed was read, recently, everywhere it is deployed.
  describe('a candidate needs everything', () => {
    const candidatesOf = async (get: (url: string) => Promise<any>) =>
      (await get('/v1/usage/candidates')).body;

    it('knows nothing of an environment that is deployed to and not read, and names it', async () => {
      const { get } = await start({
        inventory: s => ({
          ...s,
          notCheckedEnvironments: ['env-staging'],
          notCheckedDeployments: [
            { name: 'order-api', environment: 'env-staging' },
          ],
        }),
      });
      expect((await candidatesOf(get)).proxies).toEqual([]);
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-staging']).toMatchObject({
        status: 'unknown',
        reason: 'environment-not-read',
        windows: {},
      });
    });

    it('lists nothing from an inventory that may miss deployments', async () => {
      const { get } = await start({
        inventory: s => ({ ...s, coverage: 'partial', unlisted: ['ghost'] }),
      });
      const body = await candidatesOf(get);
      expect(body.inventory).toBe('partial');
      expect(body.proxies).toEqual([]);
      const { body: one } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(one, 'order-api')['env-prod'].reason).toBe(
        'inventory-partial',
      );
    });

    it('tells the age of the inventory, and knows nothing from an old one', async () => {
      const old = new Date(Date.now() - 40 * DAY).toISOString();
      const { get } = await start({
        inventory: s => ({ ...s, collectedAt: old }),
      });
      const body = await candidatesOf(get);
      expect(body.inventoryReadAt).toBe(old);
      expect(body.proxies).toEqual([]);
      const { body: one } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(one, 'order-api')['env-prod']).toMatchObject({
        status: 'unknown',
        reason: 'inventory-too-old',
      });
    });

    it('knows nothing while the exceptions cannot be read', async () => {
      const { get } = await start({ spaces: '{ not json' });
      expect((await candidatesOf(get)).proxies).toEqual([]);
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-prod']).toMatchObject({
        status: 'unknown',
        reason: 'exceptions-not-read',
      });
    });

    it('gives no figure for days that were not read', async () => {
      const { get } = await start({
        traffic: {
          'env-dev': TRAFFIC['env-dev'],
          'env-prod': {
            'pay-api': daily(20),
          },
        },
      });
      const { body } = await get('/v1/usage/proxies/order-api');
      const prod = verdicts(body, 'order-api')['env-prod'];
      expect(prod.dataCoverageDays).toBe(19);
      expect(Object.keys(prod.windows)).toEqual(['7']);
    });

    it('names no class of exception of a proxy that was not asked about', async () => {
      const spaces = JSON.parse(JSON.stringify(SPACES));
      spaces.spaces[0].proxies[0].lifecycleException = 'nobody-defined';
      const { get } = await start({ spaces: JSON.stringify(spaces) });
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(body.undefinedExceptionClasses).toEqual([]);
      expect(
        (await get('/v1/usage/proxies/pay-api')).body.undefinedExceptionClasses,
      ).toEqual([{ proxy: 'pay-api', class: 'nobody-defined' }]);
    });
  });

  describe('what an answer says of each environment', () => {
    const only = (env: string) => ({
      'env-dev': TRAFFIC['env-dev'],
      'env-prod': TRAFFIC['env-prod'],
      [env]: {},
    });

    it('says where a proxy is unused and where it is used, and calls it a candidate only when unused everywhere', async () => {
      const { get } = await start({
        traffic: {
          'env-dev': { 'pay-api': daily(91), 'order-api': daily(91) },
          'env-prod': { 'order-api': daily(91) },
        },
      });
      const { body } = await get('/v1/usage/candidates');
      const pay = body.proxies.find((p: any) => p.name === 'pay-api');
      expect(pay).toMatchObject({
        candidate: false,
        unusedIn: ['env-prod'],
        usedIn: ['env-dev'],
      });
      expect(only('env-dev')).toBeDefined();
    });

    it('says why nothing is listed: an inventory stored by an earlier version', async () => {
      const { get } = await start({
        inventory: ({ notCheckedDeployments, ...s }) => s,
      });
      const { body } = await get('/v1/usage/candidates');
      expect(body.proxies).toEqual([]);
      expect(body.silencedBy.map((s: any) => s.reason).join(' ')).toMatch(
        /earlier version/,
      );
    });

    it('names the environment that the inventory did not read', async () => {
      const { get } = await start({
        inventory: s => ({
          ...s,
          notCheckedEnvironments: ['env-staging'],
          notCheckedDeployments: [],
        }),
      });
      const { body } = await get('/v1/usage/candidates');
      expect(body.silencedBy).toContainEqual({
        environment: 'env-staging',
        reason: expect.stringMatching(/not read by the inventory/),
      });
    });

    it('names the environment whose traffic was refused, with the reason', async () => {
      const { get } = await start({
        faults: { 'env-dev': { disabled: true } },
      });
      const { body } = await get('/v1/usage/candidates');
      expect(body.silencedBy).toContainEqual({
        environment: 'env-dev',
        reason: expect.stringMatching(/traffic not read/),
      });
    });

    it('computes the candidates once for those who ask together, until something changes', async () => {
      const windows = jest.spyOn(UsageStore.prototype, 'lastSeen');
      const { get, knex } = await start();
      windows.mockClear();
      const all = await Promise.all(
        Array.from({ length: 6 }, () => get('/v1/usage/candidates?limit=1')),
      );
      expect(new Set(all.map(r => JSON.stringify(r.body))).size).toBe(1);
      const computed = () =>
        windows.mock.calls.filter(c => c[1] === undefined).length;
      expect(computed()).toBe(1);
      await get('/v1/usage/candidates?severity=high');
      expect(computed()).toBe(1);
      await knex('apigee_usage_environments')
        .where({ environment: 'env-dev' })
        .update({ status: 'failed', tried_at: new Date() });
      const after = await get('/v1/usage/candidates');
      expect(computed()).toBe(2);
      expect(after.body.proxies).toEqual([]);
      windows.mockRestore();
    });

    it('lets an exception that cannot be read concern only the proxies its entity names', async () => {
      const { get } = await start({
        extra: { annotations: { lifecycleExceptions: true } },
        entities: [
          {
            apiVersion: 'backstage.io/v1alpha1',
            kind: 'Component',
            metadata: {
              name: 'orders',
              annotations: {
                [APIGEE_ANNOTATIONS.proxyName]: 'order-api',
                [APIGEE_ANNOTATIONS.lifecycleException]: 'x'.repeat(64),
              },
            },
            spec: {},
          },
        ],
      });
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-prod']).toMatchObject({
        status: 'unknown',
        reason: 'exceptions-not-read',
      });
      expect(body.silencedBy.map((s: any) => s.reason).join(' ')).toContain(
        'component:default/orders',
      );
      const other = await get('/v1/usage/proxies/pay-api');
      expect(verdicts(other.body, 'pay-api')['env-prod'].reason).not.toBe(
        'exceptions-not-read',
      );
    });

    const component = (name: string, proxies: string, more: object) => ({
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Component',
      metadata: {
        name,
        annotations: { [APIGEE_ANNOTATIONS.proxyName]: proxies, ...more },
      },
      spec: { system: 'payments' },
    });
    const system = {
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'System',
      metadata: {
        name: 'payments',
        annotations: { [APIGEE_ANNOTATIONS.space]: 'payments' },
      },
      spec: { owner: 'x' },
    };
    const exception = (value: string) => ({
      [APIGEE_ANNOTATIONS.lifecycleException]: value,
    });

    it.each([
      [
        'two entities that ask for different classes',
        [
          component('one', 'order-api', exception('batch')),
          component('two', 'order-api', exception('quarterly')),
        ],
        ['component:default/one', 'component:default/two'],
      ],
      [
        'an entity outside the Space of the proxy',
        [
          {
            ...component('far', 'order-api', exception('batch')),
            spec: { system: 'elsewhere' },
          },
        ],
        ['component:default/far'],
      ],
      [
        'an entity of an organisation that is not known',
        [
          component('lost', 'order-api', {
            ...exception('batch'),
            [APIGEE_ANNOTATIONS.organization]: 'another-org',
          }),
        ],
        ['component:default/lost'],
      ],
      [
        'a System, that takes no exception',
        [
          {
            ...system,
            metadata: {
              name: 'payments',
              annotations: {
                ...system.metadata.annotations,
                [APIGEE_ANNOTATIONS.proxyName]: 'order-api',
                ...exception('batch'),
              },
            },
          },
        ],
        ['system:default/payments'],
      ],
      [
        'a class that nobody defined',
        [component('typo', 'order-api', exception('batsh'))],
        ['batsh'],
      ],
    ])(
      'never lists a proxy named by an exception it cannot apply: %s',
      async (_n, entities, told) => {
        const { get } = await start({
          extra: {
            annotations: { lifecycleExceptions: true },
            dormancy: {
              ...DORMANCY,
              exceptions: {
                batch: { skipRules: 'all' },
                quarterly: { skipRules: ['dormant'] },
              },
            },
          },
          entities: [
            ...(entities.some(e => e.kind === 'System') ? [] : [system]),
            ...entities,
          ],
        });
        const { body } = await get('/v1/usage/proxies/order-api');
        expect(verdicts(body, 'order-api')['env-prod'].status).toBe('unknown');
        expect(body.proxies[0].candidate).toBe(false);
        const reasons = body.silencedBy.map((x: any) => x.reason).join(' ');
        for (const name of told) expect(reasons).toContain(name);
        const { body: all } = await get('/v1/usage/candidates');
        expect(all.proxies.map((p: any) => p.name)).not.toContain('order-api');
      },
    );

    const annotated = (entities: any[]) =>
      start({
        extra: {
          annotations: { lifecycleExceptions: true },
          dormancy: {
            ...DORMANCY,
            exceptions: { batch: { skipRules: 'all' } },
          },
        },
        entities: [system, ...entities],
      });
    /** Names that are no proxy of this suite. */
    const fillers = (count: number) =>
      Array.from({ length: count }, (_, i) => `filler-${i}`).join(',');

    it('protects the proxies an exception names past the first 100, and names the entity', async () => {
      const { get } = await annotated([
        component('many', `${fillers(129)},order-api`, exception('batch')),
      ]);
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(body.proxies[0].candidate).toBe(false);
      expect(verdicts(body, 'order-api')['env-prod'].status).toBe('unknown');
      expect(body.silencedBy.map((s: any) => s.reason).join(' ')).toContain(
        'component:default/many',
      );
      // Only the names that were dropped: the others are judged as before.
      const other = await get('/v1/usage/proxies/pay-api');
      expect(verdicts(other.body, 'pay-api')['env-prod'].reason).not.toBe(
        'exceptions-not-read',
      );
    });

    it.each([
      ['a name that cannot be used', 'filler-a,order-api pay-api'],
      ['a list too long to be read', `order-api,${'x,'.repeat(6000)}y`],
    ])(
      'concludes nothing when an exception comes with %s: which proxies were meant is not known',
      async (_n, names) => {
        const { get } = await annotated([
          component('garbled', names, exception('batch')),
        ]);
        const { body } = await get('/v1/usage/candidates');
        expect(body.proxies).toEqual([]);
        expect(body.silencedBy.map((s: any) => s.reason).join(' ')).toContain(
          'component:default/garbled',
        );
        const one = await get('/v1/usage/proxies/order-api');
        expect(verdicts(one.body, 'order-api')['env-prod']).toMatchObject({
          status: 'unknown',
          reason: 'exceptions-not-read',
        });
      },
    );

    it('changes nothing for an entity with no exception, however its names read', async () => {
      const { get } = await annotated([
        component('many', `${fillers(129)},a b`, {}),
      ]);
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-prod'].status).toBe('dead');
    });

    it('does not depend on the catalog while exceptions by annotation are off', async () => {
      const { get } = await start({ catalogDown: true });
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-prod'].status).toBe('dead');
    });

    it('depends on it once they are on', async () => {
      const { get } = await start({
        catalogDown: true,
        extra: { annotations: { lifecycleExceptions: true } },
      });
      const { body } = await get('/v1/usage/proxies/order-api');
      expect(verdicts(body, 'order-api')['env-prod'].reason).toBe(
        'exceptions-not-read',
      );
    });
  });
});
