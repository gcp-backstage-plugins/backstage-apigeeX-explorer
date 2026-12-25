/**
 * What the routes serve of one organisation, derived from the stored snapshot and the two Spaces sources: the
 * resolution of the Spaces, the matrix, the accepted annotation claims and the environment restrictions. It is computed
 * once per change of the stored row or of a source, and kept: a request only reads, filters and pages it.
 */
import {
  AnnotationClaimsReport,
  buildMatrix,
  checkAllowedEnvironments,
  checkAnnotationClaims,
  EnvironmentRestrictionReport,
  Matrix,
  MatrixRow,
  ObservedSnapshot,
  OrganizationConfig,
  resolveSpaces,
  SpaceDefinition,
  SpacesDocument,
  SpacesResolution,
  SpaceSummary,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createHash } from 'crypto';
import type { OrganizationAnnotations } from '../sources/catalogAnnotations';
import type { SnapshotStore, StoredInventory } from '../store/snapshotStore';

export const NO_SPACES: SpacesDocument = { schemaVersion: '1.0', spaces: [] };

const byText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};
export const sortedNames = (values: Iterable<string>) =>
  [...new Set(values)].sort(byText);
export const key = (id: string) => id.toLowerCase();

export type StoredSnapshot = StoredInventory & { snapshot: ObservedSnapshot };

/** The matrix columns: the configured environments, or with `all` every environment the collection knows of. */
export function columnsOf(
  organization: OrganizationConfig,
  stored: StoredSnapshot,
): string[] {
  if (organization.environments !== 'all') return organization.environments;
  const { snapshot } = stored;
  return sortedNames([
    ...snapshot.environments.map(e => e.environment),
    ...(snapshot.notCheckedEnvironments ?? []),
    ...stored.failedEnvironments.map(f => f.environment),
  ]);
}

export interface SpaceView {
  summary: SpaceSummary;
  /** The proxy rows of the Space, then those of the shared flows their revisions name. */
  rows: MatrixRow[];
}

export interface OrganizationView {
  /** A digest of what the view is derived from: the same on every instance that read the same. */
  revision: string;
  stored: StoredSnapshot;
  columns: string[];
  document: SpacesDocument;
  resolution: SpacesResolution;
  matrix: Matrix;
  proxyRows: Map<string, MatrixRow>;
  claims: AnnotationClaimsReport;
  restriction: EnvironmentRestrictionReport;
  /** By lowercased id, in the order of the ids. */
  spaces: Map<string, SpaceView>;
}

/** What a view holds before the cache names its revision. */
export type DerivedView = Omit<OrganizationView, 'revision'>;

