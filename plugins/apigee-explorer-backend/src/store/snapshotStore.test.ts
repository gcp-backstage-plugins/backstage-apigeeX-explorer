import { DriftStore } from './driftStore';
import os from 'os';
import path from 'path';
import fs from 'fs';
import type { ObservedSnapshot } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { MIGRATIONS_DIRECTORY, prepareDatabase } from './database';
import { MAX_SNAPSHOT_BYTES, SnapshotStore } from './snapshotStore';
import { describePostgres, postgres } from './__testUtils__/testDatabase';
import { mockServices } from '@backstage/backend-test-utils';

jest.setTimeout(60_000);

const T0 = new Date('2026-12-25T08:00:00.000Z');
const T1 = new Date('2026-12-25T09:00:00.000Z');
const T2 = new Date('2026-12-25T10:00:00.000Z');

function snapshot(
  collectedAt: Date,
  environments: string[],
  extra: Partial<ObservedSnapshot> = {},
): ObservedSnapshot {
  return {
    organization: 'demo-org',
    collectedAt: collectedAt.toISOString(),
    coverage: 'complete',
    unlisted: [],
    proxies: [{ name: 'a', revisions: ['1', '2'] }],
    sharedFlows: [],
    deployments: environments.map(environment => ({
      kind: 'proxy',
      name: 'a',
      environment,
      revision: '1',
    })),
    revisionInfo: [],
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: [],
    environments: environments.map(environment => ({
      environment,
      targetServers: [],
      flowHooks: [],
      keyValueMaps: [`kvm-${environment}-${collectedAt.getUTCHours()}`],
    })),
    ...extra,
  };
}

