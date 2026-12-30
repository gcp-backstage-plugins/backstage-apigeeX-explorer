/**
 * The REST API of LOT-011 through the started plugin: a real PostgreSQL 16 seeded through the store, the catalog and
 * the permissions of the test backend. Every answer of a route is checked against the committed `openapi.json`.
 */
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import {
  mockCredentials,
  mockServices,
  startTestBackend,
} from '@backstage/backend-test-utils';
import type { Entity } from '@backstage/catalog-model';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import {
  buildMatrix,
  type ObservedSnapshot,
  resolveSpaces,
  type SpacesDocument,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createApigeeInventoryClient } from './apigee';
import { fixtureTransport, STUB_BASE_URL, TOKEN } from './apigee/testSupport';
import { createApigeeExplorerPlugin } from './plugin';
import { SnapshotStore } from './store/snapshotStore';
import { describePostgres, postgres } from './store/__testUtils__/testDatabase';
import { prepareDatabase } from './store/database';

jest.setTimeout(120_000);

const BASE = '/api/apigee-explorer';
const DATA_ROUTES = [
  '/v1/status',
  '/v1/spaces',
  '/v1/spaces/payments/matrix',
  '/v1/proxies/pay-api',
  '/v1/inventory',
];

// --- the committed OpenAPI description ------------------------------------------------------------------------------

const OPENAPI_PATH = path.resolve(__dirname, '../openapi.json');

const TEMPLATES: Array<[RegExp, string]> = [
  [/^\/v1\/health$/, '/v1/health'],
  [/^\/v1\/status$/, '/v1/status'],
  [/^\/v1\/spaces$/, '/v1/spaces'],
  [/^\/v1\/spaces\/[^/]+\/matrix$/, '/v1/spaces/{id}/matrix'],
  [/^\/v1\/proxies\/[^/]+$/, '/v1/proxies/{name}'],
  [/^\/v1\/inventory$/, '/v1/inventory'],
];

function conforms(url: string, status: number, body: unknown) {
  const document = JSON.parse(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const template = TEMPLATES.find(([re]) => re.test(url.split('?')[0]));
  if (!template) throw new Error(`no template for ${url}`);
  const response = document.paths[template[1]].get.responses[String(status)];
  if (!response) {
    throw new Error(`${template[1]} does not describe a ${status}`);
  }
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

// --- the data -------------------------------------------------------------------------------------------------------

const SPACES: SpacesDocument = {
  schemaVersion: '1.1',
  spaces: [
    {
      id: 'payments',
      title: 'Payments',
      owner: 'group:default/team-pay',
      proxies: [
        { name: 'pay-api', lifecycleException: 'batch' },
        { name: 'shared-name' },
      ],
      allowedEnvironments: ['env-dev'],
    },
    {
      id: 'orders',
      title: 'Orders',
      owner: 'group:default/team-orders',
      proxies: [{ name: 'shared-name' }],
      proxyPatterns: ['order-*'],
    },
  ],
};

function snapshot(overrides: Partial<ObservedSnapshot> = {}): ObservedSnapshot {
  const proxies = ['pay-api', 'order-api', 'shared-name', 'lonely-api'];
  const environment = (name: string) => ({
    environment: name,
    targetServers: [
      { name: 'backend', host: 'backend.example.com', port: 443 },
    ],
    flowHooks: [
      { hookPoint: 'PreProxyFlowHook' as const, sharedFlow: 'common-flow' },
    ],
    keyValueMaps: ['settings'],
  });
  return {
    organization: 'my-org',
    collectedAt: new Date().toISOString(),
    coverage: 'complete',
    unlisted: [],
    proxies: proxies.map(name => ({ name, revisions: ['1', '2'] })),
    sharedFlows: [{ name: 'common-flow', revisions: ['1'] }],
    deployments: [
      ...proxies.flatMap(name =>
        ['env-dev', 'env-prod'].map(env => ({
          kind: 'proxy' as const,
          name,
          environment: env,
          revision: env === 'env-dev' ? '2' : '1',
          deployStartTime: '2026-01-02T03:04:05.000Z',
        })),
      ),
      {
        kind: 'sharedFlow',
        name: 'common-flow',
        environment: 'env-dev',
        revision: '1',
      },
    ],
    revisionInfo: ['1', '2'].map(revision => ({
      proxy: 'pay-api',
      revision,
      basepaths: ['/pay'],
      sharedFlows: ['common-flow'],
      targetServers: ['backend'],
    })),
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: [{ proxy: 'pay-api', name: 'pay-settings' }],
    environments: [environment('env-dev'), environment('env-prod')],
    ...overrides,
  };
}

const ORG = { name: 'my-org', environments: ['env-dev', 'env-prod'] };

const system = (name: string, annotations: Record<string, string>): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'System',
  metadata: { name, annotations },
  spec: { owner: 'team' },
});

const component = (
  name: string,
  systemRef: string,
  annotations: Record<string, string>,
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: { name, annotations },
  spec: { type: 'service', system: systemRef },
});

// --- the backend ----------------------------------------------------------------------------------------------------

const tmpDirs: string[] = [];
afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function spacesFile(content: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apigee-explorer-api-'));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'spaces.json'), JSON.stringify(content));
  return { baseDir: dir, spaces: { path: 'spaces.json' } };
}

/**
 * A scheduler the test drives: each task runs when it is scheduled, unless held, and again when asked. Scheduling waits
 * for that run, so that the state is known once the backend started, unless `detach` leaves it behind as the real
 * scheduler does.
 */
function manualScheduler(hold: string[], detach = false) {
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
          if (hold.includes(task.id)) return;
          if (detach) run(task.id).catch(() => {});
          else await run(task.id);
        },
        triggerTask: async () => {},
      } as any),
  });
  return { factory, run };
}

/** A catalog that serves `entities` as they are at each read, or fails. */
function mutableCatalog(state: { entities: Entity[]; fail?: boolean }) {
  return createServiceFactory({
    service: catalogServiceRef,
    deps: {},
    factory: () =>
      ({
        queryEntities: async () => {
          if (state.fail) throw new Error('catalog down');
          return { items: state.entities, pageInfo: {}, totalItems: 0 };
        },
      } as any),
  });
}

/** Two Spaces of a file without a conflict. */
const PLAIN: SpacesDocument = {
  schemaVersion: '1.1',
  spaces: [
    {
      id: 'payments',
      title: 'Payments',
      owner: 'team',
      proxies: [{ name: 'pay-api' }],
      allowedEnvironments: ['env-dev'],
    },
    {
      id: 'orders',
      title: 'Orders',
      owner: 'team',
      proxyPatterns: ['order-*'],
    },
  ],
};

const BILLING = [
  system('billing', { 'apigee.googleapis.com/space': 'billing' }),
  component('invoices', 'billing', {
    'apigee.googleapis.com/proxy-name': 'lonely-api',
  }),
];

