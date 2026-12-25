/** The `inventory` task (LOT-008, ADR 0003 decision 5): reads each configured organisation and stores it. */
import type {
  LoggerService,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import type {
  OrganizationConfig,
  ProxyRevisionInfo,
  ScheduleConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeClientError, ApigeeInventoryClient } from '../apigee';
import { withAdvisoryLock } from '../store/advisoryLock';
import type { Knex } from '../store/database';
import { SnapshotStore } from '../store/snapshotStore';

export const INVENTORY_TASK_ID = 'inventory';
const LOCK_NAME = 'apigee-explorer:inventory';

export interface InventoryRun {
  knex: Knex;
  store: SnapshotStore;
  client: ApigeeInventoryClient;
  organizations: OrganizationConfig[];
  logger: LoggerService;
  signal?: AbortSignal;
  now?: () => Date;
}

/**
 * What may be logged of a failure. The client's own errors carry no credential and no body (`errors.ts`); any other
 * message is left out, a database error quotes the statement and its values.
 */
function describe(error: unknown): { errorClass: string; text: string } {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  const errorClass = typeof name === 'string' ? name : 'unknown';
  return {
    errorClass,
    text:
      error instanceof ApigeeClientError
        ? `${errorClass}: ${error.message}`
        : errorClass,
  };
}

async function collectOne(
  run: InventoryRun,
  organization: OrganizationConfig,
  signal: AbortSignal,
) {
  const { store, client, logger } = run;
  const now = run.now ?? (() => new Date());
  const { name } = organization;
  const runId = await store.startRun(INVENTORY_TASK_ID, name, now());
  let apiCalls = 0;
  try {
    const cache = new Map(
      (await store.loadRevisions(name, now())).map(r => [
        `${r.proxy}\n${r.revision}`,
        r,
      ]),
    );
    const read: ProxyRevisionInfo[] = [];
    const collection = await client.collectInventory(
      name,
      organization.environments,
      {
        signal,
        onRequest: () => {
          apiCalls++;
        },
        revisionCache: {
          get: (proxy, revision) => {
            const hit = cache.get(`${proxy}\n${revision}`);
            if (!hit) return undefined;
            const { proxy: proxyName, ...rest } = hit;
            return { name: proxyName, ...rest };
          },
          // Only what the normalised model keeps of a revision is stored.
          add: raw =>
            read.push({
              proxy: raw.name ?? '',
              revision: raw.revision ?? '',
              ...(raw.basepaths ? { basepaths: raw.basepaths } : {}),
              ...(raw.sharedFlows ? { sharedFlows: raw.sharedFlows } : {}),
              ...(raw.targetServers
                ? { targetServers: raw.targetServers }
                : {}),
            }),
        },
      },
    );
    // Without the lock another instance may be writing: store nothing.
    signal.throwIfAborted();
    await store.saveInventory(runId, {
      snapshot: collection.snapshot,
      failedEnvironments: collection.environmentErrors.map(e => e.environment),
      warnings: [
        ...collection.environmentErrors.map(({ error }) => ({
          code: 'environment-not-found',
          message: error.message,
        })),
        ...collection.warnings,
      ],
      apiCalls: collection.requests,
      endedAt: now(),
      revisions: read,
    });
    for (const { error } of collection.environmentErrors) {
      logger.warn(
        `Inventory of "${name}": ${error.message}; what was stored of this environment is kept as stale`,
      );
    }
    for (const warning of collection.warnings) {
      logger.warn(`Inventory of "${name}": ${warning.message}`);
    }
    logger.info(
      `Inventory of "${name}": ${collection.snapshot.deployments.length} deployment(s) stored, ${collection.requests} API call(s)`,
    );
  } catch (error) {
    const { errorClass, text } = describe(error);
    logger.warn(
      `Inventory of "${name}" failed, the previous snapshot is kept (${text})`,
    );
    await store.failRun(runId, { errorClass, apiCalls, endedAt: now() });
  }
}

/** One run over every organisation, one instance at a time. A failing organisation does not stop the others. */
export async function runInventory(run: InventoryRun): Promise<void> {
  const { knex, store, organizations, logger } = run;
  const now = run.now ?? (() => new Date());
  const acquired = await withAdvisoryLock(knex, LOCK_NAME, async lost => {
    const signal = run.signal ? AbortSignal.any([run.signal, lost]) : lost;
    await store.closeAbandonedRuns(INVENTORY_TASK_ID, now());
    for (const organization of organizations) {
      if (signal.aborted) return;
      await collectOne(run, organization, signal);
    }
    await store.prune(now());
  });
  if (!acquired) {
    logger.info(
      'Inventory: another instance is collecting, this run is skipped',
    );
  }
}

/** Puts the task on the scheduler: one instance at a time (`global`), each run bounded. */
export async function scheduleInventory(
  scheduler: SchedulerService,
  schedule: ScheduleConfig,
  run: Omit<InventoryRun, 'signal'>,
): Promise<void> {
  await scheduler.scheduleTask({
    id: INVENTORY_TASK_ID,
    scope: 'global',
    frequency: { minutes: schedule.frequencyMinutes },
    // Each organisation has its own time limit (the client's); the task allows for all of them.
    timeout: {
      minutes: schedule.timeoutMinutes * run.organizations.length + 1,
    },
    fn: signal => runInventory({ ...run, signal }),
  });
}
