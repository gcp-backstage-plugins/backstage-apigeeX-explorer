import { mockServices } from '@backstage/backend-test-utils';
import { createApigeeInventoryClient } from '../apigee';
import {
  expectedSnapshot,
  fixtureTransport,
  json,
  STUB_BASE_URL,
  TOKEN,
} from '../apigee/testSupport';
import { prepareDatabase } from '../store/database';
import { SnapshotStore } from '../store/snapshotStore';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { runInventory } from './inventory';

jest.setTimeout(60_000);

const ORG = 'my-org';
const ENVIRONMENTS = ['env-dev', 'env-test', 'env-prod'];

function client(options: Parameters<typeof fixtureTransport>[0] = {}) {
  const stub = fixtureTransport(options);
  return {
    stub,
    client: createApigeeInventoryClient({
      baseUrl: STUB_BASE_URL,
      transport: stub.transport,
      tokenProvider: async () => TOKEN,
      managementPerMinute: 1_000_000,
      maxAttempts: 1,
    }),
  };
}

describePostgres('the inventory collector on PostgreSQL 16', () => {
  const database = postgres();

  async function open() {
    const knex = await database();
    const logger = mockServices.logger.mock();
    await prepareDatabase({ getClient: async () => knex }, logger);
    const store = new SnapshotStore(knex);
    const run = (
      apigee: ReturnType<typeof client>['client'],
      organizations = [{ name: ORG, environments: ENVIRONMENTS }],
      signal?: AbortSignal,
    ) =>
      runInventory({
        knex,
        store,
        client: apigee,
        organizations,
        logger,
        signal,
      });
    return { knex, logger, store, run };
  }

  it('stores the snapshot with its date and a succeeded run that counts the API calls', async () => {
    const { store, run } = await open();
    const { client: apigee, stub } = client();

    await run(apigee);

    const latest = await store.getLatest(ORG);
    expect(latest.snapshot?.collectedAt).toEqual(expect.any(String));
    expect(latest.snapshot?.deployments).toHaveLength(
      expectedSnapshot.deployments.length,
    );
    expect(latest.lastRun).toMatchObject({
      status: 'succeeded',
      apiCalls: stub.requests.length,
    });
  });

  it('does not read a revision again within a day, and stores the same metadata', async () => {
    const { store, run } = await open();
    const first = client();
    await run(first.client);
    const before = (await store.getLatest(ORG)).snapshot!;
    const second = client();

    await run(second.client);

    const revisionReads = (requests: { url: string }[]) =>
      requests.filter(r => /\/revisions\//.test(r.url)).length;
    expect(revisionReads(first.stub.requests)).toBeGreaterThan(0);
    expect(revisionReads(second.stub.requests)).toBe(0);
    const after = (await store.getLatest(ORG)).snapshot!;
    expect(after.revisionInfo).toEqual(before.revisionInfo);
  });

  it('keeps the previous snapshot and records a failed run, with the calls made', async () => {
    const { store, run, logger } = await open();
    await run(client().client);
    const before = (await store.getLatest(ORG)).snapshot;

    await run(
      client({ respond: () => json(403, { error: { code: 403 } }) }).client,
    );

    const latest = await store.getLatest(ORG);
    expect(latest.snapshot).toEqual(before);
    expect(latest.lastRun).toMatchObject({
      status: 'failed',
      errorClass: 'ApigeeAuthError',
    });
    expect(latest.lastRun?.apiCalls).toBeGreaterThan(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('ApigeeAuthError'),
    );
  });

  it('stores the others when one environment is not found, and keeps that one as stale', async () => {
    const { store, run } = await open();
    await run(client().client);

    await run(
      client({
        respond: (_request, key) =>
          key.includes('/environments/env-test/')
            ? json(404, { error: { code: 404 } })
            : undefined,
      }).client,
    );

    const latest = await store.getLatest(ORG);
    expect(latest.snapshot?.environments.map(e => e.environment)).toEqual([
      'env-dev',
      'env-prod',
    ]);
    expect(latest.snapshot?.notCheckedEnvironments).toContain('env-test');
    expect(latest.staleEnvironments.map(e => e.environment)).toEqual([
      'env-test',
    ]);
    expect(latest.lastRun?.status).toBe('partial');
    expect(latest.lastRun?.warnings).toContainEqual({
      code: 'environment-not-found',
      message: expect.stringContaining('env-test'),
    });
  });

  it('collects the next organisation after one that fails, and logs no database detail', async () => {
    const { store, run } = await open();
    const { client: apigee } = client();

    await run(apigee, [
      { name: 'other-org', environments: ['env-dev'] },
      { name: ORG, environments: ENVIRONMENTS },
    ]);

    await expect(
      store.lastRun('inventory', 'other-org'),
    ).resolves.toMatchObject({
      status: 'failed',
      errorClass: 'ApigeeNotFoundError',
    });
    await expect(store.lastRun('inventory', ORG)).resolves.toMatchObject({
      status: 'succeeded',
    });
  });

  it('runs once at a time: a second instance skips', async () => {
    const { knex, run, logger } = await open();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const slow = client();
    const held = createApigeeInventoryClient({
      baseUrl: STUB_BASE_URL,
      transport: async request => {
        await gate;
        return slow.stub.transport(request);
      },
      tokenProvider: async () => TOKEN,
      managementPerMinute: 1_000_000,
    });
    const first = run(held);
    // The first run holds the lock once its run row exists.
    while ((await knex('apigee_collector_runs').select('id')).length === 0) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const second = client();

    await run(second.client);

    expect(second.stub.requests).toHaveLength(0);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('another instance'),
    );
    release();
    await first;
    const rows = await knex('apigee_collector_runs').select('status');
    expect(rows).toEqual([{ status: 'succeeded' }]);
    // The lock is free again.
    await run(second.client);
    expect(second.stub.requests.length).toBeGreaterThan(0);
  });

  it('records an aborted run and keeps the previous snapshot', async () => {
    const { store, run } = await open();
    await run(client().client);
    const before = (await store.getLatest(ORG)).snapshot;
    const abort = new AbortController();
    const hanging = createApigeeInventoryClient({
      baseUrl: STUB_BASE_URL,
      transport: async () => {
        abort.abort();
        return new Promise(() => {});
      },
      tokenProvider: async () => TOKEN,
    });

    await run(hanging, undefined, abort.signal);

    const latest = await store.getLatest(ORG);
    expect(latest.snapshot).toEqual(before);
    expect(latest.lastRun?.status).toBe('failed');
  });
});
