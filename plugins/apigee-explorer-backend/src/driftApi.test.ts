/**
 * Drift in the backend (LOT-019) through the started plugin: PostgreSQL seeded through the store, a desired state in a
 * file, the tasks run by hand. Every answer is checked against `openapi.json`.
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
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import type { ObservedSnapshot } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createApigeeExplorerPlugin } from './plugin';
import { DriftService } from './service/drift';
import { DriftStore } from './store/driftStore';
import { prepareDatabase } from './store/database';
import { SnapshotStore } from './store/snapshotStore';
import { describePostgres, postgres } from './store/__testUtils__/testDatabase';

jest.setTimeout(120_000);

const BASE = '/api/apigee-explorer';
const DRIFT_ROUTES = [
  '/v1/drift/summary',
  '/v1/drift/unplaced',
  '/v1/spaces/payments/drift',
];
const OPENAPI = path.resolve(__dirname, '../openapi.json');

function conforms(url: string, status: number, body: unknown) {
  const document = JSON.parse(fs.readFileSync(OPENAPI, 'utf8'));
  const route = url.split('?')[0];
  let template = route;
  if (/^\/v1\/proxies\/[^/]+$/.test(route)) template = '/v1/proxies/{name}';
  if (/^\/v1\/spaces\/[^/]+\/(drift|matrix)$/.test(route)) {
    template = route.replace(/\/spaces\/[^/]+\//, '/spaces/{id}/');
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

const ENVIRONMENTS = ['env-dev', 'env-prod'];

function snapshot(): ObservedSnapshot {
  return {
    organization: 'my-org',
    collectedAt: new Date().toISOString(),
    coverage: 'complete',
    unlisted: [],
    proxies: ['pay-api', 'order-api'].map(name => ({
      name,
      revisions: ['1', '2'],
    })),
    sharedFlows: [],
    deployments: ['pay-api', 'order-api'].flatMap(name =>
      ENVIRONMENTS.map(environment => ({
        kind: 'proxy' as const,
        name,
        environment,
        revision: environment === 'env-dev' ? '2' : '1',
        serviceAccount: 'projects/-/serviceAccounts/<service-account-email>',
      })),
    ),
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

/** `pay-api` matches in dev and differs in prod; `order-api` is not declared; a target server is missing in prod. */
function desired(generatedAt = new Date().toISOString()) {
  const proxy = (revision: string) => ({
    name: 'pay-api',
    revision,
    serviceAccount: '<service-account-email>',
    sourceUrl: 'https://git.example.com/pay.tf',
  });
  return {
    schemaVersion: '1.1',
    organization: 'my-org',
    generatedAt,
    generator: 'ci',
    environments: [
      { name: 'env-dev', proxies: [proxy('2')] },
      {
        name: 'env-prod',
        proxies: [proxy('2')],
        targetServers: [{ name: 'backend', host: 'b.example.com' }],
      },
    ],
  };
}

