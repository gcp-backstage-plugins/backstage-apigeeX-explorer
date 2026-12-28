/**
 * What the router gives the rule of "all clear" (LOT-019): the router alone, on a real store, with the sources and the
 * drift service of the test.
 */
import { mockServices } from '@backstage/backend-test-utils';
import { readApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import express from 'express';
import request from 'supertest';
import { createRouter, RouterOptions } from './router';
import { prepareDatabase } from './store/database';
import { SnapshotStore } from './store/snapshotStore';
import { describePostgres, postgres } from './store/__testUtils__/testDatabase';

jest.setTimeout(60_000);

const read = readApigeeExplorerConfig({
  organizations: [{ name: 'my-org', environments: ['env-dev'] }],
});
if (!read.configured) throw new Error('not configured');
const { config } = read;

const report = {
  findings: [],
  deviations: [],
  notCheckedEnvironments: [],
  unusedExclusions: [],
  desiredState: {},
  counts: {
    deviations: 0,
    byKind: {
      missing: 0,
      unmanaged: 0,
      changed: 0,
      inSync: 0,
      excluded: 0,
      unknown: 0,
      deviations: 0,
    },
    byEnvironment: [],
  },
};

describePostgres('the router and "all clear"', () => {
  const database = postgres();

  async function ask(
    changes: {
      result?: object;
      annotations?: object;
      invalidSections?: string[];
      later?: number;
      report?: object;
      coverage?: 'partial';
      evaluate?: () => Promise<any>;
    } = {},
  ) {
    const knex = await database();
    await prepareDatabase(
      { getClient: async () => knex },
      mockServices.logger.mock(),
    );
    const store = new SnapshotStore(knex);
    const at = new Date();
    const id = await store.startRun('inventory', 'my-org', at);
    await store.saveInventory(id, {
      snapshot: {
        organization: 'my-org',
        collectedAt: at.toISOString(),
        coverage: changes.coverage ?? 'complete',
        unlisted: [],
        proxies: [],
        sharedFlows: [],
        deployments: [],
        revisionInfo: [],
        organizationKeyValueMaps: [],
        proxyKeyValueMaps: [],
        environments: [
          {
            environment: 'env-dev',
            targetServers: [],
            flowHooks: [],
            keyValueMaps: [],
          },
        ],
      },
      failedEnvironments: [],
      warnings: [],
      apiCalls: 1,
      endedAt: at,
      revisions: [],
    });
    const fetchedAt = at.toISOString();
    const options: RouterOptions = {
      config,
      invalidSections: (changes.invalidSections ?? []) as any,
      invalidKeys: [],
      logger: mockServices.logger.mock(),
      httpAuth: mockServices.httpAuth.mock({
        credentials: async () => ({} as any),
      }),
      permissions: {
        authorize: async (q: any[]) => q.map(() => ({ result: 'ALLOW' })),
      } as any,
      storage: { store },
      spaces: () => ({
        status: 'ok',
        fetchedAt,
        document: { schemaVersion: '1.1', spaces: [] },
        errors: [],
        warnings: [],
      }),
      annotations: () =>
        changes.annotations
          ? (changes.annotations as any)
          : {
              stale: false,
              fetchedAt,
              annotations: { byOrganization: new Map(), warnings: [] },
            },
      drift: {
        desired: () => ({
          status: 'loaded',
          lastRead: 'ok',
          fetchedAt,
          errors: [],
        }),
        evaluate:
          changes.evaluate ??
          (async () => ({
            outdated: false,
            evaluation: {
              report: { ...report, ...changes.report },
              evaluatedAt: fetchedAt,
              observedAt: fetchedAt,
            },
            ...changes.result,
          })),
      } as any,
      now: () => new Date(at.getTime() + (changes.later ?? 0) * 60_000),
    };
    const app = express();
    app.use(createRouter(options));
    const res = await request(app).get('/v1/drift/summary');
    return res.body;
  }

  it('is all clear with nothing against it', async () => {
    expect(await ask()).toMatchObject({ allClear: true, reasons: [] });
  });

  it.each([
    ['evaluation-failed', { result: { failedAt: 'now' } }],
    ['outdated', { result: { outdated: true } }],
    ['annotations-not-current', { annotations: { stale: true } }],
    ['configuration-invalid', { invalidSections: ['drift'] }],
    ['spaces-not-current', { later: 10_000 }],
    ['nothing-compared', { result: { evaluation: undefined } }],
  ])('hands on what makes %s', async (reason, changes) => {
    const body = await ask(changes);
    expect([body.allClear, body.reasons]).toEqual([
      false,
      expect.arrayContaining([reason]),
    ]);
  });

  it('waits five seconds at most for a comparison that never ends', async () => {
    // The limit is caught as it is set and ended by hand: no clock is read.
    const real = global.setTimeout;
    let comparing = false;
    let limit: { ms?: number; end: () => void } | undefined;
    const timers = jest.spyOn(global, 'setTimeout').mockImplementation(((
      end: () => void,
      ms?: number,
    ) => {
      if (comparing && !limit) {
        limit = { ms, end };
        return real(() => {}, 0);
      }
      return real(end, ms);
    }) as typeof setTimeout);
    try {
      let answered = false;
      const answer = ask({
        evaluate: () => {
          comparing = true;
          return new Promise(() => {});
        },
      }).then(body => {
        answered = true;
        return body;
      });
      while (!limit) await new Promise(resolve => real(resolve, 10));
      expect(limit.ms).toBe(5_000);
      expect(answered).toBe(false);
      limit.end();
      expect((await answer).reasons).toContain('drift-unavailable');
    } finally {
      timers.mockRestore();
    }
  }, 60_000);

  it.each([
    ['all was compared', {}, 'complete'],
    [
      'an environment was not',
      { report: { notCheckedEnvironments: ['env-x'] } },
      'partial',
    ],
    ['the inventory is partial', { coverage: 'partial' as const }, 'partial'],
  ])('says the coverage when %s', async (_case, changes, coverage) => {
    expect((await ask(changes)).coverage).toBe(coverage);
  });
});
