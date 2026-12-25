import type {
  ObservedSnapshot,
  RawApiProxyRevision,
  RawApisList,
  RawDeploymentsList,
  RawFlowHook,
  RawSharedFlowsList,
  RawTargetServer,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { ApigeeClientError } from './errors';

/** Optional second argument of every read: a signal that cancels the call (and its retries). */
export interface ReadOptions {
  signal?: AbortSignal;
}

/** Scope of a key value map listing: names only, never entries (ADR 0003 section 1). */
export type KeyValueMapScope =
  | { organization: string }
  | { organization: string; environment: string }
  | { organization: string; proxy: string };

/** A `deployments.list` answer, with the signal that it may be truncated (ADR 0003, amendment 2026-11-30). */
export interface DeploymentsListing {
  response: RawDeploymentsList;
  /** The response carried a `nextPageToken`: undocumented, never followed, read as "the list may be truncated". */
  unfollowedPageToken: boolean;
}

/** Why a collection is, or may be, incomplete or degraded. The snapshot is stored as it is; these are shown. */
export type InventoryWarningCode =
  | 'inventory-partial'
  | 'deployments-truncated'
  | 'resource-vanished'
  | 'proxy-unreadable'
  | 'api-products-partial';

export interface InventoryWarning {
  code: InventoryWarningCode;
  message: string;
}

/** Options of one collection run. */
export interface CollectOptions {
  /** Time limit of the whole run; defaults to the configured inventory timeout. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Proxy names that another source names (a `spaces.json` entry, the desired state). One that `apis.list` did not
   * return makes the snapshot `partial` (ADR 0003 section 9).
   */
  alsoNamedProxies?: string[];
  /** Read the API products too (`apigeeExplorer.drift.compareApiProducts`); not asked for otherwise. */
  apiProducts?: boolean;
  /** Called at each HTTP attempt: the count of a run that fails. */
  onRequest?: () => void;
  /** Revision metadata already known (ADR 0003 decision 5): a hit is not read; what is read is handed over. */
  revisionCache?: {
    get(proxy: string, revision: string): RawApiProxyRevision | undefined;
    add(revision: RawApiProxyRevision): void;
  };
}

/** The result of a collection run. */
export interface InventoryCollection {
  snapshot: ObservedSnapshot;
  warnings: InventoryWarning[];
  /**
   * Configured environments left out of the snapshot: the organisation does not have them (404), or a read of them
   * was refused or failed.
   */
  environmentErrors: Array<{
    environment: string;
    error: ApigeeClientError;
  }>;
  /** HTTP attempts made by the run, retries included. */
  requests: number;
}

/**
 * Read-only access to the Apigee Management API (ADR 0003). There is no generic request method and no method that
 * writes: the only way to reach the API is one of the reads below.
 */
export interface ApigeeInventoryClient {
  listEnvironments(
    organization: string,
    options?: ReadOptions,
  ): Promise<string[]>;
  listProxies(
    organization: string,
    options?: ReadOptions,
  ): Promise<RawApisList>;
  listSharedFlows(
    organization: string,
    options?: ReadOptions,
  ): Promise<RawSharedFlowsList>;
  getProxyRevision(
    organization: string,
    proxy: string,
    revision: string,
    options?: ReadOptions,
  ): Promise<RawApiProxyRevision>;
  /** Organisation-level listing; `sharedFlows` selects shared flow deployments (the API defaults to proxies). */
  listDeployments(
    organization: string,
    sharedFlows: boolean,
    options?: ReadOptions,
  ): Promise<DeploymentsListing>;
  /** Per-environment listing, the documented fallback. */
  listEnvironmentDeployments(
    organization: string,
    environment: string,
    sharedFlows: boolean,
    options?: ReadOptions,
  ): Promise<DeploymentsListing>;
  listTargetServerNames(
    organization: string,
    environment: string,
    options?: ReadOptions,
  ): Promise<string[]>;
  getTargetServer(
    organization: string,
    environment: string,
    name: string,
    options?: ReadOptions,
  ): Promise<RawTargetServer>;
  listFlowHookPoints(
    organization: string,
    environment: string,
    options?: ReadOptions,
  ): Promise<string[]>;
  getFlowHook(
    organization: string,
    environment: string,
    point: string,
    options?: ReadOptions,
  ): Promise<RawFlowHook>;
  listKeyValueMaps(
    scope: KeyValueMapScope,
    options?: ReadOptions,
  ): Promise<string[]>;
  /**
   * Reads everything the snapshot needs from one organisation and normalises it (`normalizeSnapshot`). `environments`
   * is the configured list, in matrix order, or `'all'` to read the organisation's own list.
   */
  collectInventory(
    organization: string,
    environments: string[] | 'all',
    options?: CollectOptions,
  ): Promise<InventoryCollection>;
}
