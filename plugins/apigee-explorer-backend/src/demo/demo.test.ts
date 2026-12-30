/** The demo (#21): an invented organisation, moved to today, without one request to the outside. */
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import request from 'supertest';
import { createApigeeExplorerPlugin } from '../plugin';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import {
  DEMO_ORGANIZATION,
  demoDataPath,
  prepareDemo,
  refuseOtherData,
  shifted,
  TABLES,
} from './demo';

jest.setTimeout(120_000);

describe('the demo data', () => {
  it('moves every time of an answer by the same amount', () => {
    expect(
      shifted(
        { a: [{ deployStartTime: '1000', other: '1000', createdAt: 5 }] },
        10,
      ),
    ).toEqual({
      a: [{ deployStartTime: '1010', other: '1000', createdAt: 15 }],
    });
  });

  it('is found in a clone, and says where it looked when it is not there', () => {
    expect(demoDataPath()).toContain('fixtures');
    const refused = (() => {
      try {
        demoDataPath('/nowhere/at/all');
        return undefined;
      } catch (error) {
        return error as { message: string; detail: string };
      }
    })();
    expect(refused?.message).toMatch(/not in this installation/);
    expect(refused?.detail).toContain('demo-data');
  });
});

describe('the demo prepared from recorded answers', () => {
  const adopter = () => {
    const read = readApigeeExplorerConfig({
      demo: true,
      annotations: { lifecycleExceptions: true },
    });
    if (!read.configured) throw new Error('not configured');
    return read.config;
  };
  const now = new Date('2027-03-01T12:00:00.000Z');

  it('keeps the exclusions of the demo, reads no annotation, dates its desired state an hour back and leaves no file', () => {
    const demo = prepareDemo(adopter(), { now });
    const directory = demo.config.sources.baseDir!;
    const declared = JSON.parse(
      fs.readFileSync(path.join(directory, 'desired-state.json'), 'utf8'),
    );
    expect(declared.generatedAt).toBe('2027-03-01T11:00:00.000Z');
    expect(JSON.stringify(declared)).not.toContain('my-org');
    expect(demo.config.drift.exclusions.map(e => e.name)).toEqual([
      'sandbox-api',
      'ghost-backend',
    ]);
    expect(demo.config.annotations.lifecycleExceptions).toBe(false);
    demo.remove();
    expect(fs.existsSync(directory)).toBe(false);
  });

  it('names the invented organisation in answers that name the recorded one', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-test-'));
    fs.mkdirSync(path.join(data, 'expected'));
    fs.writeFileSync(
      path.join(data, 'dataset.json'),
      JSON.stringify({
        now: now.toISOString(),
        environments: ['env-prod'],
        files: [
          {
            path: 'apis.json',
            request: { path: '/v1/organizations/my-org/apis' },
          },
        ],
        illustrativeConfig: { dormancy: {}, driftExclusions: [] },
      }),
    );
    fs.writeFileSync(
      path.join(data, 'apis.json'),
      JSON.stringify({ organization: 'my-org' }),
    );
    fs.writeFileSync(
      path.join(data, 'expected', 'usage-series.json'),
      JSON.stringify({
        series: [{ environment: 'env-prod', proxy: 'tracking-api', days: [] }],
      }),
    );
    fs.writeFileSync(
      path.join(data, 'expected', 'declared.json'),
      JSON.stringify({}),
    );
    const demo = prepareDemo(adopter(), { now, data });
    const answer = await demo.transport({
      method: 'GET',
      url: `https://apigee.example/v1/organizations/${DEMO_ORGANIZATION}/apis`,
    } as any);
    expect(JSON.parse(answer.body)).toEqual({
      organization: DEMO_ORGANIZATION,
    });
    demo.remove();
    fs.rmSync(data, { recursive: true });
  });
});

/** Runs each task when it is scheduled, in the order the plugin schedules them; `run` again on demand. */
function scheduler() {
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
          await run(task.id);
        },
        triggerTask: async () => {},
      } as any),
  });
  return { factory, run };
}

const demoDirectories = () =>
  fs.readdirSync(os.tmpdir()).filter(d => d.startsWith('apigee-demo-'));

