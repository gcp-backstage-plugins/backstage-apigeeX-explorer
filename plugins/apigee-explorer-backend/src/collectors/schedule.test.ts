import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  createServiceFactory,
  coreServices,
} from '@backstage/backend-plugin-api';
import { createApigeeInventoryClient } from '../apigee';
import { fixtureTransport, STUB_BASE_URL, TOKEN } from '../apigee/testSupport';
import { apigeeExplorerPlugin, createApigeeExplorerPlugin } from '../plugin';
import request from 'supertest';
import { SnapshotStore } from '../store/snapshotStore';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';

jest.setTimeout(60_000);

describePostgres('the inventory task in the started plugin', () => {
  const database = postgres();

  async function start(
    apigeeExplorer: object,
    logger = mockServices.logger.mock(),
  ) {
    const knex = await database();
    const stub = fixtureTransport();
    await startTestBackend({
      features: [
        createApigeeExplorerPlugin({
          // `demo: true` is used here to keep the collector off: as in an installed package, without demo data.
          demoData: '/no-demo-data',
          apigeeClient: options =>
            createApigeeInventoryClient({
              ...options,
              baseUrl: STUB_BASE_URL,
              transport: stub.transport,
              tokenProvider: async () => TOKEN,
            }),
        }),
        logger.factory,
        createServiceFactory({
          service: coreServices.database,
          deps: {},
          factory: () => ({ getClient: async () => knex }),
        }),
        mockServices.rootConfig.factory({ data: { apigeeExplorer } }),
      ],
    });
    return { knex, stub };
  }

  it('creates the tables and stores a snapshot on the first scheduled run', async () => {
    const { knex, stub } = await start({
      organizations: [{ name: 'my-org', environments: ['env-dev'] }],
    });
    const store = new SnapshotStore(knex);

    const end = Date.now() + 20_000;
    let latest = await store.getLatest('my-org');
    while (latest.lastRun?.status !== 'succeeded' && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 50));
      latest = await store.getLatest('my-org');
    }

    expect(latest.snapshot?.environments.map(e => e.environment)).toEqual([
      'env-dev',
    ]);
    expect(stub.requests.every(r => r.method === 'GET')).toBe(true);
  });

  it.each([
    [true, 2],
    [false, 0],
  ])(
    'with compareApiProducts %s, reads the API products %i time(s) and says what it does',
    async (compareApiProducts, reads) => {
      const logger = mockServices.logger.mock();
      const { knex, stub } = await start(
        {
          organizations: [{ name: 'my-org', environments: ['env-dev'] }],
          drift: { compareApiProducts },
        },
        logger,
      );
      const store = new SnapshotStore(knex);
      const end = Date.now() + 20_000;
      let latest = await store.getLatest('my-org');
      while (latest.lastRun?.status !== 'succeeded' && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 50));
        latest = await store.getLatest('my-org');
      }
      expect(
        stub.requests.filter(r => r.url.includes('/apiproducts')),
      ).toHaveLength(reads);
      expect(latest.snapshot?.apiProducts !== undefined).toBe(
        compareApiProducts,
      );
      expect(
        logger.info.mock.calls.some(c =>
          /compareApiProducts is on: the API products are read/.test(
            String(c[0]),
          ),
        ),
      ).toBe(compareApiProducts);
      expect(
        logger.info.mock.calls.map(c => String(c[0])).join(),
      ).not.toContain('nothing compares them');
    },
  );

  it('says that no API product is read when the collector is off', async () => {
    const logger = mockServices.logger.mock();
    await start(
      {
        demo: true,
        organizations: [{ name: 'my-org', environments: ['env-dev'] }],
        drift: { compareApiProducts: true },
      },
      logger,
    );
    expect(logger.info.mock.calls.map(c => String(c[0])).join('\n')).toContain(
      'the collector is off: no API product is read',
    );
  });

  it('calls nothing and writes nothing with a demo that cannot be served', async () => {
    const { knex, stub } = await start({
      demo: true,
      organizations: [{ name: 'my-org', environments: ['env-dev'] }],
    });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(stub.requests).toHaveLength(0);
    await expect(knex.schema.hasTable('apigee_collector_runs')).resolves.toBe(
      false,
    );
  });

  it.each([
    [
      'an invalid apigee section',
      {
        apigee: { baseUrl: 'http://apigee.example.com' },
        organizations: [{ name: 'my-org', environments: ['env-dev'] }],
      },
    ],
  ])('collects nothing with %s', async (_name, config) => {
    const { knex, stub } = await start(config);

    await new Promise(resolve => setTimeout(resolve, 200));

    expect(stub.requests).toHaveLength(0);
    // The store is there to serve what is stored (LOT-011); no run starts.
    await expect(knex('apigee_collector_runs')).resolves.toEqual([]);
  });
});

// These need no PostgreSQL.
describe('the plugin without a usable database', () => {
  it.each([
    ['cannot be reached', () => Promise.reject(new Error('ECONNREFUSED'))],
    [
      'cannot be migrated',
      async () =>
        ({
          client: { config: { client: 'pg' } },
          migrate: {
            latest: async () => {
              throw new Error('permission denied for schema public');
            },
          },
        } as any),
    ],
  ])(
    'starts, without the collector, when its database %s',
    async (_name, getClient) => {
      const logger = mockServices.logger.mock();
      const { server } = await startTestBackend({
        features: [
          apigeeExplorerPlugin,
          logger.factory,
          createServiceFactory({
            service: coreServices.database,
            deps: {},
            factory: () => ({ getClient }),
          }),
          mockServices.rootConfig.factory({
            data: {
              apigeeExplorer: {
                organizations: [{ name: 'my-org', environments: ['env-dev'] }],
                drift: { compareApiProducts: true },
              },
            },
          }),
        ],
      });

      const res = await request(server).get('/api/apigee-explorer/health');

      expect(res.status).toBe(200);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('the inventory is not collected'),
      );
      const said = logger.info.mock.calls.map(c => String(c[0])).join('\n');
      expect(said).toContain('the collector is off: no API product is read');
      expect(said).not.toContain('the API products are read');
    },
  );
});