export function buildView(options: {
  organization: OrganizationConfig;
  stored: StoredSnapshot;
  document: SpacesDocument;
  annotations: OrganizationAnnotations | undefined;
  /** `apigeeExplorer.annotations.lifecycleExceptions`. */
  lifecycleExceptions: boolean;
}): DerivedView {
  const { organization, stored, document, annotations } = options;
  const { snapshot } = stored;
  const columns = columnsOf(organization, stored);
  // Listed and unlisted names, and those only a stale environment still holds: the matrix shows as unassigned any
  // name the resolver never saw.
  const names = sortedNames([
    ...snapshot.proxies.map(p => p.name),
    ...snapshot.unlisted,
    ...[
      ...snapshot.deployments,
      ...stored.staleEnvironments.flatMap(e => e.deployments),
    ]
      .filter(d => d.kind === 'proxy')
      .map(d => d.name),
  ]);
  const claimed = annotations?.spaces ?? [];
  const resolution = resolveSpaces(document, names, claimed);
  const matrix = buildMatrix(snapshot, columns, resolution);
  const claims = checkAnnotationClaims(
    resolution,
    claimed,
    annotations?.lifecycleExceptionClaims ?? [],
    { lifecycleExceptions: options.lifecycleExceptions },
  );
  // Every environment the collection has a name for, not only the columns: one that only a deployment or a failed
  // read names is not a typo. One the organisation has and nothing names is still reported unknown.
  const restriction = checkAllowedEnvironments(document, resolution, snapshot, {
    knownEnvironments: sortedNames([
      ...columns,
      ...(snapshot.notCheckedEnvironments ?? []),
      ...snapshot.environments.map(e => e.environment),
      ...stored.failedEnvironments.map(f => f.environment),
    ]),
  });

  const proxyRows = new Map<string, MatrixRow>();
  const flowRows = new Map<string, MatrixRow>();
  for (const row of matrix.rows) {
    (row.kind === 'proxy' ? proxyRows : flowRows).set(row.name, row);
  }

  const declared = new Map<string, SpaceDefinition>(
    document.spaces.map(s => [key(s.id), s]),
  );
  const resolved = new Map(resolution.bySpace.map(s => [key(s.id), s]));
  // An annotated Space that no proxy is placed in still has its page.
  const ids = sortedNames([
    ...resolved.keys(),
    ...claimed.map(c => key(c.space)),
  ]);
  const conflictCounts = new Map<string, number>();
  for (const conflict of resolution.conflicts) {
    for (const id of conflict.spaces) {
      conflictCounts.set(key(id), (conflictCounts.get(key(id)) ?? 0) + 1);
    }
  }
  const outside = new Map<string, number>();
  for (const finding of restriction.findings) {
    outside.set(key(finding.space), (outside.get(key(finding.space)) ?? 0) + 1);
  }

  const spaces = new Map<string, SpaceView>();
  for (const id of ids) {
    const space = resolved.get(id);
    const definition = declared.get(id);
    const proxies = (space?.proxies ?? []).flatMap(
      p => proxyRows.get(p.name) ?? [],
    );
    const flows = sortedNames(
      proxies.flatMap(row =>
        row.cells.flatMap(cell =>
          cell.status === 'deployed' ? cell.sharedFlows ?? [] : [],
        ),
      ),
    ).flatMap(name => flowRows.get(name) ?? []);
    const summary: SpaceSummary = {
      id: space?.id ?? id,
      declared: Boolean(definition),
      title: definition?.title,
      description: definition?.description,
      owner: definition?.owner,
      domain: definition?.domain,
      allowedEnvironments: definition?.allowedEnvironments,
      proxyCount: proxies.length,
      conflictCount: conflictCounts.get(id) ?? 0,
      outsideAllowedCount: definition?.allowedEnvironments
        ? outside.get(id) ?? 0
        : undefined,
    };
    spaces.set(id, { summary, rows: [...proxies, ...flows] });
  }

  return {
    stored,
    columns,
    document,
    resolution,
    matrix,
    proxyRows,
    claims,
    restriction,
    spaces,
  };
}

/** Keeps the view of each organisation while neither its stored row nor a source changed. */
export class ViewCache {
  private readonly views = new Map<
    string,
    {
      version: string;
      document: SpacesDocument;
      annotations: unknown;
      view: Promise<OrganizationView | undefined>;
    }
  >();

  constructor(private readonly lifecycleExceptions: boolean) {}

  async get(
    store: SnapshotStore,
    organization: OrganizationConfig,
    document: SpacesDocument,
    annotations: OrganizationAnnotations | undefined,
  ): Promise<OrganizationView | undefined> {
    const { name } = organization;
    const version = await store.version(name);
    if (version === undefined) return undefined;
    const kept = this.views.get(name);
    if (
      kept &&
      kept.version === version &&
      kept.document === document &&
      kept.annotations === annotations
    ) {
      return kept.view;
    }
    const view = store.getStored(name).then(({ snapshot, ...rest }) => {
      if (!snapshot) return undefined;
      // The version of the content read, which a write may have changed since it was asked: two instances never
      // give one revision to two contents.
      const revision = createHash('sha256')
        .update(JSON.stringify([rest.version, document, annotations ?? null]))
        .digest('hex')
        .slice(0, 16);
      return {
        revision,
        ...buildView({
          organization,
          stored: { snapshot, ...rest },
          document,
          annotations,
          lifecycleExceptions: this.lifecycleExceptions,
        }),
      };
    });
    const entry = { version, document, annotations, view };
    this.views.set(name, entry);
    // A failed read is not kept.
    view.catch(() => {
      if (this.views.get(name) === entry) this.views.delete(name);
    });
    return view;
  }
}
