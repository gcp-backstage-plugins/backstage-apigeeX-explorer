/** What the table shows, derived from the answer of the API: no I/O. */
import type {
  SpaceDriftResponse,
  SpaceMatrixResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

export type MatrixData = NonNullable<SpaceMatrixResponse['matrix']>;
export type Row = MatrixData['rows'][number];
export type Cell = Row['cells'][number];

export const PAGE_ROWS = 50;

export type ShowFilter =
  | 'all'
  | 'deviation'
  | 'outside'
  | 'skew'
  | 'absent'
  | 'unread';
export type KindFilter = 'all' | 'proxy' | 'sharedFlow';

export const rowKey = (row: Row) => `${row.kind}/${row.name}`;

/**
 * Whether a proxy of the Space is deployed where the Space may not (the rule of `checkAllowedEnvironments`: names
 * compared exactly). Worked out here for every cell: the findings an answer lists are bounded.
 */
export const isOutside = (
  allowed: string[] | undefined,
  row: Row,
  cell: Cell,
) =>
  allowed !== undefined &&
  row.kind === 'proxy' &&
  cell.status === 'deployed' &&
  !allowed.includes(cell.environment);

/** What the last successful read of a stale environment held, by row and environment. */
export function oldDeployments(answer: SpaceMatrixResponse) {
  const old = new Map<string, { collectedAt: string; revisions: string[] }>();
  for (const d of answer.staleDeployments) {
    const key = `${d.kind}/${d.name}\n${d.environment}`;
    const entry = old.get(key) ?? {
      collectedAt: d.collectedAt,
      revisions: [],
    };
    entry.revisions.push(d.revision);
    old.set(key, entry);
  }
  return old;
}

export function filterRows(
  rows: Row[],
  allowed: string[] | undefined,
  filter: { search: string; show: ShowFilter; kind: KindFilter },
  /** The rows with a deviation, by `rowKey`. */
  deviating: ReadonlySet<string> = new Set(),
): Row[] {
  const search = filter.search.trim().toLowerCase();
  const matches: Record<ShowFilter, (row: Row) => boolean> = {
    all: () => true,
    deviation: row => deviating.has(rowKey(row)),
    outside: row => row.cells.some(cell => isOutside(allowed, row, cell)),
    skew: row => row.revisionSkew === 'yes',
    absent: row => row.cells.some(cell => cell.status === 'absent'),
    unread: row => row.cells.some(cell => cell.status === 'unknown'),
  };
  return rows.filter(
    row =>
      (filter.kind === 'all' || row.kind === filter.kind) &&
      row.name.toLowerCase().includes(search) &&
      matches[filter.show](row),
  );
}

/** What the drift says of each cell, and of each row as a whole. */
export function driftMarks(
  drift: SpaceMatrixResponse['drift'],
  findings: SpaceDriftResponse['findings'],
) {
  const cells = new Map(
    (drift?.status === 'ok' ? drift.cells : []).map(c => [
      `${c.kind}/${c.name}\n${c.environment}`,
      c.finding,
    ]),
  );
  const deviating = new Set<string>();
  const unknown = new Set<string>();
  const mark = (row: string, kind: string) => {
    if (kind === 'unknown') unknown.add(row);
    else if (kind !== 'in-sync' && kind !== 'excluded') deviating.add(row);
  };
  for (const [cell, kind] of cells) mark(cell.split('\n')[0], kind);
  // A difference the matrix has no cell for, a key value map of a proxy, still marks its row.
  for (const f of drift?.status === 'ok' ? findings : []) {
    if (f.resourceType === 'keyValueMap' && f.scope === 'proxy') {
      mark(`proxy/${f.name.slice(0, f.name.indexOf('/'))}`, f.kind);
    }
  }
  const reasons = new Map<string, string>(
    (drift?.cells ?? []).flatMap(c =>
      c.reason
        ? [[`${c.kind}/${c.name}\n${c.environment}`, c.reason] as const]
        : [],
    ),
  );
  return { cells, reasons, deviating, unknown };
}