describePostgres('SnapshotStore on PostgreSQL 16', () => {
  const database = postgres();

  async function open() {
    const knex = await database();
    const logger = mockServices.logger.mock();
    const ready = await prepareDatabase(
      { getClient: async () => knex },
      logger,
    );
    expect(ready).toBe(knex);
    return { knex, store: new SnapshotStore(knex) };
  }

  async function save(
    store: SnapshotStore,
    s: ObservedSnapshot,
    failedEnvironments: string[] = [],
  ) {
    const at = new Date(s.collectedAt);
    const runId = await store.startRun('inventory', s.organization, at);
    return store.saveInventory(runId, {
      snapshot: s,
      failedEnvironments: failedEnvironments.map(environment => ({
        environment,
        errorClass: 'ApigeeAuthError',
      })),
      warnings: [],
      apiCalls: 7,
      endedAt: at,
      revisions: [],
    });
  }

  it('drops the API products, and says so, when they push a snapshot over the bound', async () => {
    const { knex, store } = await open();
    const items = [
      {
        name: 'huge',
        displayName: 'x'.repeat(MAX_SNAPSHOT_BYTES),
        environments: [],
        proxies: [],
      },
    ];
    const outcome = await save(
      store,
      snapshot(T0, ['dev'], {
        apiProducts: { coverage: 'complete', items },
      }),
    );
    expect(outcome).toMatchObject({ stored: true, productsDropped: true });
    const latest = await store.getLatest('demo-org');
    expect(latest.snapshot?.apiProducts).toEqual({
      coverage: 'partial',
      items: [],
    });
    expect(latest.snapshot?.deployments).toHaveLength(1);
    expect(latest.lastRun?.status).toBe('succeeded');
    const [run] = await knex('apigee_collector_runs');
    expect(run.warnings).toContain('api-products-partial');
  }, 30_000);

  it('has nothing for an organisation it never collected', async () => {
    const { store } = await open();

    await expect(store.getLatest('demo-org')).resolves.toEqual({
      staleEnvironments: [],
      failedEnvironments: [],
    });
  });

  it('gives back the snapshot with every optional field, and the run', async () => {
    const { store } = await open();
    const stored = snapshot(T0, ['dev'], {
      coverage: 'partial',
      unlisted: ['ghost'],
      notCheckedEnvironments: ['prod'],
      // A field a later release adds (API products, service accounts) is kept, not filtered out.
      ...({ addedLater: { items: [1] } } as object),
    });
    await save(store, stored);

    const latest = await store.getLatest('demo-org');

    expect(latest.snapshot).toEqual(stored);
    expect(latest.lastRun).toMatchObject({
      status: 'partial',
      apiCalls: 7,
      endedAt: T0.toISOString(),
    });
  });

  it('keeps the previous snapshot when a later run fails', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev']));
    const runId = await store.startRun('inventory', 'demo-org', T1);
    await store.failRun(runId, {
      errorClass: 'ApigeeAuthError',
      apiCalls: 1,
      endedAt: T1,
    });

    const latest = await store.getLatest('demo-org');

    expect(latest.snapshot?.collectedAt).toBe(T0.toISOString());
    expect(latest.lastRun).toMatchObject({
      status: 'failed',
      errorClass: 'ApigeeAuthError',
    });
  });

  it('keeps what it had of a failed environment, flagged with its date, and never as current', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev', 'prod']));
    const partial = snapshot(T1, ['dev'], {
      notCheckedEnvironments: ['prod'],
    });
    await save(store, partial, ['prod']);
    // Failing again keeps the date of the last read, not of the last attempt.
    await save(
      store,
      snapshot(T2, ['dev'], { notCheckedEnvironments: ['prod'] }),
      ['prod'],
    );

    const latest = await store.getLatest('demo-org');

    expect(latest.snapshot?.environments.map(e => e.environment)).toEqual([
      'dev',
    ]);
    expect(latest.snapshot?.notCheckedEnvironments).toEqual(['prod']);
    expect(latest.staleEnvironments).toEqual([
      {
        environment: 'prod',
        collectedAt: T0.toISOString(),
        deployments: [
          { kind: 'proxy', name: 'a', environment: 'prod', revision: '1' },
        ],
        resources: expect.objectContaining({ keyValueMaps: ['kvm-prod-8'] }),
      },
    ]);
    expect(latest.lastRun?.status).toBe('partial');
    expect(latest.failedEnvironments).toEqual([
      { environment: 'prod', errorClass: 'ApigeeAuthError' },
    ]);
  });

  it('forgets the stale copy once the environment is read again, or no longer configured', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev', 'prod', 'old']));
    await save(store, snapshot(T1, ['dev']), ['prod']);
    await save(store, snapshot(T2, ['dev', 'prod']));

    const latest = await store.getLatest('demo-org');

    expect(latest.staleEnvironments).toEqual([]);
  });

  it('does not let an older collection replace a newer one', async () => {
    const { store } = await open();
    await expect(save(store, snapshot(T1, ['dev']))).resolves.toEqual({
      stored: true,
      emptied: false,
    });
    await expect(save(store, snapshot(T0, ['dev']))).resolves.toEqual({
      stored: false,
      emptied: false,
    });

    const latest = await store.getLatest('demo-org');

    expect(latest.snapshot?.collectedAt).toBe(T1.toISOString());
    expect(latest.lastRun?.status).toBe('skipped');
  });

  const nothing = (at: Date) =>
    snapshot(at, ['dev'], { proxies: [], deployments: [] });

  it('never takes an empty inventory over a full one as a success', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev']));

    await expect(save(store, nothing(T1))).resolves.toEqual({
      stored: true,
      emptied: true,
    });

    const latest = await store.getLatest('demo-org');
    expect(latest.snapshot?.proxies).toEqual([]);
    // Nothing is concluded from it: the engines say unknown, not absent.
    expect(latest.snapshot?.coverage).toBe('partial');
    expect(latest.lastRun?.status).toBe('partial');
    expect(latest.lastRun?.warnings.map(w => w.code)).toContain(
      'inventory-empty',
    );
  });

  it('takes the second empty inventory in a row as it is', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev']));
    await save(store, nothing(T1));
    await save(store, nothing(T2));

    const latest = await store.getLatest('demo-org');

    expect(latest.snapshot?.coverage).toBe('complete');
    expect(latest.lastRun?.status).toBe('succeeded');
  });

  it('marks a snapshot of partial coverage as a partial run', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev'], { coverage: 'partial' }));

    expect((await store.getLatest('demo-org')).lastRun?.status).toBe('partial');
  });

  it('refuses a snapshot over the size bound and keeps the previous one', async () => {
    const { store } = await open();
    await save(store, snapshot(T0, ['dev']));
    const huge = snapshot(T1, ['dev'], {
      organizationKeyValueMaps: ['x'.repeat(MAX_SNAPSHOT_BYTES)],
    });

    await expect(save(store, huge)).rejects.toThrow(
      expect.objectContaining({ name: 'SnapshotTooLargeError' }),
    );
    const latest = await store.getLatest('demo-org');
    expect(latest.snapshot?.collectedAt).toBe(T0.toISOString());
  });

  it('writes nothing of a collection when one of its writes fails', async () => {
    const { store, knex } = await open();
    await save(store, snapshot(T0, ['dev']));
    await knex.schema.dropTable('apigee_revision_metadata');
    const runId = await store.startRun('inventory', 'demo-org', T1);

    await expect(
      store.saveInventory(runId, {
        snapshot: snapshot(T1, ['dev']),
        failedEnvironments: [],
        warnings: [],
        apiCalls: 1,
        endedAt: T1,
        revisions: [{ proxy: 'a', revision: '1' }],
      }),
    ).rejects.toThrow();

    const latest = await store.getLatest('demo-org');
    expect(latest.snapshot?.collectedAt).toBe(T0.toISOString());
    expect(latest.lastRun?.startedAt).toBe(T0.toISOString());
    await expect(
      knex('apigee_collector_runs').where({ id: runId }).first(),
    ).resolves.toMatchObject({ status: 'running' });
  });

  it('marks the runs a dead process left open as failed', async () => {
    const { store } = await open();
    await store.startRun('inventory', 'demo-org', T0);

    await store.closeAbandonedRuns('inventory', T1);

    await expect(store.lastRun('inventory', 'demo-org')).resolves.toMatchObject(
      { status: 'failed', errorClass: 'abandoned', endedAt: T1.toISOString() },
    );
  });

  it('prunes old runs but keeps the last one', async () => {
    const { store, knex } = await open();
    await save(store, snapshot(T0, ['dev']));
    await save(store, snapshot(T1, ['dev']));

    await store.prune(new Date('2027-03-01T00:00:00.000Z'));

    const rows = await knex('apigee_collector_runs').select('id');
    expect(rows).toHaveLength(1);
  });

  it('serves a revision for a day, then asks again', async () => {
    const { store } = await open();
    const runId = await store.startRun('inventory', 'demo-org', T0);
    await store.saveInventory(runId, {
      snapshot: snapshot(T0, ['dev']),
      failedEnvironments: [],
      warnings: [],
      apiCalls: 1,
      endedAt: T0,
      revisions: [{ proxy: 'a', revision: '1', basepaths: ['/a'] }],
    });

    await expect(
      store.loadRevisions('demo-org', new Date('2026-12-26T07:00:00.000Z')),
    ).resolves.toEqual([{ proxy: 'a', revision: '1', basepaths: ['/a'] }]);
    await expect(
      store.loadRevisions('demo-org', new Date('2026-12-26T09:00:00.000Z')),
    ).resolves.toEqual([]);
  });

  // Kept for every future migration: a row written by the first released schema stays readable (CONVENTIONS.md,
  // persistence). Do not update the inserted row with the code: it stands for data already in adopters' databases.
  it('reads a row written under the first migration after every later one', async () => {
    const knex = await database();
    await knex.migrate.up({
      directory: MIGRATIONS_DIRECTORY,
      loadExtensions: ['.js'],
    });
    await knex('apigee_snapshots').insert({
      organization: 'demo-org',
      format_version: 1,
      collected_at: T0,
      data: '{"snapshot":{"organization":"demo-org","collectedAt":"2026-12-25T08:00:00.000Z","coverage":"complete","unlisted":[],"proxies":[],"sharedFlows":[],"deployments":[],"revisionInfo":[],"organizationKeyValueMaps":[],"proxyKeyValueMaps":[],"environments":[]}}',
    });
    await knex('apigee_collector_runs').insert({
      collector: 'inventory',
      organization: 'demo-org',
      started_at: T0,
      status: 'succeeded',
    });

    await knex.migrate.latest({
      directory: MIGRATIONS_DIRECTORY,
      loadExtensions: ['.js'],
    });
    const latest = await new SnapshotStore(knex).getLatest('demo-org');

    expect(latest.snapshot?.organization).toBe('demo-org');
    expect(latest.staleEnvironments).toEqual([]);
    expect(latest.lastRun?.status).toBe('succeeded');
  });

  it('keeps the last count of environments of the desired state', async () => {
    const { knex } = await open();
    const reports = new DriftStore(knex);
    await reports.saveDesired('demo-org', 3);
    await reports.saveDesired('demo-org', 1);
    expect(await reports.loadDesired('demo-org')).toBe(1);
  });

  it('goes back to the release before drift by the steps of the playbook', async () => {
    const knex = await database();
    const config = {
      directory: MIGRATIONS_DIRECTORY,
      loadExtensions: ['.js'],
    };
    await knex.migrate.latest(config);
    const { store } = { store: new SnapshotStore(knex) };
    await save(store, snapshot(T0, ['dev']));
    await knex('apigee_drift_reports').insert({ organization: 'demo-org' });

    const playbook = fs.readFileSync(
      path.resolve(__dirname, '../../../../HOW_TO_INTEGRATE.md'),
      'utf8',
    );
    const block = /##### To go back[\s\S]*?```sql\n([\s\S]*?)```/.exec(
      playbook,
    )![1];
    for (const statement of block.split(';').filter(s => s.trim())) {
      await knex.raw(statement);
    }

    // The earlier release: the first migration only.
    const earlier = fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-'));
    const first = '20261225000000_snapshot_store.js';
    fs.copyFileSync(
      path.join(MIGRATIONS_DIRECTORY, first),
      path.join(earlier, first),
    );
    await knex.migrate.latest({ ...config, directory: earlier });
    expect((await store.getLatest('demo-org')).snapshot).toBeDefined();
    // And forward again.
    await knex.migrate.latest(config);
    await expect(knex('apigee_drift_reports')).resolves.toEqual([]);
    fs.rmSync(earlier, { recursive: true, force: true });
  });

  it('runs the migrations down and up again', async () => {
    const { knex } = await open();
    const config = {
      directory: MIGRATIONS_DIRECTORY,
      loadExtensions: ['.js'],
    };
    await knex.migrate.rollback(config, true);
    await expect(knex.schema.hasTable('apigee_snapshots')).resolves.toBe(false);
    await knex.migrate.latest(config);
    await expect(knex.schema.hasTable('apigee_snapshots')).resolves.toBe(true);
  });

  it('runs no migration when told to skip them, and names the missing ones', async () => {
    const knex = await database();
    const logger = mockServices.logger.mock();

    const ready = await prepareDatabase(
      { getClient: async () => knex, migrations: { skip: true } },
      logger,
    );

    expect(ready).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('20261225000000_snapshot_store.js'),
    );
    await expect(knex.schema.hasTable('apigee_snapshots')).resolves.toBe(false);
  });
});

describe('prepareDatabase', () => {
  it('refuses a database that is not PostgreSQL, without touching it', async () => {
    const logger = mockServices.logger.mock();
    const knex = { client: { config: { client: 'better-sqlite3' } } } as any;

    await expect(
      prepareDatabase({ getClient: async () => knex }, logger),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('PostgreSQL'),
    );
  });
});
