/** The demo (#21): an invented organisation, moved to today, without one request to the outside. */
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import request from 'supertest';
import { createApigeeExplorerPlugin } from '../plugin';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { DEMO_ORGANIZATION, demoDataPath, shifted } from './demo';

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
    expect(() => demoDataPath('/nowhere/at/all')).toThrow(
      /not in this installation.*demo-data/,
    );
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

describePostgres('the plugin in demo mode', () => {
  const database = postgres();
  let get: (url: string) => Promise<any>;
  const outbound = jest.fn(async () => {
    throw new Error('a request left the process');
  });
  const warned = jest.fn();

  beforeAll(async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(outbound as any);
    const knex = await database();
    const logger = mockServices.logger.mock();
    logger.child.mockReturnValue(logger);
    logger.warn.mockImplementation(warned);
    const tasks = scheduler();
    const { server } = await startTestBackend({
      features: [
        createApigeeExplorerPlugin(),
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
        catalogServiceMock.factory({ entities: [] }),
        tasks.factory,
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: {
              demo: true,
              organizations: [{ name: 'real-org', environments: 'all' }],
            },
          },
        }),
      ],
    });
    await tasks.run('drift');
    get = async url =>
      (await request(server).get(`/api/apigee-explorer${url}`)).body;
  });

  it('says that it is a demo, of an invented organisation, and that the configured one is ignored', async () => {
    const status = await get('/v1/status');
    expect(status.demo).toBe(true);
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
    expect(JSON.stringify(orders.silencedBy)).toContain('env-test');
  });

  it('sends nothing out of the process', () => {
    expect(outbound).not.toHaveBeenCalled();
  });
});