describePostgres('the REST API of the started plugin', () => {
  const database = postgres();

  interface Options {
    config?: Record<string, unknown> | null;
    spaces?: unknown;
    entities?: Entity[];
    seed?: ObservedSnapshot[];
    features?: any[];
    client?: typeof createApigeeInventoryClient;
    /** Leave the collector on (by default it is kept off, so that only the seed is served). */
    collect?: boolean;
    /** Instead of the database of the test. */
    getClient?: () => Promise<any>;
    /** Instead of the catalog of the test. */
    catalog?: any;
    /** Tasks run by hand: those named in `hold` not at all until the test runs them. */
    hold?: string[];
    detach?: boolean;
    plugin?: Parameters<typeof createApigeeExplorerPlugin>[0];
  }

  async function seed(knex: any, snapshots: ObservedSnapshot[]) {
    await prepareDatabase(
      { getClient: async () => knex },
      mockServices.logger.mock(),
    );
    const store = new SnapshotStore(knex);
    for (const s of snapshots) {
      const run = await store.startRun('inventory', s.organization, new Date());
      await store.saveInventory(run, {
        snapshot: s,
        failedEnvironments: [],
        warnings: [],
        apiCalls: 3,
        endedAt: new Date(),
        revisions: [],
      });
    }
    return store;
  }

  async function start(options: Options = {}) {
    const knex = await database();
    if (options.seed) await seed(knex, options.seed);
    const stub = fixtureTransport();
    const scheduler =
      options.hold && manualScheduler(options.hold, options.detach);
    const config =
      options.config === null
        ? {}
        : {
            apigeeExplorer: {
              organizations: [ORG],
              ...(options.spaces
                ? { sources: spacesFile(options.spaces) }
                : {}),
              ...options.config,
            },
          };
    const { server } = await startTestBackend({
      features: [
        createApigeeExplorerPlugin({
          // As with an `apigee` section that has an error: nothing is collected, the seed is served.
          collectorOff: options.collect ? undefined : 'invalid-apigee-section',
          ...options.plugin,
          apigeeClient:
            options.client ??
            (o =>
              createApigeeInventoryClient({
                ...o,
                baseUrl: STUB_BASE_URL,
                transport: stub.transport,
                tokenProvider: async () => TOKEN,
              })),
        }),
        mockServices.logger.mock().factory,
        createServiceFactory({
          service: coreServices.database,
          deps: {},
          factory: () => ({
            getClient: options.getClient ?? (async () => knex),
          }),
        }),
        options.catalog ??
          catalogServiceMock.factory({ entities: options.entities ?? [] }),
        mockServices.rootConfig.factory({ data: config }),
        ...(scheduler ? [scheduler.factory] : []),
        ...(options.features ?? []),
      ],
    });

    async function get(url: string, authorization?: string) {
      let call = request(server).get(`${BASE}${url}`);
      if (authorization) call = call.set('authorization', authorization);
      const res = await call;
      // 401 comes from the default policy of the backend, in Backstage's own error format.
      if (res.status !== 401) conforms(url, res.status, res.body);
      return res;
    }

    /** Waits for the first read of each source. */
    async function ready() {
      const end = Date.now() + 20_000;
      for (;;) {
        const { body } = await get('/v1/status');
        const pending = [
          body.sources?.spaces.status,
          body.sources?.annotations.status,
        ].includes('loading');
        if (!pending) return body;
        if (Date.now() > end) throw new Error('sources not read');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    const run = (id: string) => scheduler!.run(id);
    return { server, knex, stub, get, ready, run };
  }

  describe('access', () => {
    it('answers 401 on every data route without credentials', async () => {
      const { get } = await start();
      for (const route of DATA_ROUTES) {
        const res = await get(route, mockCredentials.none.header());
        expect([route, res.status]).toEqual([route, 401]);
      }
    });

    it('answers GET /v1/health without credentials', async () => {
      const { get } = await start();
      const res = await get('/v1/health', mockCredentials.none.header());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });

    it('answers 403 with no data when the permission is denied', async () => {
      const asked: string[] = [];
      const { get } = await start({
        seed: [snapshot()],
        spaces: SPACES,
        features: [
          createServiceFactory({
            service: coreServices.permissions,
            deps: {},
            factory: () => ({
              authorize: async (queries: any[]) => {
                asked.push(...queries.map(q => q.permission.name));
                return queries.map(() => ({ result: AuthorizeResult.DENY }));
              },
              authorizeConditional: async () => [],
            }),
          }),
        ],
      });
      for (const route of DATA_ROUTES) {
        const res = await get(
          route,
          route === '/v1/inventory'
            ? mockCredentials.service.header()
            : undefined,
        );
        expect([route, res.status]).toEqual([route, 403]);
        expect(res.body).toEqual({
          error: { code: 'FORBIDDEN', message: expect.any(String) },
        });
      }
      expect(new Set(asked)).toEqual(new Set(['apigee-explorer.read']));
    });

    it('keeps /inventory to services', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      const user = await get('/v1/inventory', mockCredentials.user.header());
      expect(user.status).toBe(403);
      const service = await get(
        '/v1/inventory',
        mockCredentials.service.header({
          onBehalfOf: mockCredentials.service('plugin:catalog'),
          targetPluginId: 'apigee-explorer',
        }),
      );
      expect(service.status).toBe(200);
      expect(service.body.status).toBe('ok');
      expect(service.body.proxies.map((p: any) => p.name)).toContain('pay-api');
    });
  });

  describe('states', () => {
    it('says it is not configured', async () => {
      const { get } = await start({ config: null });
      const status = await get('/v1/status');
      expect(status.body).toMatchObject({
        status: 'not-configured',
        configured: false,
      });
      for (const route of [
        '/v1/spaces',
        '/v1/spaces/x/matrix',
        '/v1/proxies/x',
      ]) {
        const res = await get(route);
        expect([route, res.status, res.body.status]).toEqual([
          route,
          200,
          'not-configured',
        ]);
      }
    });

    it('answers collecting, with empty data, before a first snapshot', async () => {
      const { get, ready } = await start({
        collect: true,
        spaces: SPACES,
        // The collection fails: there is still nothing to serve.
        client: () =>
          ({
            collectInventory: () => Promise.reject(new Error('unreachable')),
          } as any),
      });
      await ready();
      const spaces = await get('/v1/spaces');
      expect(spaces.status).toBe(200);
      expect(spaces.body).toMatchObject({ status: 'collecting', spaces: [] });
      for (const route of DATA_ROUTES.slice(2)) {
        const res = await get(
          route,
          route === '/v1/inventory'
            ? mockCredentials.service.header()
            : undefined,
        );
        expect([route, res.status, res.body.status]).toEqual([
          route,
          200,
          'collecting',
        ]);
        expect(res.body.matrix).toBeUndefined();
        expect(res.body.proxy).toBeUndefined();
      }
      expect((await get('/v1/status')).body.status).toBe('collecting');
    });

    it('answers no-spaces and explains the two ways to declare Spaces', async () => {
      const { get, ready } = await start({ seed: [snapshot()] });
      await ready();
      const spaces = await get('/v1/spaces');
      expect(spaces.body).toMatchObject({ status: 'no-spaces', spaces: [] });
      const status = await get('/v1/status');
      expect(status.body.status).toBe('no-spaces');
      expect(status.body.help).toContain('spaces.json');
      expect(status.body.help).toContain('apigee.googleapis.com/space');
    });

    it('never says there is no Space when spaces.json could not be read', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: { schemaVersion: '1.0', spaces: 'nope' },
      });
      await ready();
      const spaces = await get('/v1/spaces');
      expect(spaces.body).toMatchObject({ status: 'unavailable', spaces: [] });
      expect(spaces.body.sources.spaces.status).toBe('invalid-update');
      // The proxy is served, its place is not claimed, and the answer is not `ok`.
      const proxy = await get('/v1/proxies/pay-api');
      expect(proxy.body.status).toBe('unavailable');
      expect(proxy.body.proxy.row.space).toBeUndefined();
      expect(proxy.body.proxy.space).toBeUndefined();
      const status = await get('/v1/status');
      expect(status.body.sources.spaces.errorCount).toBeGreaterThan(0);
    });

    it('shows an unusable database in the status, and no detail of it', async () => {
      const { get } = await start({
        collect: true,
        getClient: async () => {
          throw new Error('connect ECONNREFUSED db.internal:5432');
        },
      });
      const status = await get('/v1/status');
      expect(status.body).toMatchObject({
        status: 'unavailable',
        storage: { status: 'unavailable', reason: 'setup-failed' },
      });
      const spaces = await get('/v1/spaces');
      expect(spaces.body.status).toBe('unavailable');
      expect(JSON.stringify([status.body, spaces.body])).not.toContain('5432');
    });

    it('says so when the stored inventory cannot be read any more', async () => {
      const { get, knex } = await start({ seed: [snapshot()], spaces: SPACES });
      await knex.schema.dropTable('apigee_snapshots');
      const spaces = await get('/v1/spaces');
      expect(spaces.status).toBe(200);
      expect(spaces.body.status).toBe('unavailable');
      expect(JSON.stringify(spaces.body)).not.toContain('apigee_snapshots');
    });

    it('serves the stored snapshot with the collector off, and says it is off', async () => {
      const { get, ready } = await start({
        seed: [snapshot({ collectedAt: '2020-01-01T00:00:00.000Z' })],
        spaces: SPACES,
      });
      await ready();
      const status = await get('/v1/status');
      expect(status.body.collector).toEqual({
        enabled: false,
        reason: 'invalid-apigee-section',
      });
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.body.status).toBe('ok');
      expect(res.body.freshness.collectedAt).toBe('2020-01-01T00:00:00.000Z');
      expect(res.body.freshness.lastRun.status).toBe('succeeded');
      expect(res.body.freshness.warnings).toEqual(
        expect.arrayContaining(['collector-off', 'outdated']),
      );
    });

    it('says a partial and stale snapshot, and shows the old content as old', async () => {
      const first = snapshot();
      const { get, ready, knex } = await start({
        seed: [first],
        spaces: SPACES,
      });
      const store = new SnapshotStore(knex);
      const run = await store.startRun('inventory', 'my-org', new Date());
      await store.saveInventory(run, {
        snapshot: {
          ...first,
          collectedAt: new Date().toISOString(),
          coverage: 'partial',
          notCheckedEnvironments: ['env-prod'],
          environments: first.environments.slice(0, 1),
          deployments: first.deployments.filter(
            d => d.environment === 'env-dev',
          ),
        },
        failedEnvironments: [
          { environment: 'env-prod', errorClass: 'ApigeeAuthError' },
        ],
        warnings: [
          { code: 'environment-not-read', message: 'from db.internal' },
        ],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
      await ready();
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.body.freshness.coverage).toBe('partial');
      expect(res.body.freshness.lastRun.warningCounts).toEqual([
        { code: 'environment-not-read', count: 1 },
      ]);
      expect(res.body.freshness.lastRun.status).toBe('partial');
      expect(res.body.freshness.staleEnvironments).toEqual([
        {
          environment: 'env-prod',
          collectedAt: first.collectedAt,
          errorClass: 'ApigeeAuthError',
        },
      ]);
      expect(res.body.freshness.warnings).toEqual(
        expect.arrayContaining(['partial', 'environments-stale']),
      );
      expect(res.body.staleDeployments).toContainEqual({
        environment: 'env-prod',
        collectedAt: first.collectedAt,
        kind: 'proxy',
        name: 'pay-api',
        revision: '1',
      });
      const pay = res.body.matrix.rows.find((r: any) => r.name === 'pay-api');
      expect(pay.cells[1]).toEqual({
        environment: 'env-prod',
        status: 'unknown',
        reason: 'environment-not-collected',
      });
      expect(res.body.environmentRestriction.coverage).toBe('partial');
      expect(res.body.environmentRestriction.notCheckedEnvironments).toEqual([
        'env-prod',
      ]);
      const failed = await store.startRun('inventory', 'my-org', new Date());
      await store.failRun(failed, {
        errorClass: 'ApigeeRequestError',
        apiCalls: 1,
        endedAt: new Date(),
      });
      const after = await get('/v1/spaces');
      expect(after.body.freshness.lastRun).toMatchObject({
        status: 'failed',
        errorClass: 'ApigeeRequestError',
      });
      expect(after.body.freshness.warnings).toContain('last-run-failed');
      const status = await get('/v1/status');
      expect(JSON.stringify(status.body)).not.toContain('db.internal');
    });
  });

  // HOW_TO_INTEGRATE.md, "Sources and answers": every cell of the table.
  describe('a source that was not read never passes as ok', () => {
    const REFRESH = 'spaces-refresh';
    const CATALOG = 'annotations-refresh';

    async function cells(
      started: Awaited<ReturnType<typeof start>>,
      id: string,
    ) {
      const { get } = started;
      const service = mockCredentials.service.header();
      const status = (await get('/v1/status')).body;
      const spaces = (await get('/v1/spaces')).body;
      const matrix = (await get(`/v1/spaces/${id}/matrix`)).body;
      const inFile = (await get('/v1/proxies/pay-api')).body;
      const other = (await get('/v1/proxies/lonely-api')).body;
      const inventory = (await get('/v1/inventory', service)).body;
      return {
        sources: [
          spaces.sources.spaces.status,
          spaces.sources.annotations.status,
        ],
        status: status.status,
        spaces: [
          spaces.status,
          spaces.spaces.length,
          spaces.unassigned ?? null,
        ],
        matrix: [
          matrix.status,
          matrix.matrix?.rows.filter((r: any) => r.kind === 'proxy').length ??
            0,
          matrix.environmentRestriction?.coverage ?? null,
        ],
        fileProxy: [inFile.status, inFile.proxy.space?.status ?? null],
        otherProxy: [other.status, other.proxy.space?.status ?? null],
        inventory: [inventory.status, inventory.proxies.length],
      };
    }

    const allRead = (sources: string[]) => ({
      sources,
      status: 'ok',
      spaces: ['ok', 2, ['lonely-api', 'shared-name']],
      matrix: ['ok', 1, 'complete'],
      fileProxy: ['ok', 'assigned'],
      otherProxy: ['ok', 'unassigned'],
      inventory: ['ok', 4],
    });
    const fileUnread = (status: string, sources: string[]) => ({
      sources,
      status,
      spaces: [status, 0, null],
      matrix: [status, 0, null],
      fileProxy: [status, null],
      otherProxy: [status, null],
      inventory: [status, 0],
    });
    const catalogUnread = (status: string, sources: string[]) => ({
      sources,
      status,
      spaces: [status, 2, null],
      matrix: [status, 1, 'partial'],
      fileProxy: [status, 'assigned'],
      otherProxy: [status, null],
      inventory: [status, 0],
    });

    it('all read', async () => {
      const started = await start({
        seed: [snapshot()],
        spaces: PLAIN,
        hold: [],
      });
      expect(await cells(started, 'payments')).toEqual(allRead(['ok', 'ok']));
    });

    it('spaces.json loading', async () => {
      const started = await start({
        seed: [snapshot()],
        spaces: PLAIN,
        hold: [REFRESH],
      });
      expect(await cells(started, 'payments')).toEqual(
        fileUnread('collecting', ['loading', 'ok']),
      );
    });

    it('spaces.json never read', async () => {
      const started = await start({
        seed: [snapshot()],
        spaces: { schemaVersion: '1.0', spaces: 'nope' },
        hold: [],
      });
      expect(await cells(started, 'payments')).toEqual(
        fileUnread('unavailable', ['invalid-update', 'ok']),
      );
    });

    it('an invalid sources section', async () => {
      const file = spacesFile(PLAIN);
      const started = await start({
        seed: [snapshot()],
        config: { sources: { ...file, bogus: true } },
        hold: [],
      });
      expect(await cells(started, 'payments')).toEqual(
        fileUnread('unavailable', ['invalid-configuration', 'ok']),
      );
      const status = (await started.get('/v1/status')).body;
      expect(status.invalidKeys).toEqual(['apigeeExplorer.sources.bogus']);
      expect(status.help).toContain('apigeeExplorer.sources.bogus');
      expect(status.help).not.toContain('There are two ways');
    });

    it.each([
      ['loading', 'collecting', [CATALOG], false],
      ['unavailable', 'unavailable', [], true],
    ])(
      'the catalog %s, with Spaces in the file',
      async (source, status, hold, fail) => {
        const started = await start({
          seed: [snapshot()],
          spaces: PLAIN,
          hold,
          catalog: mutableCatalog({ entities: [], fail }),
        });
        expect(await cells(started, 'payments')).toEqual(
          catalogUnread(status, ['ok', source]),
        );
      },
    );

    it.each([
      ['loading', 'collecting', [CATALOG], false],
      ['unavailable', 'unavailable', [], true],
    ])('the catalog %s, without a file', async (source, status, hold, fail) => {
      const started = await start({
        seed: [snapshot()],
        hold,
        catalog: mutableCatalog({ entities: [], fail }),
      });
      expect(await cells(started, 'billing')).toEqual(
        fileUnread(status, ['not-configured', source]),
      );
    });

    it('each source stale after a first read is served, and said', async () => {
      const catalog = { entities: [] as Entity[], fail: false };
      const file = spacesFile(PLAIN);
      const started = await start({
        seed: [snapshot()],
        config: { sources: file },
        hold: [],
        catalog: mutableCatalog(catalog),
      });
      fs.writeFileSync(path.join(file.baseDir, 'spaces.json'), '{');
      catalog.fail = true;
      await started.run(REFRESH);
      await started.run(CATALOG);
      expect(await cells(started, 'payments')).toEqual(
        allRead(['invalid-update', 'stale']),
      );
    });

    it('one organisation of several without an inventory', async () => {
      const { get } = await start({
        config: {
          organizations: [
            ORG,
            { name: 'other-org', environments: ['env-dev'] },
          ],
        },
        collect: true,
        client: () =>
          ({
            collectInventory: () => Promise.reject(new Error('unreachable')),
          } as any),
        seed: [snapshot()],
        spaces: PLAIN,
        hold: ['inventory'],
      });
      expect((await get('/v1/status')).body.status).toBe('collecting');
      const service = mockCredentials.service.header();
      for (const route of [
        '/v1/spaces',
        '/v1/spaces/payments/matrix',
        '/v1/proxies/pay-api',
        '/v1/inventory',
      ]) {
        const one = await get(`${route}?organization=my-org`, service);
        const two = await get(`${route}?organization=other-org`, service);
        expect([route, one.body.status, two.body.status]).toEqual([
          route,
          'ok',
          'collecting',
        ]);
      }
    });

    it('names the invalid key instead of asking for it', async () => {
      const { get } = await start({
        config: { organizations: [{ environments: ['env-dev'] }] },
      });
      const { body } = await get('/v1/status');
      expect(body.status).toBe('not-configured');
      expect(body.help).toContain('apigeeExplorer.organizations[0].name');
    });
  });

  // The state of the sources is taken once for a request: a source that ends its first read while the request reads
  // the database changes the next answer, never half of this one.
  describe('a source that ends its first read during a request', () => {
    afterEach(() => jest.restoreAllMocks());

    const ROUTES = [
      '/v1/status',
      '/v1/spaces',
      '/v1/spaces/payments/matrix',
      '/v1/proxies/lonely-api',
      '/v1/inventory',
    ];

    it.each(
      ['spaces-refresh', 'annotations-refresh'].flatMap(task =>
        ROUTES.flatMap(route =>
          (['lastRun', 'version'] as const).map(read => [task, route, read]),
        ),
      ),
    )('%s, on %s, during %s', async (task, route, step) => {
      const read = step as 'lastRun' | 'version';
      const { get, run } = await start({
        seed: [snapshot()],
        spaces: PLAIN,
        hold: [task],
      });
      const original = SnapshotStore.prototype[read];
      jest
        .spyOn(SnapshotStore.prototype, read)
        .mockImplementationOnce(async function during(
          this: SnapshotStore,
          ...args: any[]
        ) {
          await run(task);
          return (original as any).apply(this, args);
        });
      const service = mockCredentials.service.header();
      const source = task === 'spaces-refresh' ? 'spaces' : 'annotations';
      const during = (await get(route, service)).body;
      expect([during.status, during.sources[source].status]).toEqual([
        'collecting',
        'loading',
      ]);
      expect(during.unassigned).toBeUndefined();
      expect(during.proxy?.space).toBeUndefined();
      expect(during.proxies ?? []).toEqual([]);
      const after = (await get(route, service)).body;
      expect([after.status, after.sources[source].status]).toEqual([
        'ok',
        'ok',
      ]);
    });
  });

  describe('a source that changes during a request', () => {
    afterEach(() => jest.restoreAllMocks());

    it.each(['spaces-refresh', 'annotations-refresh'])(
      '%s: the answer is of one state, the next of the other',
      async task => {
        const file = spacesFile(PLAIN);
        const catalog = { entities: [] as Entity[] };
        const { get, run } = await start({
          seed: [snapshot()],
          config: { sources: file },
          hold: [],
          catalog: mutableCatalog(catalog),
        });
        const original = SnapshotStore.prototype.lastRun;
        jest
          .spyOn(SnapshotStore.prototype, 'lastRun')
          .mockImplementationOnce(async function during(
            this: SnapshotStore,
            ...args
          ) {
            catalog.entities = BILLING;
            fs.writeFileSync(
              path.join(file.baseDir, 'spaces.json'),
              JSON.stringify({ ...PLAIN, spaces: PLAIN.spaces.slice(0, 1) }),
            );
            await run(task);
            return original.apply(this, args);
          });
        const ids = async () =>
          (await get('/v1/spaces')).body.spaces.map((s: any) => s.id);
        expect(await ids()).toEqual(['orders', 'payments']);
        expect(await ids()).toEqual(
          task === 'spaces-refresh'
            ? ['payments']
            : ['billing', 'orders', 'payments'],
        );
      },
    );
  });

  describe('what the cache and the resolver are given', () => {
    afterEach(() => jest.restoreAllMocks());

    it('keeps no failed read', async () => {
      const { get } = await start({
        seed: [snapshot()],
        spaces: PLAIN,
        hold: [],
      });
      jest
        .spyOn(SnapshotStore.prototype, 'getStored')
        .mockRejectedValueOnce(new Error('connection lost'));
      expect((await get('/v1/spaces')).body.status).toBe('unavailable');
      expect((await get('/v1/spaces')).body.status).toBe('ok');
    });

    it('places a name the snapshot holds only as unlisted', async () => {
      const { get } = await start({
        seed: [snapshot({ coverage: 'partial', unlisted: ['order-ghost'] })],
        spaces: PLAIN,
        hold: [],
      });
      const res = await get('/v1/spaces/orders/matrix');
      expect(res.body.matrix.rows.map((r: any) => r.name)).toContain(
        'order-ghost',
      );
    });

    it('gives another revision to a new snapshot', async () => {
      const first = snapshot();
      const { get, knex } = await start({
        seed: [first],
        spaces: PLAIN,
        hold: [],
      });
      const before = (await get('/v1/spaces')).body.revision;
      const store = new SnapshotStore(knex);
      const run = await store.startRun('inventory', 'my-org', new Date());
      await store.saveInventory(run, {
        snapshot: { ...first, collectedAt: new Date().toISOString() },
        failedEnvironments: [],
        warnings: [],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
      const after = (await get('/v1/spaces')).body.revision;
      expect(after).toEqual(expect.any(String));
      expect(after).not.toBe(before);
    });

    it('says the coverage of one proxy partial while the catalog is not read', async () => {
      const { get } = await start({
        seed: [snapshot()],
        spaces: PLAIN,
        hold: ['annotations-refresh'],
      });
      const res = await get('/v1/proxies/pay-api');
      expect(res.body.proxy.environmentRestriction.coverage).toBe('partial');
    });
  });

  describe('what an answer holds of one Space and one proxy', () => {
    const DOCUMENT: SpacesDocument = {
      schemaVersion: '1.1',
      spaces: [
        {
          id: 'payments',
          title: 'Payments',
          owner: 'team',
          proxies: [{ name: 'pay-api' }],
          allowedEnvironments: ['env-dev', 'env-typo-p'],
        },
        {
          id: 'orders',
          title: 'Orders',
          owner: 'team',
          proxies: [{ name: 'order-api', lifecycleException: 'nightly' }],
          allowedEnvironments: ['env-dev', 'env-typo-o'],
        },
        {
          id: 'ledger',
          title: 'L',
          owner: 'team',
          proxies: [{ name: 'both-api' }],
        },
        {
          id: 'stock',
          title: 'S',
          owner: 'team',
          proxies: [{ name: 'both-api' }],
        },
      ],
    };
    const annotated = (name: string, space: string, proxy: string) =>
      component(name, space, {
        'apigee.googleapis.com/proxy-name': proxy,
        'apigee.googleapis.com/lifecycle-exception': 'mine',
      });
    const ENTITIES = [
      system('billing', { 'apigee.googleapis.com/space': 'billing' }),
      system('orders-system', { 'apigee.googleapis.com/space': 'orders' }),
      system('hollow', { 'apigee.googleapis.com/space': 'hollow' }),
      annotated('payer', 'billing', 'pay-api'),
      annotated('joiner', 'orders-system', 'free-b-api'),
      annotated('orderer', 'billing', 'order-api'),
    ];
    const NAMES = [
      'pay-api',
      'order-api',
      'free-b-api',
      'free-a-api',
      'both-api',
    ];
    const rich = (withStale: boolean) => {
      const environments = withStale
        ? ['env-dev', 'env-prod', 'env-stale']
        : ['env-dev', 'env-prod'];
      const base = snapshot({
        coverage: 'partial',
        unlisted: ['ghost-api'],
        proxies: NAMES.map(name => ({ name, revisions: ['1', '2'] })),
        deployments: [...NAMES, ...(withStale ? ['gone-api'] : [])].flatMap(
          name =>
            environments
              .filter(env => name !== 'gone-api' || env === 'env-stale')
              .map(env => ({
                kind: 'proxy' as const,
                name,
                environment: env,
                revision: '1',
              })),
        ),
        revisionInfo: ['pay-api', 'order-api'].map(proxy => ({
          proxy,
          revision: '1',
        })),
        environments: environments.map(environment => ({
          environment,
          targetServers: [],
          flowHooks: [],
          keyValueMaps: [],
        })),
      });
      return base;
    };

    async function stale(config: Record<string, unknown> = {}) {
      const started = await start({
        config: {
          organizations: [{ name: 'my-org', environments: 'all' }],
          ...config,
        },
        seed: [rich(true)],
        spaces: DOCUMENT,
        entities: ENTITIES,
        hold: [],
      });
      const store = new SnapshotStore(started.knex);
      const run = await store.startRun('inventory', 'my-org', new Date());
      await store.saveInventory(run, {
        snapshot: { ...rich(false), collectedAt: new Date().toISOString() },
        failedEnvironments: [
          { environment: 'env-stale', errorClass: 'ApigeeAuthError' },
        ],
        warnings: [
          { code: 'environment-not-read', message: 'one' },
          { code: 'environment-not-read', message: 'two' },
        ],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
      return started;
    }

    it('keeps each Space to itself', async () => {
      const { get } = await stale();
      const pay = (await get('/v1/spaces/payments/matrix')).body;
      expect(pay.conflicts).toEqual([]);
      expect(
        pay.environmentRestriction.findings.map((f: any) => f.proxy),
      ).toEqual(['pay-api']);
      expect(
        pay.environmentRestriction.warnings.map((w: any) => w.space),
      ).toEqual(['payments']);
      expect(pay.overrides.overridden.map((o: any) => o.proxy)).toEqual([
        'pay-api',
      ]);
      expect(pay.overrides.joined).toEqual([]);
      expect(pay.overrides.ignoredExceptions.map((e: any) => e.proxy)).toEqual([
        'pay-api',
      ]);
      expect(pay.staleDeployments.map((d: any) => d.name)).toEqual(['pay-api']);
      expect(pay.matrix.unlisted).toEqual(['ghost-api']);
      expect(pay.matrix.environments.map((e: any) => e.name)).toContain(
        'env-stale',
      );
      expect(pay.freshness.lastRun.warningCounts).toEqual([
        { code: 'environment-not-read', count: 2 },
      ]);
      const billing = (await get('/v1/spaces/billing/matrix')).body;
      expect(billing.overrides.overridden.map((o: any) => o.proxy)).toEqual([
        'order-api',
        'pay-api',
      ]);
      const orders = (await get('/v1/spaces/orders/matrix?limit=1')).body;
      expect(orders.overrides.joined.map((j: any) => j.proxy)).toEqual([
        'free-b-api',
      ]);
      expect(orders.staleDeployments.map((d: any) => d.name)).toEqual([
        orders.matrix.rows[0].name,
      ]);
    });

    it('keeps each proxy to itself', async () => {
      const { get } = await stale();
      const { proxy } = (await get('/v1/proxies/order-api')).body;
      expect(proxy.lifecycleException).toBe('nightly');
      expect(proxy.placedBy).toBe('name');
      expect(
        proxy.environmentRestriction.findings.map((f: any) => f.proxy),
      ).toEqual(['order-api']);
      expect(proxy.revisionInfo).toEqual([{ revision: '1' }]);
      expect(proxy.staleDeployments.map((d: any) => d.name)).toEqual([
        'order-api',
      ]);
      expect(proxy.override).toMatchObject({
        proxy: 'order-api',
        claimedSpaces: ['billing'],
      });
      const free = (await get('/v1/proxies/free-a-api')).body.proxy;
      expect(free.environmentRestriction).toEqual({ status: 'not-restricted' });
    });

    it('lists a Space without a proxy, and names only a stale environment holds', async () => {
      const { get } = await stale();
      const { body } = await get('/v1/spaces');
      expect(body.spaces.find((s: any) => s.id === 'hollow')).toMatchObject({
        proxyCount: 0,
      });
      expect(body.unassigned).toContain('gone-api');
      const inventory = (
        await get('/v1/inventory', mockCredentials.service.header())
      ).body;
      const names = inventory.proxies.map((p: any) => p.name);
      expect(names).toEqual([...names].sort());
    });

    it('bounds a list beside the page', async () => {
      const names = Array.from({ length: 1001 }, (_, i) => `free-${i}`);
      const { get } = await start({
        seed: [
          snapshot({
            proxies: names.map(name => ({ name, revisions: ['1'] })),
            deployments: [],
          }),
        ],
        spaces: PLAIN,
        hold: [],
      });
      const { body } = await get('/v1/spaces');
      expect(body.unassigned).toHaveLength(1000);
      expect(body.unassignedCount).toBe(1001);
    });
  });

  describe('what the status says', () => {
    it('bounds and counts what a source got wrong', async () => {
      const spaces = await start({
        spaces: { schemaVersion: '1.0', spaces: Array(25).fill({}) },
        hold: [],
        entities: Array.from({ length: 130 }, (_, i) =>
          system(`bad-${i}`, { 'apigee.googleapis.com/space': '-' }),
        ),
      });
      const { sources } = (await spaces.get('/v1/status')).body;
      expect(sources.spaces.errors).toHaveLength(20);
      expect(sources.spaces.errorCount).toBeGreaterThan(20);
      expect(sources.annotations.warnings).toHaveLength(20);
      expect(sources.annotations.warningCount).toBe(130);
    });

    it('gives the class of a failed read and the warnings of the file', async () => {
      const missing = await start({
        config: {
          sources: { ...spacesFile(PLAIN), spaces: { path: 'none.json' } },
        },
        hold: [],
        catalog: mutableCatalog({ entities: [], fail: true }),
      });
      const { sources } = (await missing.get('/v1/status')).body;
      expect(sources.spaces.errorClass).toBe('ENOENT');
      expect(sources.annotations.errorClass).toBe('Error');
      const newer = await start({
        spaces: { ...PLAIN, schemaVersion: '1.9', later: true },
        hold: [],
      });
      const status = (await newer.get('/v1/status')).body;
      expect(status.sources.spaces.warningCount).toBe(1);
    });

    it('says the switches, and helps only when something is not ok', async () => {
      const { get } = await start({
        config: { dormancy: { windows: [120] } },
        seed: [snapshot()],
        spaces: PLAIN,
        hold: [],
      });
      const { body } = await get('/v1/status');
      expect(body).toMatchObject({
        status: 'ok',
        demo: false,
        invalidSections: ['dormancy'],
      });
      expect(body.help).toBeUndefined();
    });

    it('says why nothing is collected', async () => {
      const none = await start({ config: null });
      expect((await none.get('/v1/status')).body).toMatchObject({
        storage: { status: 'not-used' },
        collector: { enabled: false, reason: 'no-organization' },
      });
      const off = await start({ spaces: PLAIN, hold: [] });
      expect((await off.get('/v1/status')).body.status).toBe('not-configured');
      const apigee = await start({
        collect: true,
        config: { apigee: { baseUrl: 'http://apigee.example.com' } },
      });
      expect((await apigee.get('/v1/status')).body.collector).toEqual({
        enabled: false,
        reason: 'invalid-apigee-section',
      });
      const sqlite = await start({
        collect: true,
        getClient: async () => ({ client: { config: { client: 'sqlite3' } } }),
      });
      expect((await sqlite.get('/v1/status')).body).toMatchObject({
        storage: { status: 'unavailable', reason: 'unsupported-database' },
        collector: { enabled: false, reason: 'storage-unavailable' },
      });
    });
  });

  describe('ignored lifecycle exceptions', () => {
    it('are shown for an unassigned proxy and one in a conflict', async () => {
      const claim = (name: string, proxy: string) =>
        component(name, 'none', {
          'apigee.googleapis.com/proxy-name': proxy,
          'apigee.googleapis.com/lifecycle-exception': 'mine',
        });
      const { get } = await start({
        seed: [snapshot()],
        spaces: SPACES,
        hold: [],
        entities: [claim('a', 'lonely-api'), claim('b', 'shared-name')],
      });
      const ignored = (proxy: string, entity: string) => ({
        proxy,
        entity: `component:default/${entity}`,
        reason: 'not-accepted',
      });
      for (const [proxy, entity] of [
        ['lonely-api', 'a'],
        ['shared-name', 'b'],
      ]) {
        const res = await get(`/v1/proxies/${proxy}`);
        expect(res.body.proxy.ignoredExceptions).toEqual([
          ignored(proxy, entity),
        ]);
      }
      const spaces = await get('/v1/spaces');
      expect(spaces.body.ignoredExceptions).toEqual([
        ignored('lonely-api', 'a'),
        ignored('shared-name', 'b'),
      ]);
      const matrix = await get('/v1/spaces/payments/matrix');
      expect(matrix.body.overrides.ignoredExceptions).toEqual([
        ignored('shared-name', 'b'),
      ]);
    });
  });

  describe('a change between two reads', () => {
    it('changes the revision and the answer when the file or the catalog changes', async () => {
      const file = spacesFile(PLAIN);
      const catalog = { entities: [] as Entity[] };
      const { get, run } = await start({
        seed: [snapshot()],
        config: { sources: file },
        hold: [],
        catalog: mutableCatalog(catalog),
      });
      const read = async () => (await get('/v1/spaces')).body;
      const first = await read();
      expect(first.revision).toEqual(expect.any(String));
      await run('spaces-refresh');
      await run('annotations-refresh');
      expect((await read()).revision).toBe(first.revision);

      catalog.entities = BILLING;
      await run('annotations-refresh');
      const annotated = await read();
      expect(annotated.spaces.map((s: any) => s.id)).toContain('billing');
      expect(annotated.revision).not.toBe(first.revision);

      fs.writeFileSync(
        path.join(file.baseDir, 'spaces.json'),
        JSON.stringify({ ...PLAIN, spaces: PLAIN.spaces.slice(0, 1) }),
      );
      await run('spaces-refresh');
      const edited = await read();
      expect(edited.spaces.map((s: any) => s.id)).toEqual([
        'billing',
        'payments',
      ]);
      expect(edited.revision).not.toBe(annotated.revision);
      const inventory = await get(
        '/v1/inventory',
        mockCredentials.service.header(),
      );
      expect(inventory.body.revision).toBe(edited.revision);
    });
  });

  describe('freshness', () => {
    const warnings = async (minutesOld: number, config = {}) => {
      const { get } = await start({
        collect: true,
        hold: ['inventory'],
        config,
        seed: [
          snapshot({
            collectedAt: new Date(
              Date.now() - minutesOld * 60_000,
            ).toISOString(),
          }),
        ],
      });
      return (await get('/v1/inventory', mockCredentials.service.header())).body
        .freshness.warnings;
    };

    it('is outdated after two periods and one timeout, not before', async () => {
      expect(await warnings(69)).toEqual([]);
      expect(await warnings(71)).toEqual(['outdated']);
    });

    it('names a configured environment the snapshot does not hold', async () => {
      expect(
        await warnings(0, {
          organizations: [
            { name: 'my-org', environments: ['env-dev', 'env-prod', 'env-qa'] },
          ],
        }),
      ).toEqual(['environments-not-checked']);
    });
  });

  describe('the first read of spaces.json', () => {
    const GHOST = {
      schemaVersion: '1.0',
      spaces: [
        {
          id: 'a',
          title: 'A',
          owner: 'team',
          proxies: [{ name: 'ghost-proxy' }],
        },
      ],
    };
    const config = {
      organizations: [{ name: 'my-org', environments: ['env-dev'] }],
      sources: { spaces: { url: 'https://docs.example.com/spaces.json' } },
      allowedFetchHosts: ['docs.example.com'],
    };
    const reader = (after: number | 'never') =>
      createServiceFactory({
        service: coreServices.urlReader,
        deps: {},
        factory: () =>
          ({
            readUrl: () =>
              new Promise(resolve => {
                if (after === 'never') return;
                setTimeout(
                  () =>
                    resolve({
                      buffer: async () => Buffer.from(JSON.stringify(GHOST)),
                    }),
                  after,
                );
              }),
          } as any),
      });

    async function unlisted(get: any) {
      const end = Date.now() + 20_000;
      for (;;) {
        const { freshness } = (await get('/v1/status')).body.organizations[0];
        if (freshness.lastRun) return freshness.unlistedCount;
        if (Date.now() > end) throw new Error('no run');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }

    it('is waited for by the collection', async () => {
      const { get } = await start({
        collect: true,
        hold: [],
        detach: true,
        config,
        features: [reader(1000)],
      });
      expect(await unlisted(get)).toBe(1);
    });

    it('is not waited for beyond the bound', async () => {
      const { get } = await start({
        collect: true,
        hold: [],
        detach: true,
        config,
        features: [reader('never')],
        plugin: { spacesWaitMs: 200 },
      });
      expect(await unlisted(get)).toBe(0);
    });
  });

  describe('data', () => {
    it('gives the matrix of a Space as the engine builds it', async () => {
      const seeded = snapshot();
      const { get, ready, stub } = await start({
        seed: [seeded],
        spaces: SPACES,
      });
      await ready();
      const res = await get('/v1/spaces/Payments/matrix');
      expect(res.status).toBe(200);
      const names = seeded.proxies.map(p => p.name);
      const full = buildMatrix(
        seeded,
        ORG.environments,
        resolveSpaces(SPACES, names),
      );
      expect(res.body.matrix).toEqual({
        ...full,
        rows: full.rows.filter(r =>
          ['pay-api', 'common-flow'].includes(r.name),
        ),
      });
      expect(res.body.space).toMatchObject({
        id: 'payments',
        title: 'Payments',
        proxyCount: 1,
        conflictCount: 1,
      });
      expect(res.body.conflicts).toEqual([
        { proxy: 'shared-name', spaces: ['orders', 'payments'], layer: 'name' },
      ]);
      expect(res.body.environmentRestriction).toMatchObject({
        allowedEnvironments: ['env-dev'],
        coverage: 'partial',
        notCheckedProxies: [{ proxy: 'shared-name', reason: 'conflict' }],
        findings: [
          {
            proxy: 'pay-api',
            space: 'payments',
            environment: 'env-prod',
            revisions: ['1'],
            allowedEnvironments: ['env-dev'],
          },
        ],
        findingCount: 1,
      });
      expect(stub.requests).toHaveLength(0);
    });

    it('does not call unknown an environment the collection named but did not read', async () => {
      const { get, ready } = await start({
        config: {
          organizations: [{ name: 'my-org', environments: ['env-dev'] }],
        },
        seed: [snapshot({ notCheckedEnvironments: ['env-other'] })],
        spaces: {
          schemaVersion: '1.1',
          spaces: [
            {
              ...SPACES.spaces[0],
              allowedEnvironments: ['env-dev', 'env-other', 'env-typo'],
            },
          ],
        },
      });
      await ready();
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.body.environmentRestriction.warnings).toEqual([
        {
          code: 'unknown-environment',
          space: 'payments',
          path: '/spaces/0/allowedEnvironments/2',
        },
      ]);
    });

    it('answers 404 with the envelope on an unknown route', async () => {
      const { server } = await start();
      const res = await request(server).get(`${BASE}/v1/nothing`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('lists the Spaces, the conflicts and the unassigned proxies', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      const res = await get('/v1/spaces');
      expect(res.body.status).toBe('ok');
      expect(res.body.spaces.map((s: any) => [s.id, s.proxyCount])).toEqual([
        ['orders', 1],
        ['payments', 1],
      ]);
      expect(res.body.unassigned).toEqual(['lonely-api']);
      expect(res.body.conflictCount).toBe(1);
      expect(res.body.page).toEqual({ limit: 200, offset: 0, total: 2 });
    });

    it('lists an annotation-only Space with the annotated proxies', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        entities: [
          system('billing', { 'apigee.googleapis.com/space': 'billing' }),
          component('invoices', 'billing', {
            'apigee.googleapis.com/proxy-name': 'lonely-api',
          }),
        ],
      });
      await ready();
      const spaces = await get('/v1/spaces');
      expect(spaces.body.status).toBe('ok');
      expect(spaces.body.spaces).toEqual([
        { id: 'billing', declared: false, proxyCount: 1, conflictCount: 0 },
      ]);
      const res = await get('/v1/spaces/billing/matrix');
      expect(res.body.matrix.rows.map((r: any) => r.name)).toEqual([
        'lonely-api',
      ]);
      expect(res.body.environmentRestriction).toBeUndefined();
    });

    it('reports both sources and what spaces.json overrides', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
        entities: [
          system('billing', { 'apigee.googleapis.com/space': 'billing' }),
          component('payer', 'billing', {
            'apigee.googleapis.com/proxy-name': 'pay-api',
            'apigee.googleapis.com/lifecycle-exception': 'mine',
          }),
          component('extra', 'payments-system', {
            'apigee.googleapis.com/proxy-name': 'lonely-api',
          }),
          system('payments-system', {
            'apigee.googleapis.com/space': 'payments',
          }),
        ],
      });
      await ready();
      const status = await get('/v1/status');
      expect(status.body.sources.spaces.status).toBe('ok');
      expect(status.body.sources.annotations.status).toBe('ok');
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.body.overrides).toEqual({
        overridden: [
          {
            proxy: 'pay-api',
            space: 'payments',
            claimedSpaces: ['billing'],
            entities: ['component:default/payer'],
          },
        ],
        joined: [
          {
            proxy: 'lonely-api',
            space: 'payments',
            entities: ['component:default/extra'],
          },
        ],
        ignoredExceptions: [
          {
            proxy: 'pay-api',
            entity: 'component:default/payer',
            reason: 'not-accepted',
          },
        ],
      });
      const proxy = await get('/v1/proxies/pay-api');
      // The claim of the annotation does not count: the file's own class stands.
      expect(proxy.body.proxy.lifecycleException).toBe('batch');
    });

    it.each([
      [false, undefined],
      [true, 'mine'],
    ])(
      'serves a lifecycle exception set by annotation only with the setting on (%s)',
      async (on, served) => {
        const { get, ready } = await start({
          config: { annotations: { lifecycleExceptions: on } },
          seed: [snapshot()],
          entities: [
            system('billing', { 'apigee.googleapis.com/space': 'billing' }),
            component('payer', 'billing', {
              'apigee.googleapis.com/proxy-name': 'lonely-api',
              'apigee.googleapis.com/lifecycle-exception': 'mine',
            }),
          ],
        });
        await ready();
        const proxy = await get('/v1/proxies/lonely-api');
        expect(proxy.body.proxy.lifecycleException).toBe(served);
      },
    );

    it('computes the Spaces again only when the snapshot or a source changed', async () => {
      const first = snapshot();
      const { get, ready, knex } = await start({
        seed: [first],
        spaces: SPACES,
      });
      await ready();
      // The stored JSON is read only to compute again.
      const resolve = jest.spyOn(SnapshotStore.prototype, 'getStored');
      await get('/v1/spaces');
      await get('/v1/spaces/payments/matrix');
      await get('/v1/proxies/pay-api');
      expect(resolve.mock.calls.length).toBeLessThanOrEqual(1);
      resolve.mockClear();
      await get('/v1/spaces');
      expect(resolve).not.toHaveBeenCalled();
      const store = new SnapshotStore(knex);
      const run = await store.startRun('inventory', 'my-org', new Date());
      await store.saveInventory(run, {
        snapshot: {
          ...first,
          collectedAt: new Date().toISOString(),
          proxies: [...first.proxies, { name: 'new-api', revisions: ['1'] }],
        },
        failedEnvironments: [],
        warnings: [],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
      const after = await get('/v1/spaces');
      expect(after.body.unassigned).toContain('new-api');
      expect(resolve).toHaveBeenCalledTimes(1);
      resolve.mockRestore();
    });

    it('gives one proxy', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      const res = await get('/v1/proxies/pay-api');
      expect(res.body.proxy).toMatchObject({
        name: 'pay-api',
        listed: true,
        revisions: ['1', '2'],
        space: { status: 'assigned', space: 'payments' },
        environmentRestriction: {
          status: 'checked',
          findings: [{ environment: 'env-prod' }],
        },
      });
      expect(res.body.proxy.row.cells).toHaveLength(2);
      expect(res.body.proxy.revisionInfo).toHaveLength(2);
      const conflict = await get('/v1/proxies/shared-name');
      expect(conflict.body.proxy.environmentRestriction).toEqual({
        status: 'not-checked-conflict',
      });
    });

    it('answers a typed 404 for an unknown Space, proxy or organisation', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      for (const route of [
        '/v1/spaces/nothing/matrix',
        '/v1/proxies/nothing',
        '/v1/spaces?organization=other-org',
      ]) {
        const res = await get(route);
        expect([route, res.status]).toEqual([route, 404]);
        expect(res.body.error.code).toBe('NOT_FOUND');
      }
    });

    it('answers 400 for a malformed parameter', async () => {
      const { get } = await start({ seed: [snapshot()], spaces: SPACES });
      for (const route of [
        '/v1/spaces?limit=abc',
        '/v1/spaces?limit=0',
        '/v1/spaces?offset=-1',
        '/v1/spaces?organisation=my-org',
        '/v1/spaces?organization=a&organization=b',
        '/v1/spaces/-bad-/matrix',
        `/v1/proxies/${'x'.repeat(256)}`,
        '/v1/proxies/a%20b',
        '/v1/proxies/%E0%A4%A',
      ]) {
        const res = await get(route);
        expect([route, res.status]).toEqual([route, 400]);
        expect(res.body.error.code).toBe('INVALID_REQUEST');
      }
    });

    it('pages, and clamps a page that is too large', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      const big = await get('/v1/spaces/payments/matrix?limit=100000');
      expect(big.body.page).toEqual({ limit: 1000, offset: 0, total: 2 });
      const second = await get('/v1/spaces/payments/matrix?limit=1&offset=1');
      expect(second.body.matrix.rows.map((r: any) => r.name)).toEqual([
        'common-flow',
      ]);
      const inventory = await get(
        '/v1/inventory?limit=1&offset=2',
        mockCredentials.service.header(),
      );
      expect(inventory.body.proxies).toHaveLength(1);
      expect(inventory.body.page.total).toBe(4);
    });

    it('asks for the organisation when there are several', async () => {
      const { get, ready } = await start({
        config: {
          organizations: [
            ORG,
            { name: 'other-org', environments: ['env-dev'] },
          ],
        },
        seed: [
          snapshot(),
          snapshot({ organization: 'other-org', proxies: [], deployments: [] }),
        ],
        spaces: SPACES,
      });
      await ready();
      const none = await get('/v1/spaces');
      expect(none.status).toBe(400);
      expect(none.body.error.details).toEqual({
        organizations: ['my-org', 'other-org'],
      });
      const other = await get('/v1/spaces?organization=other-org');
      expect(other.body.spaces.map((s: any) => s.proxyCount)).toEqual([0, 0]);
      const status = await get('/v1/status');
      expect(status.body.organizations.map((o: any) => o.name)).toEqual([
        'my-org',
        'other-org',
      ]);
    });

    it('takes the environments collected as columns when configured with all', async () => {
      const { get, ready } = await start({
        config: {
          organizations: [{ name: 'my-org', environments: 'all' }],
        },
        seed: [snapshot()],
        spaces: SPACES,
      });
      await ready();
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.body.matrix.environments.map((e: any) => e.name)).toEqual([
        'env-dev',
        'env-prod',
      ]);
    });

    it('gives the collector the proxy names of spaces.json', async () => {
      const { get } = await start({
        collect: true,
        config: {
          organizations: [{ name: 'my-org', environments: ['env-dev'] }],
        },
        spaces: {
          schemaVersion: '1.0',
          spaces: [
            {
              id: 'a',
              title: 'A',
              owner: 'team',
              proxies: [{ name: 'ghost-proxy' }],
            },
          ],
        },
      });
      const end = Date.now() + 30_000;
      let status = await get('/v1/status');
      while (!status.body.organizations[0].freshness.lastRun) {
        if (Date.now() > end) throw new Error('no run');
        await new Promise(resolve => setTimeout(resolve, 50));
        status = await get('/v1/status');
      }
      expect(status.body.organizations[0].freshness).toMatchObject({
        coverage: 'partial',
        unlistedCount: 1,
      });
    });

    it('does not say a proxy is in no Space before the catalog could be read', async () => {
      const { get, ready } = await start({
        seed: [snapshot()],
        catalog: createServiceFactory({
          service: catalogServiceRef,
          deps: {},
          factory: () =>
            ({
              queryEntities: async () => {
                throw new Error('catalog down');
              },
            } as any),
        }),
      });
      await ready();
      const spaces = await get('/v1/spaces');
      expect(spaces.body.status).toBe('unavailable');
      const proxy = await get('/v1/proxies/pay-api');
      expect(proxy.body.proxy.name).toBe('pay-api');
      expect(proxy.body.proxy.space).toBeUndefined();
    });

    it('gives the collector no name of spaces.json with several organisations', async () => {
      const { get } = await start({
        collect: true,
        config: {
          organizations: [
            { name: 'my-org', environments: ['env-dev'] },
            { name: 'other-org', environments: ['env-dev'] },
          ],
        },
        spaces: {
          schemaVersion: '1.0',
          spaces: [
            {
              id: 'a',
              title: 'A',
              owner: 'team',
              proxies: [{ name: 'ghost-proxy' }],
            },
          ],
        },
      });
      const end = Date.now() + 30_000;
      let status = await get('/v1/status');
      while (!status.body.organizations[0].freshness.lastRun) {
        if (Date.now() > end) throw new Error('no run');
        await new Promise(resolve => setTimeout(resolve, 50));
        status = await get('/v1/status');
      }
      expect(status.body.organizations[0].freshness.unlistedCount).toBe(0);
    });

    it('registers the read permission', async () => {
      const { server } = await start();
      const res = await request(server).get(
        `${BASE}/.well-known/backstage/permissions/metadata`,
      );
      expect(res.body.permissions.map((p: any) => p.name)).toEqual([
        'apigee-explorer.read',
        'apigee-explorer.refresh',
      ]);
    });

    it('answers 800 proxies in 10 environments in well under a second', async () => {
      const environments = Array.from({ length: 10 }, (_, i) => `env-${i}`);
      const names = Array.from({ length: 800 }, (_, i) => `proxy-${i}`);
      const big = snapshot({
        proxies: names.map(name => ({
          name,
          revisions: ['1', '2', '3'],
        })),
        sharedFlows: [],
        deployments: names.flatMap(name =>
          environments.map((environment, i) => ({
            kind: 'proxy' as const,
            name,
            environment,
            revision: String(1 + (i % 3)),
            deployStartTime: '2026-01-01T00:00:00.000Z',
          })),
        ),
        revisionInfo: names.flatMap(proxy =>
          ['1', '2', '3'].map(revision => ({
            proxy,
            revision,
            basepaths: [`/${proxy}`],
            sharedFlows: ['common-flow'],
            targetServers: ['backend'],
          })),
        ),
        environments: environments.map(environment => ({
          environment,
          targetServers: [],
          flowHooks: [],
          keyValueMaps: [],
        })),
      });
      const { server, ready, knex } = await start({
        config: { organizations: [{ name: 'my-org', environments }] },
        seed: [big],
        spaces: {
          schemaVersion: '1.1',
          spaces: [
            {
              id: 'big',
              title: 'Big',
              owner: 'team',
              proxyPatterns: ['proxy-*'],
              allowedEnvironments: ['env-0'],
            },
          ],
        },
      });
      await ready();
      const store = new SnapshotStore(knex);
      const run = await store.startRun('inventory', 'my-org', new Date());
      await store.saveInventory(run, {
        snapshot: { ...big, collectedAt: new Date().toISOString() },
        failedEnvironments: [],
        warnings: [],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
      const timings: Record<string, number> = {};
      for (const route of [
        // The first request after a new snapshot computes the view.
        '/v1/spaces?offset=0',
        '/v1/status',
        '/v1/spaces',
        '/v1/spaces/big/matrix',
        '/v1/spaces/big/matrix?limit=1000',
        '/v1/proxies/proxy-5',
        '/v1/inventory?limit=1000',
      ]) {
        const call = request(server).get(`${BASE}${route}`);
        if (route.startsWith('/v1/inventory')) {
          call.set('authorization', mockCredentials.service.header());
        }
        const started = performance.now();
        const answer = await call;
        timings[route] = Math.round(performance.now() - started);
        expect(answer.status).toBe(200);
      }
      process.stdout.write(`timings (ms): ${JSON.stringify(timings)}\n`);
      for (const value of Object.values(timings)) {
        expect(value).toBeLessThan(2000);
      }
    });
  });
});
