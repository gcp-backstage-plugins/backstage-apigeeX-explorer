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

/** `skipped`: the run read everything, but a newer collection was already stored. */
export type RunStatus =
  | 'running'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'skipped';

/** An environment the last stored collection could not read, and the class of the reason. */
export interface FailedEnvironment {
  environment: string;
  errorClass: string;
}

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
  /** Why each environment of the stored collection was not read. */
  failedEnvironments: FailedEnvironment[];
  lastRun?: CollectorRun;
}

export interface InventoryResult {
  snapshot: ObservedSnapshot;
  /** Environments the run could not read: what is stored of them is kept and flagged stale. */
  failedEnvironments: FailedEnvironment[];
  warnings: Array<{ code: string; message: string }>;
  apiCalls: number;
  endedAt: Date;
  /** Revisions read from Apigee by this run (not those served by the cache). */
  revisions: ProxyRevisionInfo[];
}

/** The stored row of an organisation, without the run log. */
export type StoredInventory = Omit<LatestInventory, 'lastRun'>;

export const PRODUCTS_DROPPED = `The API products are not stored: with them the snapshot is over ${MAX_SNAPSHOT_BYTES} bytes`;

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
  failedEnvironments?: FailedEnvironment[];
}

export interface SaveOutcome {
  /** False when the stored collection is newer. */
  stored: boolean;
  /** The collection holds nothing and replaced one that did: stored with `coverage: partial`. */
  emptied: boolean;
  /** The API products were left out: with them the snapshot is over its bound. */
  productsDropped?: boolean;
}

/** No proxy, no shared flow, no deployment. */
function isEmpty(snapshot: ObservedSnapshot): boolean {
  return !(
    snapshot.proxies.length ||
    snapshot.sharedFlows.length ||
    snapshot.deployments.length
  );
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

async function insertRevisions(
  knex: Knex,
  organization: string,
  revisions: ProxyRevisionInfo[],
  fetchedAt: Date,
): Promise<void> {
  for (const info of revisions) {
    await knex('apigee_revision_metadata')
      .insert({
        organization,
        proxy: info.proxy,
        revision: info.revision,
        fetched_at: fetchedAt,
        data: JSON.stringify(info),
      })
      .onConflict(['organization', 'proxy', 'revision'])
      .merge();
  }
}

export class SnapshotStore {
  constructor(private readonly knex: Knex) {}

  async getLatest(organization: string): Promise<LatestInventory> {
    const { version, ...stored } = await this.getStored(organization);
    const lastRun = await this.lastRun('inventory', organization);
    return { ...stored, ...(lastRun ? { lastRun } : {}) };
  }

  /**
   * Changes each time the stored row of the organisation is written (the PostgreSQL row version, `xmin`), and costs
   * no read of the JSON: what a reader derived from the row stays good while this does not change. Absent without a
   * row.
   */
  async version(organization: string): Promise<string | undefined> {
    const row = await this.knex('apigee_snapshots')
      .where({ organization })
      .select(this.knex.raw('xmin::text as version'))
      .first();
    return row?.version;
  }

  /** The stored content with the version of the row it was read from, in one read. */
  async getStored(
    organization: string,
  ): Promise<StoredInventory & { version?: string }> {
    const row = await this.knex('apigee_snapshots')
      .where({ organization })
      .select('*', this.knex.raw('xmin::text as version'))
      .first();
    const data: StoredData | undefined = row && JSON.parse(row.data);
    return {
      ...(row ? { version: row.version } : {}),
      ...(data ? { snapshot: data.snapshot } : {}),
      staleEnvironments: data?.staleEnvironments ?? [],
      failedEnvironments: data?.failedEnvironments ?? [],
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

  /** The end of a run that stores what it read by itself. */
  async finishRun(
    runId: number,
    result: { apiCalls: number; endedAt: Date },
  ): Promise<void> {
    await this.knex('apigee_collector_runs').where({ id: runId }).update({
      status: 'succeeded',
      api_calls: result.apiCalls,
      ended_at: result.endedAt,
    });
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
  async saveInventory(
    runId: number,
    result: InventoryResult,
  ): Promise<SaveOutcome> {
    const { failedEnvironments } = result;
    const { organization, collectedAt } = result.snapshot;
    const failed = failedEnvironments.map(f => f.environment);

    return this.knex.transaction(async trx => {
      const row = await trx('apigee_snapshots')
        .where({ organization })
        .forUpdate()
        .first();
      // A collection that started before the stored one never replaces it.
      const stored =
        !row || new Date(row.collected_at) <= new Date(collectedAt);
      const previous: StoredData | undefined = row && JSON.parse(row.data);
      // An answer with nothing in it, where there was something, is not taken as a fact: nothing is concluded from
      // it (`partial`). The next one that says the same is.
      const emptied =
        stored &&
        previous !== undefined &&
        !isEmpty(previous.snapshot) &&
        isEmpty(result.snapshot);
      let snapshot: ObservedSnapshot = emptied
        ? { ...result.snapshot, coverage: 'partial' }
        : result.snapshot;
      let warnings = emptied
        ? [
            {
              code: 'inventory-empty',
              message:
                'The inventory holds no proxy, shared flow or deployment and the previous one did: nothing is concluded from it. Check the organisation name and the grant of the identity.',
            },
            ...result.warnings,
          ]
        : result.warnings;

      let productsDropped = false;
      if (stored) {
        const staleEnvironments = carried(previous, failed);
        const serialize = () =>
          JSON.stringify({
            snapshot,
            ...(staleEnvironments.length ? { staleEnvironments } : {}),
            ...(failedEnvironments.length ? { failedEnvironments } : {}),
          } satisfies StoredData);
        let data = serialize();
        // The products are the part that can be left out: the inventory is stored without them.
        if (
          Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES &&
          snapshot.apiProducts?.items.length
        ) {
          productsDropped = true;
          snapshot = {
            ...snapshot,
            apiProducts: { coverage: 'partial', items: [] },
          };
          warnings = [
            {
              code: 'api-products-partial',
              message: PRODUCTS_DROPPED,
            },
            ...warnings,
          ];
          data = serialize();
        }
        if (Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES) {
          throw new SnapshotTooLargeError();
        }
        await trx('apigee_snapshots')
          .insert({
            organization,
            format_version: FORMAT_VERSION,
            collected_at: collectedAt,
            data,
          })
          .onConflict('organization')
          .merge();
      }
      await insertRevisions(
        trx,
        organization,
        result.revisions,
        result.endedAt,
      );
      const complete = !failed.length && snapshot.coverage === 'complete';
      const status: RunStatus = complete ? 'succeeded' : 'partial';
      await trx('apigee_collector_runs')
        .where({ id: runId })
        .update({
          status: stored ? status : 'skipped',
          api_calls: result.apiCalls,
          ended_at: result.endedAt,
          warnings: JSON.stringify(
            warnings.slice(0, MAX_WARNINGS).map(w => ({
              code: w.code,
              message: w.message.slice(0, MAX_WARNING_LENGTH),
            })),
          ),
        });
      return {
        stored,
        emptied,
        ...(productsDropped ? { productsDropped } : {}),
      };
    });
  }

  /** The revisions a run read before it failed: they spare the next one the same calls. */
  async saveRevisions(
    organization: string,
    revisions: ProxyRevisionInfo[],
    fetchedAt: Date,
  ): Promise<void> {
    await insertRevisions(this.knex, organization, revisions, fetchedAt);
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
