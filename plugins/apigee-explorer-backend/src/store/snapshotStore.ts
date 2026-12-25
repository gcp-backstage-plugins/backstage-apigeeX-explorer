/**
 * The latest snapshot of each organisation, the revision-metadata cache and the collector run log (LOT-008). Tables:
 * `migrations/`, described in the package README.
 *
 * Reading is tolerant: the JSON is returned as stored, so a field written by another release is neither required nor
 * dropped, and a list added after the first release defaults to empty.
 */
import type {
  Deployment,
  EnvironmentResources,
  ObservedSnapshot,
  ProxyRevisionInfo,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { Knex } from './database';

/** Version of the JSON in `apigee_snapshots.data`, for a migration on read the day its shape changes. */
export const FORMAT_VERSION = 1;
/** A stored snapshot larger than this is refused. */
export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
/** Runs older than this are removed, the last one of each organisation excepted. */
export const RUN_RETENTION_DAYS = 30;
/** Cached revisions not fetched for this long are removed. */
const REVISION_RETENTION_DAYS = 7;
const MAX_WARNINGS = 100;
const MAX_WARNING_LENGTH = 2000;
const DAY_MS = 24 * 3600 * 1000;

export type RunStatus = 'running' | 'succeeded' | 'partial' | 'failed';

export interface CollectorRun {
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  errorClass?: string;
  apiCalls?: number;
  warnings: Array<{ code: string; message: string }>;
}

/** What is kept of an environment the last collection could not read: what the last successful read held. */
export interface StaleEnvironment {
  environment: string;
  /** When this content was read. */
  collectedAt: string;
  deployments: Deployment[];
  resources: EnvironmentResources;
}

export interface LatestInventory {
  /** Absent until a first collection succeeded. A stale environment is not in it. */
  snapshot?: ObservedSnapshot;
  staleEnvironments: StaleEnvironment[];
  lastRun?: CollectorRun;
}

export interface InventoryResult {
  snapshot: ObservedSnapshot;
  /** Environments the run could not read: what is stored of them is kept and flagged stale. */
  failedEnvironments: string[];
  warnings: Array<{ code: string; message: string }>;
  apiCalls: number;
  endedAt: Date;
  /** Revisions read from Apigee by this run (not those served by the cache). */
  revisions: ProxyRevisionInfo[];
}

/** The snapshot is over {@link MAX_SNAPSHOT_BYTES}. */
export class SnapshotTooLargeError extends Error {
  constructor() {
    super(`The snapshot is over ${MAX_SNAPSHOT_BYTES} bytes`);
    this.name = 'SnapshotTooLargeError';
  }
}

interface StoredData {
  snapshot: ObservedSnapshot;
  staleEnvironments?: StaleEnvironment[];
}

/** The previous content of each failed environment: read last time, or already stale then. */
function carried(
  previous: StoredData | undefined,
  failed: string[],
): StaleEnvironment[] {
  if (!previous) return [];
  return failed.flatMap(environment => {
    const resources = previous.snapshot.environments.find(
      e => e.environment === environment,
    );
    if (resources) {
      return [
        {
          environment,
          collectedAt: previous.snapshot.collectedAt,
          deployments: previous.snapshot.deployments.filter(
            d => d.environment === environment,
          ),
          resources,
        },
      ];
    }
    return (previous.staleEnvironments ?? []).filter(
      e => e.environment === environment,
    );
  });
}

const iso = (value: Date | string) => new Date(value).toISOString();

export class SnapshotStore {
  constructor(private readonly knex: Knex) {}

  async getLatest(organization: string): Promise<LatestInventory> {
    const row = await this.knex('apigee_snapshots')
      .where({ organization })
      .first();
    const data: StoredData | undefined = row && JSON.parse(row.data);
    const lastRun = await this.lastRun('inventory', organization);
    return {
      ...(data ? { snapshot: data.snapshot } : {}),
      staleEnvironments: data?.staleEnvironments ?? [],
      ...(lastRun ? { lastRun } : {}),
    };
  }

  /** The last run that ended. */
  async lastRun(
    collector: string,
    organization: string,
  ): Promise<CollectorRun | undefined> {
    const row = await this.knex('apigee_collector_runs')
      .where({ collector, organization })
      // A run in progress must not hide how the previous one ended.
      .whereNot({ status: 'running' })
      .orderBy('id', 'desc')
      .first();
    if (!row) return undefined;
    return {
      startedAt: iso(row.started_at),
      status: row.status,
      ...(row.ended_at ? { endedAt: iso(row.ended_at) } : {}),
      ...(row.error_class ? { errorClass: row.error_class } : {}),
      ...(row.api_calls === null ? {} : { apiCalls: row.api_calls }),
      warnings: row.warnings ? JSON.parse(row.warnings) : [],
    };
  }

  async startRun(
    collector: string,
    organization: string,
    startedAt: Date,
  ): Promise<number> {
    const [row] = await this.knex('apigee_collector_runs')
      .insert({
        collector,
        organization,
        started_at: startedAt,
        status: 'running',
      })
      .returning('id');
    return row.id;
  }

  async failRun(
    runId: number,
    failure: { errorClass: string; apiCalls: number; endedAt: Date },
  ): Promise<void> {
    await this.knex('apigee_collector_runs').where({ id: runId }).update({
      status: 'failed',
      error_class: failure.errorClass,
      api_calls: failure.apiCalls,
      ended_at: failure.endedAt,
    });
  }

  /** Only for the holder of the collector's lock: a run still `running` then belongs to a process that died. */
  async closeAbandonedRuns(collector: string, endedAt: Date): Promise<void> {
    await this.knex('apigee_collector_runs')
      .where({ collector, status: 'running' })
      .update({
        status: 'failed',
        error_class: 'abandoned',
        ended_at: endedAt,
      });
  }

  /** The snapshot, the revisions and the end of the run, in one transaction: all or nothing. */
  async saveInventory(runId: number, result: InventoryResult): Promise<void> {
    const { snapshot, failedEnvironments } = result;
    const { organization } = snapshot;
    const partial =
      failedEnvironments.length > 0 || snapshot.coverage !== 'complete';

    await this.knex.transaction(async trx => {
      const row = await trx('apigee_snapshots')
        .where({ organization })
        .forUpdate()
        .first();
      // A collection that started before the stored one never replaces it.
      if (
        !row ||
        new Date(row.collected_at) <= new Date(snapshot.collectedAt)
      ) {
        const staleEnvironments = carried(
          row && JSON.parse(row.data),
          failedEnvironments,
        );
        const data = JSON.stringify({
          snapshot,
          ...(staleEnvironments.length ? { staleEnvironments } : {}),
        } satisfies StoredData);
        if (Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES) {
          throw new SnapshotTooLargeError();
        }
        await trx('apigee_snapshots')
          .insert({
            organization,
            format_version: FORMAT_VERSION,
            collected_at: snapshot.collectedAt,
            data,
          })
          .onConflict('organization')
          .merge();
      }
      for (const info of result.revisions) {
        await trx('apigee_revision_metadata')
          .insert({
            organization,
            proxy: info.proxy,
            revision: info.revision,
            fetched_at: result.endedAt,
            data: JSON.stringify(info),
          })
          .onConflict(['organization', 'proxy', 'revision'])
          .merge();
      }
      await trx('apigee_collector_runs')
        .where({ id: runId })
        .update({
          status: partial ? 'partial' : 'succeeded',
          api_calls: result.apiCalls,
          ended_at: result.endedAt,
          warnings: JSON.stringify(
            result.warnings.slice(0, MAX_WARNINGS).map(w => ({
              code: w.code,
              message: w.message.slice(0, MAX_WARNING_LENGTH),
            })),
          ),
        });
    });
  }

  /** Cached revision metadata fetched less than a day before `now` (ADR 0003, decision 5). */
  async loadRevisions(
    organization: string,
    now: Date,
  ): Promise<ProxyRevisionInfo[]> {
    const rows = await this.knex('apigee_revision_metadata')
      .where({ organization })
      .andWhere('fetched_at', '>', new Date(now.getTime() - DAY_MS))
      .select('data');
    return rows.map((r: { data: string }) => JSON.parse(r.data));
  }

  async prune(now: Date): Promise<void> {
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
    await this.knex('apigee_collector_runs')
      .where('started_at', '<', before(RUN_RETENTION_DAYS))
      .whereNotIn(
        'id',
        this.knex('apigee_collector_runs')
          .max('id')
          .groupBy('collector', 'organization'),
      )
      .delete();
    await this.knex('apigee_revision_metadata')
      .where('fetched_at', '<', before(REVISION_RETENTION_DAYS))
      .delete();
  }
}
