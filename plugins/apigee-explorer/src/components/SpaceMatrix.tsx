/** The matrix of a Space: what to know before reading it, search and filters over every row, a page of rows. */
import { Button, Flex, SearchField, Select, Text } from '@backstage/ui';
import { useMemo, useState } from 'react';
import { caveatsOf, DataWarnings } from './DataWarnings';
import { minute } from './format';
import type { LoadedSpace } from './loadSpace';
import {
  filterRows,
  KindFilter,
  oldDeployments,
  PAGE_ROWS,
  ShowFilter,
} from './matrixModel';
import { MatrixTable } from './MatrixTable';
import { Notices } from './Notices';
import { Resources } from './Resources';
import { Restriction } from './Restriction';

const SHOW: Array<{ id: ShowFilter; label: string }> = [
  { id: 'all', label: 'All rows' },
  { id: 'outside', label: 'Outside allowed environments' },
  { id: 'skew', label: 'Revisions differ' },
  { id: 'absent', label: 'Absent somewhere' },
  { id: 'unread', label: 'Not read or unknown somewhere' },
];
const KINDS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'Proxies and shared flows' },
  { id: 'proxy', label: 'API proxies' },
  { id: 'sharedFlow', label: 'Shared flows' },
];
const field = { flex: '1 1 14rem', minWidth: 0 } as const;

export function SpaceMatrix({ loaded }: { loaded: LoadedSpace }) {
  const { answer, unassigned, ignored } = loaded;
  const matrix = answer.matrix!;
  const space = answer.space!;
  const title = space.title ?? space.id;
  const [filter, setFilter] = useState({
    search: '',
    show: 'all' as ShowFilter,
    kind: 'all' as KindFilter,
  });
  const [first, setFirst] = useState(0);
  const change = (next: Partial<typeof filter>) => {
    setFilter(current => ({ ...current, ...next }));
    setFirst(0);
  };
  const allowed = answer.environmentRestriction?.allowedEnvironments;
  const old = useMemo(() => oldDeployments(answer), [answer]);
  const rows = useMemo(
    () => filterRows(matrix.rows, allowed, filter),
    [matrix, allowed, filter],
  );
  const shown = rows.slice(first, first + PAGE_ROWS);
  return (
    <Flex direction="column" gap="3">
      <Flex direction="column" gap="1">
        <Text as="h2" variant="title-small" weight="bold">
          {title}
        </Text>
        <Text color="secondary" style={{ overflowWrap: 'anywhere' }}>
          {space.owner ? `Owner ${space.owner} · ` : ''}
          Organisation {answer.organization}
          {answer.freshness?.collectedAt
            ? ` · Data from ${minute(answer.freshness.collectedAt)}`
            : ''}
        </Text>
      </Flex>
      <DataWarnings answer={answer} />
      <Restriction answer={answer} />
      <Notices answer={answer} unassigned={unassigned} ignored={ignored} />
      {matrix.rows.length === 0 ? (
        <Text as="p">
          No proxy is in this Space. A proxy is placed here by spaces.json (its
          name or a pattern), or by the annotation
          apigee.googleapis.com/proxy-name of the System or of one of its
          members.
          {caveatsOf(answer).length
            ? ' With the data as it is (see above), this may not be the whole list.'
            : ''}
        </Text>
      ) : (
        <>
          <Flex gap="3" align="end" style={{ flexWrap: 'wrap' }}>
            <SearchField
              style={field}
              label="Search a name"
              value={filter.search}
              onChange={search => change({ search })}
            />
            <Select
              style={field}
              label="Show"
              value={filter.show}
              onChange={key => change({ show: key as ShowFilter })}
              options={SHOW.filter(
                o => o.id !== 'outside' || answer.environmentRestriction,
              )}
            />
            <Select
              style={field}
              label="Kind"
              value={filter.kind}
              onChange={key => change({ kind: key as KindFilter })}
              options={KINDS}
            />
          </Flex>
          <div role="status" aria-label="Rows">
            <Text>
              {rows.length} of {matrix.rows.length} rows
            </Text>
          </div>
          {rows.length === 0 ? (
            <Text as="p">No row matches.</Text>
          ) : (
            <MatrixTable
              label={`Proxies of ${title} by environment`}
              environments={matrix.environments}
              rows={shown}
              allowed={allowed}
              old={old}
            />
          )}
          {rows.length > PAGE_ROWS ? (
            <Flex gap="2" align="center" style={{ flexWrap: 'wrap' }}>
              <Button
                size="small"
                variant="secondary"
                isDisabled={first === 0}
                onPress={() => setFirst(first - PAGE_ROWS)}
              >
                Previous rows
              </Button>
              <Button
                size="small"
                variant="secondary"
                isDisabled={first + PAGE_ROWS >= rows.length}
                onPress={() => setFirst(first + PAGE_ROWS)}
              >
                Next rows
              </Button>
              <Text>
                {`Rows ${first + 1}–${first + shown.length} of ${rows.length}`}
              </Text>
            </Flex>
          ) : null}
        </>
      )}
      <Resources environments={matrix.environments} />
    </Flex>
  );
}