/** The plugin in demo mode, with an organisation of the adopter still configured. */
async function start(
  knex: Awaited<ReturnType<ReturnType<typeof postgres>>>,
  demoData?: string,
  more: object = {},
  catalog = catalogServiceMock.factory({ entities: [] }),
) {
  const logger = mockServices.logger.mock();
  logger.child.mockReturnValue(logger);
  const tasks = scheduler();
  const backend = await startTestBackend({
    features: [
      createApigeeExplorerPlugin({ demoData }),
      createServiceFactory({
        service: coreServices.database,
        deps: {},
        factory: () => ({ getClient: async () => knex }),
      }),
      createServiceFactory({
        service: coreServices.logger,
        deps: {},
        factory: () => logger,
      }),
      catalog,
      tasks.factory,
      mockServices.rootConfig.factory({
        data: {
          apigeeExplorer: {
            demo: true,
            organizations: [{ name: 'real-org', environments: 'all' }],
            ...more,
          },
        },
      }),
    ],
  });
  const get = async (url: string) =>
    (await request(backend.server).get(`/api/apigee-explorer${url}`)).body;
  const post = (url: string) =>
    request(backend.server).post(`/api/apigee-explorer${url}`);
  return { get, post, logger, tasks, stop: () => backend.stop() };
}

describePostgres('the plugin in demo mode', () => {
  const database = postgres();
  let get: (url: string) => Promise<any>;
  const outbound = jest.fn(async () => {
    throw new Error('a request left the process');
  });
  const warned = jest.fn();

  beforeAll(async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(outbound as any);
    const started = await start(await database());
    warned.mockImplementation(() => {});
    warned(...started.logger.warn.mock.calls.flat());
    await started.tasks.run('drift');
    get = started.get;
  });

  it('says that it is a demo, of an invented organisation, and that the configured one is ignored', async () => {
    const status = await get('/v1/status');
    expect(status.demo).toBe(true);
    expect(status.demoProblem).toBeUndefined();
    expect(status.organizations.map((o: any) => o.name)).toEqual([
      DEMO_ORGANIZATION,
    ]);
    expect(warned.mock.calls.join(' ')).toMatch(/demo.*ignored/i);
  });

  it('serves the Spaces, their matrix and the differences', async () => {
    const spaces = await get('/v1/spaces');
    expect(spaces.spaces.map((s: any) => s.id)).toEqual([
      'demo-orders',
      'demo-reports',
    ]);
    const matrix = await get('/v1/spaces/demo-orders/matrix');
    expect(matrix.matrix.rows.length).toBeGreaterThan(6);
    const drift = await get('/v1/spaces/demo-orders/drift');
    expect(drift.findings.length).toBeGreaterThan(0);
  });

  it('shows every kind of answer on unused proxies, as of today', async () => {
    const orders = await get('/v1/spaces/demo-orders/usage');
    const of = (body: any, name: string) =>
      body.proxies.find((p: any) => p.name === name);
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(of(orders, 'legacy-orders-api')).toMatchObject({ candidate: true });
    expect(of(orders, 'legacy-orders-api').environments[0].through).toBe(
      yesterday,
    );
    const reports = await get('/v1/spaces/demo-reports/usage');
    const prod = (name: string) =>
      of(reports, name).environments.find(
        (e: any) => e.environment === 'env-prod',
      ).status;
    expect(prod('partner-sync-api')).toBe('dormant');
    expect(prod('flaky-api')).toBe('failing');
    expect(prod('quarterly-reports-api')).toBe('exempt');
    expect(prod('taxes-api')).toBe('exempt');
    expect(of(orders, 'new-api').environments[0].reason).toMatch(/too-recent/);
    expect(orders.silencedBy).toContainEqual(
      expect.objectContaining({
        environment: 'env-test',
        reason: expect.stringMatching(/refused|403/i),
      }),
    );
  });

  it('reads the invented data again when asked, calling nothing', async () => {
    const t = await start(await database(), undefined, {
      refresh: { enabled: true },
    });
    for (const scope of ['inventory', 'spaces', 'desired-state']) {
      const asked = await t.post(`/v1/refresh?scope=${scope}`);
      expect([scope, asked.status]).toEqual([scope, 202]);
      await t.tasks.run(`refresh-${scope}`);
      await t.tasks.run(`refresh-${scope}`);
      expect([scope, await t.get(`/v1/runs/${asked.body.runId}`)]).toEqual([
        scope,
        expect.objectContaining({ state: 'succeeded' }),
      ]);
    }
    expect(outbound).not.toHaveBeenCalled();
    await t.stop();
  });

  it('reads nothing of the catalog: no real entity among invented data', async () => {
    // A System of the adopter that names a Space and a proxy.
    const real = {
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'System',
      metadata: {
        name: 'real-system',
        annotations: {
          'apigee.googleapis.com/space': 'real-space',
          'apigee.googleapis.com/proxy-name': 'real-proxy',
        },
      },
      spec: { owner: 'x' },
    };
    const read = jest.fn(async () => ({ items: [real], pageInfo: {} }));
    const t = await start(
      await database(),
      undefined,
      {},
      createServiceFactory({
        service: catalogServiceRef,
        deps: {},
        factory: () => ({ getEntities: read, queryEntities: read } as any),
      }) as any,
    );
    await t.tasks.run('annotations-refresh').catch(() => {});
    const spaces = await t.get('/v1/spaces');
    expect(spaces.spaces.map((s: any) => s.id)).toEqual([
      'demo-orders',
      'demo-reports',
    ]);
    expect(spaces.sources.annotations.status).toBe('off');
    expect(read).not.toHaveBeenCalled();
    await t.stop();
  });

  it('removes its files when the backend stops', async () => {
    const before = demoDirectories();
    const { stop } = await start(await database());
    expect(demoDirectories().length).toBe(before.length + 1);
    await stop();
    expect(demoDirectories()).toEqual(before);
  });

  it('sends nothing out of the process', () => {
    expect(outbound).not.toHaveBeenCalled();
  });

  it('answers with the invented organisation only, everywhere', async () => {
    const matrix = await get('/v1/spaces/demo-orders/matrix');
    const drift = await get('/v1/spaces/demo-orders/drift');
    const proxy = await get('/v1/proxies/orders-api');
    const everything = JSON.stringify([matrix, drift, proxy]);
    expect(everything).toContain(DEMO_ORGANIZATION);
    expect(everything).not.toContain('my-org');
    expect(everything).not.toContain('real-org');
  });

  it('has a proxy unused in one environment and used in another', async () => {
    const orders = await get('/v1/spaces/demo-orders/usage');
    const partly = orders.proxies.find((p: any) => p.name === 'tracking-api');
    expect(partly.unusedIn).toEqual(['env-prod']);
    expect(partly.usedIn).toContain('env-dev');
    expect(partly.candidate).toBe(false);
    // Nothing of it is in the environment whose traffic is refused, so nothing of it "cannot be told".
    expect(partly.environments.map((e: any) => e.environment).sort()).toEqual([
      'env-dev',
      'env-prod',
    ]);
    const drift = await get('/v1/spaces/demo-orders/drift');
    expect(
      drift.findings.filter(
        (f: any) => f.name === 'tracking-api' && f.kind !== 'in-sync',
      ),
    ).toEqual([]);
    expect(orders.demo).toBe(true);
  });
});

