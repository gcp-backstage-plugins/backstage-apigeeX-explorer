import type { FlowHook, SnapshotCoverage } from '../model';

/**
 * DTOs of the cross-environment matrix (ADR 0004 section 4): built by `buildMatrix` in `-common`, served by the backend
 * and drawn by the frontend. Plain JSON, no class, no `Date`: timestamps are the RFC 3339 strings of the snapshot.
 * Environment, proxy, shared flow and Space names are opaque strings: none is special.
 */

/** What a row is: an API proxy or a shared flow. */
export type MatrixRowKind = 'proxy' | 'sharedFlow';

/** One revision deployed in one environment. */
export interface MatrixDeployedRevision {
  revision: string;
  /** Absent when the API did not return it: the age is then unknown, never a default date (ADR 0004 section 5). */
  deployStartTime?: string;
}

/**
 * Why a cell is `unknown` rather than `absent`: `environment-not-collected` (the environment is configured but not in
 * the snapshot, its collection failed) or `inventory-incomplete` (a partial snapshot, ADR 0003 section 9: nothing
 * proves the absence).
 */
export type MatrixUnknownReason =
  | 'environment-not-collected'
  | 'inventory-incomplete';

/** One cell: the state of one proxy or shared flow in one environment. */
export type MatrixCell =
  | {
      environment: string;
      status: 'deployed';
      /** Every revision deployed there, lowest revision number first; two entries when two are deployed at once. */
      revisions: MatrixDeployedRevision[];
      /**
       * Shared flows and target servers named by the deployed revisions' metadata (sorted, de-duplicated). Present
       * only when the API filled the list for every deployed revision (ADR 0003, Consequences); absent means unknown,
       * not empty. Only for proxy rows.
       */
      sharedFlows?: string[];
      targetServers?: string[];
    }
  | { environment: string; status: 'absent' }
  | { environment: string; status: 'unknown'; reason: MatrixUnknownReason };

/**
 * The Spaces assignment of a proxy. Present on a proxy row only when `buildMatrix` was given an assignment.
 * `conflict` lists the Spaces that claim the proxy (the resolver assigns it to none, ADR 0004 section 3).
 */
export type MatrixSpaceAssignment =
  | { status: 'assigned'; space: string }
  | { status: 'unassigned' }
  | { status: 'conflict'; spaces: string[] };

/** One row: a proxy or a shared flow, with one cell per configured environment, in the configured order. */
export interface MatrixRow {
  kind: MatrixRowKind;
  name: string;
  /** False when a deployment names it but the inventory list does not (partial coverage, ADR 0003 section 9). */
  listed: boolean;
  cells: MatrixCell[];
  /**
   * Whether the row's revisions differ between environments. `yes`: more than one distinct revision is deployed
   * (across environments, or two in one), whatever the unknown cells hold. `unknown`: the deployed cells do not
   * differ but at least one cell is `unknown`, so "in sync" cannot be claimed. `no`: no differing revisions and
   * every cell is known (`deployed` or `absent`).
   */
  revisionSkew: 'yes' | 'no' | 'unknown';
  /** Names of the key value maps of proxy scope, never entries (ADR 0003 section 1). Proxy rows only. */
  proxyKeyValueMaps?: string[];
  /** Spaces assignment, proxy rows only, present when an assignment was given. */
  space?: MatrixSpaceAssignment;
}

/** What one collected environment holds besides deployments: names only, never values. */
export interface MatrixEnvironmentResources {
  targetServers: string[];
  flowHooks: FlowHook[];
  keyValueMaps: string[];
}

/** One column. `resources` is absent when the environment is not in the snapshot. */
export interface MatrixEnvironment {
  name: string;
  collected: boolean;
  resources?: MatrixEnvironmentResources;
}

/** The matrix served by the API. */
export interface Matrix {
  organization: string;
  collectedAt: string;
  /** Copied from the snapshot: with `partial` the rows may be missing proxies, never read the matrix as complete. */
  coverage: SnapshotCoverage;
  unlisted: string[];
  /**
   * Environments that exist and that the snapshot did not read, columns or not: their cells say nothing and
   * `revisionSkew` does not compare them. Sorted.
   */
  notCheckedEnvironments: string[];
  /** The columns, in the configured order; the cells of every row follow the same order. */
  environments: MatrixEnvironment[];
  organizationKeyValueMaps: string[];
  rows: MatrixRow[];
}

/**
 * The Spaces assignment `buildMatrix` takes: a structural subset of `SpacesResolution`, the output of the Spaces
 * resolver (`resolveSpaces`, `engine/spaces.ts`, LOT-009, ADR 0004 section 3), so that the resolver output is passed
 * as is. Mirrored here, not imported, so that the builder does not depend on the resolver; only `name`, `id`, `proxy`
 * and `spaces` are read. The builder never re-detects a conflict: the resolver is the single place for that.
 */
export interface MatrixSpacesInput {
  /** The Spaces and the proxies assigned to each (`ResolvedSpace`). */
  bySpace: ReadonlyArray<{
    id: string;
    proxies: ReadonlyArray<{ name: string }>;
  }>;
  /** Proxies claimed by several Spaces, assigned to none (`SpaceConflict`). */
  conflicts?: ReadonlyArray<{
    proxy: string;
    spaces: readonly string[];
  }>;
}