const SPACES = {
  schemaVersion: '1.0',
  spaces: [
    {
      id: 'payments',
      title: 'P',
      owner: 'team',
      proxies: [{ name: 'pay-api' }],
    },
    {
      id: 'orders',
      title: 'O',
      owner: 'team',
      proxies: [{ name: 'order-api' }],
    },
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

describePostgres('drift in the started plugin', () => {
  const database = postgres();

  async function start(
    options: {
      desired?: unknown;
      drift?: object;
      spaces?: unknown;
      permissions?: any;
      /** The database of an earlier start: a restart. */
      knex?: Awaited<ReturnType<typeof database>>;
      entities?: any[];
      /** Further keys of `apigeeExplorer`, replacing the ones set here. */
      extra?: object;
    } = {},
  ) {
    const knex = options.knex ?? (await database());
    await prepareDatabase(
      { getClient: async () => knex },
      mockServices.logger.mock(),
    );
    const store = new SnapshotStore(knex);
    const save = async (s: ObservedSnapshot) => {
      const id = await store.startRun('inventory', s.organization, new Date());
      await store.saveInventory(id, {
        snapshot: s,
        failedEnvironments: [],
        warnings: [],
        apiCalls: 1,
        endedAt: new Date(),
        revisions: [],
      });
    };
    // A restart finds the inventory as it was left.
    if (!options.knex) await save(snapshot());

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-api-'));
    dirs.push(dir);
    const write = (name: string, content: unknown) =>
      fs.writeFileSync(
        // test: temporary directory, names written in the test
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        path.join(dir, name),
        typeof content === 'string' ? content : JSON.stringify(content),
      );
    write('spaces.json', options.spaces ?? SPACES);
    const configured = options.desired !== null;
    if (configured) write('desired.json', options.desired ?? desired());

    const scheduler = manualScheduler();
    const { server } = await startTestBackend({
      features: [
        createApigeeExplorerPlugin(),
        mockServices.logger.mock().factory,
        createServiceFactory({
          service: coreServices.database,
          deps: {},
          factory: () => ({ getClient: async () => knex }),
        }),
        catalogServiceMock.factory({ entities: options.entities ?? [] }),
        scheduler.factory,
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: {
              organizations: [{ name: 'my-org', environments: ENVIRONMENTS }],
              sources: {
                baseDir: dir,
                spaces: { path: 'spaces.json' },
                ...(configured
                  ? { desiredState: { path: 'desired.json' } }
                  : {}),
              },
              ...(options.drift ? { drift: options.drift } : {}),
              ...options.extra,
            },
          },
        }),
        ...(options.permissions ? [options.permissions] : []),
      ],
    });
    const get = async (url: string, authorization?: string) => {
      let call = request(server).get(`${BASE}${url}`);
      if (authorization) call = call.set('authorization', authorization);
      const res = await call;
      if (res.status !== 401) conforms(url, res.status, res.body);
      return res;
    };
    const evaluate = () => scheduler.run('drift');
    return { get, evaluate, knex, save, write, run: scheduler.run, scheduler };
  }

  const kinds = (body: any) =>
    body.findings.map(
      (f: any) => `${f.kind}:${f.resourceType}:${f.name}:${f.environment}`,
    );

  it('gives the findings of a Space, deviations first, with the resources of its environments', async () => {
    const { get } = await start();
    const { body } = await get('/v1/spaces/payments/drift');
    expect(body.status).toBe('ok');
    expect(kinds(body)).toEqual([
      'changed:proxy:pay-api:env-prod',
      'missing:targetServer:backend:env-prod',
      'in-sync:proxy:pay-api:env-dev',
    ]);
    expect(body.findings[0].attributes).toEqual([
      { attribute: 'revision', expected: '2', actual: '1' },
    ]);
    expect(body.findings[0].sourceUrl).toBe('https://git.example.com/pay.tf');
    expect(body.counts).toMatchObject({ changed: 1, deviations: 1 });
    expect(body.sharedCounts).toMatchObject({ missing: 1, deviations: 1 });
    expect(body.allClear).toBe(false);
    expect(body.desired).toMatchObject({ status: 'loaded', lastRead: 'ok' });
    expect(body.evaluation).toMatchObject({ outdated: false });
  });

  it('sums up the deviations per Space and per environment', async () => {
    const { get } = await start();
    const { body } = await get('/v1/drift/summary');
    expect(body.counts.byKind).toMatchObject({
      missing: 1,
      unmanaged: 2,
      changed: 1,
      deviations: 4,
    });
    expect(
      body.bySpace.map((s: any) => [s.space, s.counts.deviations]),
    ).toEqual([
      ['orders', 2],
      ['payments', 1],
    ]);
    expect(
      body.byEnvironment.map((e: any) => [e.environment, e.counts.deviations]),
    ).toEqual([
      ['env-dev', 1],
      ['env-prod', 3],
    ]);
    expect(body.deviations).toEqual([]);
    expect(body.allClear).toBe(false);
  });

  it('gives a proxy its own findings, only when drift is configured', async () => {
    const on = await start();
    const { body } = await on.get('/v1/proxies/pay-api');
    expect(kinds(body.drift)).toEqual([
      'changed:proxy:pay-api:env-prod',
      'in-sync:proxy:pay-api:env-dev',
    ]);
    expect(body.drift.allClear).toBe(false);
    const off = await start({ desired: null });
    expect((await off.get('/v1/proxies/pay-api')).body.drift).toBeUndefined();
  });

  it('gives the matrix the kind of each cell, only when drift is configured', async () => {
    const on = await start();
    const { body } = await on.get('/v1/spaces/payments/matrix');
    expect(body.drift.cells).toEqual(
      expect.arrayContaining([
        {
          kind: 'proxy',
          name: 'pay-api',
          environment: 'env-prod',
          finding: 'changed',
        },
        {
          kind: 'proxy',
          name: 'pay-api',
          environment: 'env-dev',
          finding: 'in-sync',
        },
      ]),
    );
    expect(body.drift.allClear).toBe(false);
    const off = await start({ desired: null });
    expect(
      (await off.get('/v1/spaces/payments/matrix')).body.drift,
    ).toBeUndefined();
    for (const route of DRIFT_ROUTES) {
      const res = await off.get(route);
      expect([route, res.body.status]).toEqual([route, 'not-configured']);
      expect(res.body.allClear).toBe(false);
    }
  });

  it('evaluates again when the desired state or the snapshot changes', async () => {
    const { get, evaluate, write, run, save } = await start();
    const first = (await get('/v1/drift/summary')).body.evaluation;
    await evaluate();
    expect((await get('/v1/drift/summary')).body.evaluation).toEqual(first);
    const later = desired(new Date(Date.now() + 1000).toISOString());
    later.environments[1].proxies[0].revision = '1';
    write('desired.json', later);
    await run('desired-state-refresh');
    await evaluate();
    const { body } = await get('/v1/drift/summary');
    expect(body.evaluation).toMatchObject({
      outdated: false,
      desiredGeneratedAt: later.generatedAt,
    });
    expect(body.counts.byKind.changed).toBe(0);
    const collectedAt = new Date(Date.now() + 2000).toISOString();
    await save({ ...snapshot(), collectedAt });
    expect((await get('/v1/drift/summary')).body.evaluation.observedAt).toBe(
      collectedAt,
    );
  });

  it.each([
    ['stale', () => desired('2020-01-01T00:00:00.000Z'), 'desired-state-stale'],
    ['invalid', () => '{', 'desired-state-invalid'],
  ])(
    'never says all is clear with a desired state %s',
    async (status, content, deviation) => {
      const { get } = await start({ desired: content() });
      const { body } = await get('/v1/drift/summary');
      expect(body.status).toBe('ok');
      expect(body.desired.status).toBe(status);
      expect(body.deviations).toContain(deviation);
      expect(body.counts.total).toBeGreaterThanOrEqual(1);
      expect(body.allClear).toBe(false);
      const space = (await get('/v1/spaces/payments/drift')).body;
      expect(space.findings.length).toBeGreaterThan(0);
      expect(space.findings.every((f: any) => f.kind === 'unknown')).toBe(true);
      expect(space.allClear).toBe(false);
    },
  );

  it('says a report grown old since it was evaluated', async () => {
    const generatedAt = new Date(Date.now() - 47.999 * 3_600_000).toISOString();
    const { get } = await start({ desired: desired(generatedAt) });
    await new Promise(resolve => setTimeout(resolve, 4_000));
    const { body } = await get('/v1/drift/summary');
    expect(body.desired.status).toBe('stale');
    expect(body.deviations).toContain('desired-state-stale');
    expect(body.allClear).toBe(false);
  });

  it('says all clear only for a whole, current and matching state', async () => {
    const both = ['pay-api', 'order-api'].map(name => ({
      name,
      revision: '2',
    }));
    const { get } = await start({
      desired: {
        ...desired(),
        environments: [
          { name: 'env-dev', proxies: both },
          {
            name: 'env-prod',
            proxies: both.map(p => ({ ...p, revision: '1' })),
          },
        ],
      },
    });
    const { body } = await get('/v1/drift/summary');
    expect(body).toMatchObject({ allClear: true, coverage: 'complete' });
  });

  it('says the state of the document, and nothing compared until it is read', async () => {
    const { get } = await start({ desired: null });
    const off = (await get('/v1/status')).body.organizations[0];
    expect(off.desiredState.status).toBe('not-configured');
    const on = await start();
    const { desiredState } = (await on.get('/v1/status')).body.organizations[0];
    expect(desiredState).toMatchObject({ status: 'loaded', lastRead: 'ok' });
    expect(desiredState.generatedAt).toEqual(expect.any(String));
    // A failed read after a good one: kept, said, and never "all clear".
    on.write('desired.json', '{');
    await on.run('desired-state-refresh');
    const { body } = await on.get('/v1/drift/summary');
    expect(body.desired).toMatchObject({
      status: 'loaded',
      lastRead: 'invalid-update',
    });
    expect(body.counts.total).toBe(4);
    expect(body.allClear).toBe(false);
  });

  it('remembers the last good export after a restart', async () => {
    const first = await start();
    await first.get('/v1/status');
    const again = await start({
      knex: first.knex,
      desired: { ...desired(), environments: [] },
    });
    const { desiredState } = (await again.get('/v1/status')).body
      .organizations[0];
    expect(desiredState).toMatchObject({
      status: 'invalid',
      lastRead: 'invalid-update',
    });
    expect((await again.get('/v1/drift/summary')).body.allClear).toBe(false);
  });

  /** Every proxy as deployed, and the target server: nothing differs. */
  const matching = (extra: object = {}) => {
    const proxies = (revision: string) =>
      ['pay-api', 'order-api'].map(name => ({ name, revision }));
    return {
      ...desired(),
      environments: [
        { name: 'env-dev', proxies: proxies('2') },
        { name: 'env-prod', proxies: proxies('1') },
      ],
      ...extra,
    };
  };

  it('counts a declared proxy that does not exist against its Space, in the three routes', async () => {
    const state = matching();
    state.environments[0].proxies.push({ name: 'pay-ghost', revision: '1' });
    const { get } = await start({
      desired: state,
      spaces: {
        schemaVersion: '1.1',
        spaces: [
          {
            id: 'payments',
            title: 'P',
            owner: 'team',
            proxyPatterns: ['pay-*'],
          },
          {
            id: 'orders',
            title: 'O',
            owner: 'team',
            proxies: [{ name: 'order-api' }],
          },
        ],
      },
    });
    const space = (await get('/v1/spaces/payments/drift')).body;
    expect(kinds(space)[0]).toBe('missing:proxy:pay-ghost:env-dev');
    expect(space.allClear).toBe(false);
    const matrix = (await get('/v1/spaces/payments/matrix')).body;
    expect(matrix.drift.allClear).toBe(false);
    const summary = (await get('/v1/drift/summary')).body;
    expect(
      summary.bySpace.map((b: any) => [b.space, b.counts.deviations]),
    ).toEqual([
      ['orders', 0],
      ['payments', 1],
    ]);
    expect(summary.allClear).toBe(false);
    const other = (await get('/v1/spaces/orders/drift')).body;
    expect(other.allClear).toBe(true);
    expect((await get('/v1/spaces/orders/matrix')).body.drift.allClear).toBe(
      true,
    );
  });

  it('has a page for a Space of which only missing proxies are left', async () => {
    const state = matching();
    state.environments[0].proxies.push({ name: 'new-api', revision: '1' });
    const { get } = await start({
      desired: state,
      spaces: {
        schemaVersion: '1.1',
        spaces: [
          ...SPACES.spaces,
          { id: 'new', title: 'New', owner: 'team', proxyPatterns: ['new-*'] },
        ],
      },
    });
    const { body } = await get('/v1/spaces/new/drift');
    expect(kinds(body)).toEqual(['missing:proxy:new-api:env-dev']);
    expect(body.space).toEqual({ id: 'new', title: 'New' });
  });

  it('is not all clear for what is shared, and lists what no Space holds', async () => {
    const state = matching();
    state.environments[1] = {
      ...state.environments[1],
      targetServers: [{ name: 'gone', host: 'b.example.com' }],
    } as any;
    state.environments[0].proxies.push({ name: 'orphan', revision: '1' });
    const { get } = await start({ desired: state });
    const space = (await get('/v1/spaces/payments/drift')).body;
    expect(space.counts.deviations).toBe(0);
    expect(space.sharedCounts.deviations).toBe(1);
    expect(space.allClear).toBe(false);
    const { body } = await get('/v1/drift/unplaced');
    expect(kinds(body)).toEqual(['missing:proxy:orphan:env-dev']);
    expect(body.counts.deviations).toBe(1);
    expect(body.allClear).toBe(false);
    expect((await get('/v1/drift/summary')).body.outsideSpaces.deviations).toBe(
      1,
    );
  });

  it('is not all clear while declared API products are not compared', async () => {
    const { get } = await start({
      desired: matching({ apiProducts: [{ name: 'shop' }] }),
    });
    for (const route of DRIFT_ROUTES) {
      const { body } = await get(route);
      expect([route, body.allClear, body.warnings]).toEqual([
        route,
        false,
        ['api-products-not-compared'],
      ]);
    }
  });

  it('compares them with the switch on', async () => {
    const { get } = await start({
      desired: matching({ apiProducts: [{ name: 'shop' }] }),
      drift: { compareApiProducts: true },
    });
    const { body } = await get('/v1/spaces/payments/drift');
    expect(body.warnings).toEqual([]);
    expect(body.findings[0]).toMatchObject({
      resourceType: 'apiProduct',
      kind: 'unknown',
    });
    expect(body.sharedCounts.unknown).toBe(1);
    expect(body.allClear).toBe(false);
  });

  it('says products that were not read make the comparison partial', async () => {
    // None declared: no report-level deviation says it.
    const { get } = await start({
      desired: matching(),
      drift: { compareApiProducts: true },
    });
    const { body } = await get('/v1/drift/summary');
    expect(body.apiProducts).toEqual({ coverage: 'partial' });
    expect(body.coverage).toBe('partial');
  });

  it('is not all clear while an item is unknown and nothing differs', async () => {
    const state = matching() as any;
    state.environments[0].proxies[0].serviceAccount = '<service-account-email>';
    const { get, save } = await start({ desired: state });
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
      deployments: snapshot().deployments.map(
        ({ serviceAccount: _, ...d }) => d,
      ),
    });
    const { body } = await get('/v1/spaces/payments/drift');
    expect(body.counts).toMatchObject({ deviations: 0, unknown: 1 });
    expect(body.allClear).toBe(false);
  });

  it('does not serve a report made with other settings', async () => {
    const same = desired();
    const first = await start({ desired: same });
    const again = await start({
      knex: first.knex,
      desired: same,
      drift: {
        exclusions: [
          { resourceType: 'proxy', name: 'order-api', reason: 'by hand' },
        ],
      },
    });
    const { body } = await again.get('/v1/drift/summary');
    expect(body.counts.byKind.excluded).toBe(2);
  });

  it('explains a missing shared flow in every Space, on the matrix too', async () => {
    const state = matching() as any;
    state.environments[0].sharedFlows = [{ name: 'gone', revision: '1' }];
    const { get } = await start({ desired: state });
    for (const id of ['payments', 'orders']) {
      const matrix = (await get(`/v1/spaces/${id}/matrix`)).body.drift;
      expect([id, matrix.allClear, matrix.reasons]).toEqual([
        id,
        false,
        ['shared-deviations'],
      ]);
      const space = (await get(`/v1/spaces/${id}/drift`)).body;
      expect(space.reasons).toEqual(['shared-deviations']);
    }
    expect((await get('/v1/drift/summary')).body.reasons).toEqual([
      'deviations',
    ]);
  });

  it('gives no reason when all is clear', async () => {
    const { get } = await start({ desired: matching() });
    for (const route of DRIFT_ROUTES) {
      const { body } = await get(route);
      expect([route, body.allClear, body.reasons]).toEqual([route, true, []]);
    }
  });

  it('places a declared proxy by the annotation that claims it', async () => {
    const state = matching();
    state.environments[0].proxies.push({ name: 'noted-api', revision: '1' });
    const { get } = await start({
      desired: state,
      entities: [
        {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'System',
          metadata: {
            name: 'payments',
            annotations: {
              'apigee.googleapis.com/space': 'payments',
              'apigee.googleapis.com/proxy-name': 'noted-api',
            },
          },
          spec: { owner: 'team' },
        },
      ],
    });
    const { body } = await get('/v1/spaces/payments/drift');
    expect(kinds(body)[0]).toBe('missing:proxy:noted-api:env-dev');
  });

  it('says operation groups are not compared, without blocking all clear', async () => {
    const { get, save } = await start({
      desired: matching({
        apiProducts: [{ name: 'shop' }],
      }),
      drift: { compareApiProducts: true },
    });
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
      apiProducts: {
        coverage: 'complete',
        items: [
          {
            name: 'shop',
            environments: [],
            proxies: [],
            operationGroups: true,
          },
        ],
      },
    });
    const { body } = await get('/v1/spaces/payments/drift');
    expect(body.warnings).toEqual(['operation-groups-not-compared']);
    expect(body.allClear).toBe(true);
  });

  it('keeps or removes the kept export by the part of the configuration at fault', async () => {
    const first = await start();
    const rows = () => first.knex('apigee_drift_reports').select('*');
    await start({
      knex: first.knex,
      desired: null,
      extra: { sources: { baseDir: 7 } },
    });
    expect(await rows()).toHaveLength(1);
    await start({
      knex: first.knex,
      desired: null,
      extra: { dormancy: { windows: 'x' } },
    });
    expect(await rows()).toEqual([]);
  });

  it('is not all clear once a source cannot be read again, and says which', async () => {
    const { get, write, run } = await start({ desired: matching() });
    expect((await get('/v1/spaces/payments/drift')).body.allClear).toBe(true);
    write('spaces.json', '{');
    await run('spaces-refresh');
    for (const route of DRIFT_ROUTES) {
      const { body } = await get(route);
      expect([route, body.allClear, body.reasons]).toEqual([
        route,
        false,
        ['spaces-not-current'],
      ]);
    }
    const matrix = (await get('/v1/spaces/payments/matrix')).body.drift;
    expect(matrix.reasons).toEqual(['spaces-not-current']);
  });

  it('is not all clear after a failed collection', async () => {
    const { get, knex } = await start({ desired: matching() });
    const store = new SnapshotStore(knex);
    const id = await store.startRun('inventory', 'my-org', new Date());
    await store.failRun(id, {
      errorClass: 'ApigeeRequestError',
      apiCalls: 1,
      endedAt: new Date(),
    });
    const { body } = await get('/v1/spaces/payments/drift');
    expect(body.reasons).toEqual(['inventory-not-current']);
  });

  /** Holds the drift table until `release`. */
  async function lockDrift(knex: any) {
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let locked!: () => void;
    const taken = new Promise<void>(resolve => {
      locked = resolve;
    });
    const lock = knex.transaction(async (trx: any) => {
      await trx.raw('LOCK TABLE apigee_drift_reports IN ACCESS EXCLUSIVE MODE');
      locked();
      await held;
    });
    await taken;
    return async () => {
      release();
      await lock;
    };
  }

  it('answers thirty matrix requests from one read of the table while the table does not answer', async () => {
    const { get, save } = await start();
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
    });
    // Every read of the drift table goes through `column`: each is held, as by a locked table whose statements never
    // give up. The hold ends by itself only so that a request that waits for it fails the test instead of hanging it.
    let release!: () => void;
    let released = false;
    const held = new Promise<undefined>(resolve => {
      release = () => {
        released = true;
        resolve(undefined);
      };
    });
    const reads = jest
      .spyOn(DriftStore.prototype as any, 'column')
      .mockReturnValue(held);
    const end = setTimeout(release, 60_000);
    try {
      const answers = await Promise.all(
        Array.from({ length: 30 }, () => get('/v1/spaces/payments/matrix')),
      );
      // All answered while it was held: none waited for a read.
      expect(released).toBe(false);
      expect(answers.map(a => a.body.drift.status)).toEqual(
        Array(30).fill('unavailable'),
      );
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      clearTimeout(end);
      release();
      reads.mockRestore();
    }
  });

  it('does not wait for ever to write a report', async () => {
    const { knex } = await start();
    const reports = new DriftStore(knex);
    const release = await lockDrift(knex);
    try {
      await expect(
        reports.save('my-org', 'd', {} as any),
      ).rejects.toMatchObject({ name: 'KnexTimeoutError' });
    } finally {
      await release();
    }
  }, 20_000);

  it('gives a matrix cell the reason it was not checked', async () => {
    const { get } = await start({
      desired: desired('2020-01-01T00:00:00.000Z'),
    });
    const { drift } = (await get('/v1/spaces/payments/matrix')).body;
    expect(drift.cells[0]).toMatchObject({
      finding: 'unknown',
      reason: 'desired-state-stale',
    });
  });

  it('answers for a declared proxy that Apigee does not hold', async () => {
    const state = desired();
    state.environments[0].proxies.push({
      name: 'ghost-api',
      revision: '1',
    } as any);
    const { get } = await start({ desired: state });
    const res = await get('/v1/proxies/ghost-api');
    expect(res.status).toBe(200);
    expect(res.body.proxy).toBeUndefined();
    expect(kinds(res.body.drift)).toEqual(['missing:proxy:ghost-api:env-dev']);
    expect((await get('/v1/proxies/nothing')).status).toBe(404);
  });

  it('says not-configured, and nothing-compared before a first report', async () => {
    const off = await start({ desired: null });
    expect((await off.get('/v1/drift/summary')).body.reasons).toEqual([
      'not-configured',
    ]);
  });

  it('answers the matrix when the drift table is locked', async () => {
    const { get, knex, save } = await start();
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
    });
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let locked!: () => void;
    const taken = new Promise<void>(resolve => {
      locked = resolve;
    });
    const lock = knex.transaction(async trx => {
      await trx.raw('LOCK TABLE apigee_drift_reports IN ACCESS EXCLUSIVE MODE');
      locked();
      await held;
    });
    await taken;
    try {
      const started = Date.now();
      const res = await get('/v1/spaces/payments/matrix');
      expect(res.status).toBe(200);
      expect(res.body.drift).toMatchObject({
        status: 'unavailable',
        allClear: false,
      });
      expect(res.body.drift.reasons).toContain('drift-unavailable');
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      release();
      await lock;
    }
  });

  it('leaves the matrix as it is when the drift table cannot be read', async () => {
    const { get, knex, save } = await start();
    await knex.schema.renameTable('apigee_drift_reports', 'elsewhere');
    // A new inventory: what is held in memory no longer answers.
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
    });
    const res = await get('/v1/spaces/payments/matrix');
    expect(res.status).toBe(200);
    expect(res.body.matrix.rows.length).toBeGreaterThan(0);
    expect(res.body.drift).toEqual({
      status: 'unavailable',
      deviations: [],
      allClear: false,
      reasons: ['not-ok', 'drift-unavailable'],
      cells: [],
    });
    for (const route of [...DRIFT_ROUTES, '/v1/proxies/pay-api']) {
      expect([route, (await get(route)).status]).toEqual([route, 200]);
    }
    await knex.schema.renameTable('elsewhere', 'apigee_drift_reports');
  });

  it('writes no report when it is read, only when the task runs', async () => {
    const { get, knex, save, evaluate } = await start();
    const row = () =>
      knex('apigee_drift_reports')
        .select('input_digest', 'data')
        .where({ organization: 'my-org' })
        .first();
    const written = await row();
    expect(written.data).toEqual(expect.any(String));
    await save({
      ...snapshot(),
      collectedAt: new Date(Date.now() + 2000).toISOString(),
    });
    await get('/v1/spaces/payments/matrix');
    await get('/v1/drift/summary');
    expect(await row()).toEqual(written);
    await evaluate();
    expect((await row()).input_digest).not.toBe(written.input_digest);
  });

  it('forgets an organisation whose desired state is no longer configured', async () => {
    const first = await start();
    const rows = () => first.knex('apigee_drift_reports').select('*');
    expect(await rows()).toHaveLength(1);
    await start({ knex: first.knex, desired: null });
    expect(await rows()).toEqual([]);
  });

  it('keeps of the last good export only how many environments it lists', async () => {
    const { knex } = await start();
    const row = await knex('apigee_drift_reports').first();
    expect(row.desired_environments).toBe(2);
    expect(row).not.toHaveProperty('desired_document');
    expect(row.data).not.toBeNull();
  });

  it('keeps excluded findings, with their reason', async () => {
    const { get } = await start({
      drift: {
        exclusions: [
          { resourceType: 'proxy', name: 'order-api', reason: 'run by hand' },
        ],
      },
    });
    const { body } = await get('/v1/spaces/orders/drift');
    expect(
      body.findings.filter((f: any) => f.kind === 'excluded'),
    ).toHaveLength(2);
    expect(body.findings.find((f: any) => f.kind === 'excluded').reason).toBe(
      'run by hand',
    );
  });

  it('keeps the previous report, flagged, when an evaluation fails', async () => {
    const { get, knex } = await start();
    expect((await get('/v1/drift/summary')).body.evaluation.outdated).toBe(
      false,
    );
    const reports = new DriftStore(knex);
    const before = await reports.report('my-org');
    const logger = mockServices.logger.mock();
    const service = new DriftService({
      config: {
        organizations: [{ name: 'my-org', environments: ENVIRONMENTS }],
        drift: {
          maxDesiredAgeHours: 48,
          compareApiProducts: false,
          exclusions: [],
        },
      } as any,
      // A snapshot the engine cannot read.
      snapshots: {
        version: async () => 'broken',
        getStored: async () => ({ snapshot: {} }),
      } as any,
      reports,
      desired: {
        get: () => ({
          status: 'loaded',
          lastRead: 'ok',
          errors: [],
          input: { status: 'loaded', document: desired() },
        }),
      } as any,
      logger,
    });
    const result = await service.evaluate('my-org', service.desired('my-org'));
    expect(result).toMatchObject({
      outdated: true,
      errorClass: 'TypeError',
      failedAt: expect.any(String),
    });
    expect(result.evaluation).toEqual(before);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('the previous report is kept'),
    );
    // A request persists nothing of a failure.
    expect(await reports.report('my-org')).toEqual(before);
  });

  it('pages the findings and counts them all', async () => {
    const { get } = await start();
    const { body } = await get('/v1/spaces/payments/drift?limit=1&offset=1');
    expect(body.page).toEqual({ limit: 1, offset: 1, total: 3 });
    expect(body.findings).toHaveLength(1);
    expect(body.counts.changed).toBe(1);
  });

  it('keeps the drift routes behind the permission and the errors of the API', async () => {
    const { get } = await start();
    for (const route of DRIFT_ROUTES) {
      expect((await get(route, mockCredentials.none.header())).status).toBe(
        401,
      );
    }
    expect((await get('/v1/spaces/nothing/drift')).status).toBe(404);
    expect((await get('/v1/spaces/payments/drift?limit=x')).status).toBe(400);
    const denied = await start({
      permissions: createServiceFactory({
        service: coreServices.permissions,
        deps: {},
        factory: () => ({
          authorize: async (queries: any[]) =>
            queries.map(() => ({ result: AuthorizeResult.DENY })),
          authorizeConditional: async () => [],
        }),
      }),
    });
    for (const route of DRIFT_ROUTES) {
      expect((await denied.get(route)).status).toBe(403);
    }
  });

  it('evaluates 800 proxies in 10 environments and answers quickly', async () => {
    const environments = Array.from({ length: 10 }, (_, i) => `env-${i}`);
    const names = Array.from({ length: 800 }, (_, i) => `proxy-${i}`);
    const { get, save, evaluate } = await start();
    await save({
      ...snapshot(),
      collectedAt: new Date().toISOString(),
      proxies: names.map(name => ({ name, revisions: ['1'] })),
      deployments: names.flatMap(name =>
        environments.map(environment => ({
          kind: 'proxy' as const,
          name,
          environment,
          revision: '1',
        })),
      ),
      environments: environments.map(environment => ({
        environment,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      })),
    });
    let started = performance.now();
    await evaluate();
    const evaluation = Math.round(performance.now() - started);
    started = performance.now();
    await get('/v1/drift/summary');
    const summary = Math.round(performance.now() - started);
    process.stdout.write(
      `drift timings (ms): ${JSON.stringify({ evaluation, summary })}\n`,
    );
    expect(evaluation + summary).toBeLessThan(10_000);
  });
});