describePostgres('the demo that cannot be served', () => {
  const database = postgres();

  /** A database that already holds what a real installation stored. */
  async function used() {
    const knex = await database();
    await knex.migrate.latest({
      directory: path.resolve(__dirname, '../../migrations'),
    });
    await knex('apigee_drift_reports').insert({ organization: 'real-org' });
    return knex;
  }

  const nothing = async (
    knex: Awaited<ReturnType<typeof used>>,
    get: (url: string) => Promise<any>,
    why: RegExp,
  ) => {
    const status = await get('/v1/status');
    expect([status.demo, status.organizations]).toEqual([false, []]);
    expect(status.collector).toEqual({ enabled: false, reason: 'demo-mode' });
    expect(status.demoProblem).toMatch(why);
    expect(status.demoProblem).not.toContain('/');
    expect((await get('/v1/spaces')).spaces).toEqual([]);
    expect(await knex('apigee_drift_reports').pluck('organization')).toEqual([
      'real-org',
    ]);
  };

  it('serves nothing from an installation without the demo data, and says why', async () => {
    const knex = await used();
    const { get, logger } = await start(knex, '/nowhere/at/all');
    await nothing(knex, get, /demo data is not in this installation/);
    expect(logger.error.mock.calls.join(' ')).toContain('/nowhere/at/all');
  });

  it('looks in every table that names an organisation', async () => {
    const knex = await database();
    await knex.migrate.latest({
      directory: path.resolve(__dirname, '../../migrations'),
    });
    const named = await knex('information_schema.columns')
      .where({ column_name: 'organization' })
      .pluck('table_name');
    expect([...TABLES].sort()).toEqual(named.sort());
  });

  it('does not start on a database that cannot be checked', async () => {
    await expect(
      refuseOtherData({
        getClient: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    ).rejects.toThrow(/could not be checked/);
  });

  it('says to look at the log when the demo data cannot be read, naming no file', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-broken-'));
    fs.writeFileSync(path.join(data, 'dataset.json'), '{');
    const { get } = await start(await used(), data);
    const status = await get('/v1/status');
    expect(status.demoProblem).toBe(
      'The demo could not be prepared: see the backend log, or remove apigeeExplorer.demo.',
    );
    fs.rmSync(data, { recursive: true });
  });

  it('does not touch a database that holds something else than the demo', async () => {
    const knex = await used();
    const { get, logger } = await start(knex);
    await nothing(knex, get, /database holds data that is not the demo/);
    expect(await knex.schema.hasTable('apigee_snapshots')).toBe(true);
    expect(await knex('apigee_snapshots').select()).toEqual([]);
    expect(logger.error).toHaveBeenCalled();
  });
});
