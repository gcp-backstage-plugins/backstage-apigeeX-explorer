/**
 * What the router gives the rule of "all clear" (LOT-019): the router alone, on a real store, with the sources and the
 * drift service of the test.
 */
import { mockServices } from '@backstage/backend-test-utils';
import { MiddlewareFactory } from '@backstage/backend-defaults/rootHttpRouter';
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
        coverage: 'complete',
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
        evaluate: async () => ({
          outdated: false,
          evaluation: {
            report,
            evaluatedAt: fetchedAt,
            observedAt: fetchedAt,
          },
          ...changes.result,
        }),
      } as any,
      now: () => new Date(at.getTime() + (changes.later ?? 0) * 60_000),
    };
    const app = express();
    app.use(createRouter(options));
    app.use(
      MiddlewareFactory.create({
        config: mockServices.rootConfig(),
        logger: mockServices.logger.mock(),
      }).error(),
    );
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
});
