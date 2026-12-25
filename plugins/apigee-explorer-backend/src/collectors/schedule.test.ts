import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  createServiceFactory,
  coreServices,
} from '@backstage/backend-plugin-api';
import { createApigeeInventoryClient } from '../apigee';
import { fixtureTransport, STUB_BASE_URL, TOKEN } from '../apigee/testSupport';
import { createApigeeExplorerPlugin } from '../plugin';
import { SnapshotStore } from '../store/snapshotStore';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';

jest.setTimeout(60_000);

describePostgres('the inventory task in the started plugin', () => {
  const database = postgres();

  async function start(apigeeExplorer: object) {
    const knex = await database();
    const stub = fixtureTransport();
    const logger = mockServices.logger.mock();
    await startTestBackend({
      features: [
        createApigeeExplorerPlugin({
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
    ['demo mode', { demo: true }],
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
    await expect(knex.schema.hasTable('apigee_snapshots')).resolves.toBe(false);
  });
});
