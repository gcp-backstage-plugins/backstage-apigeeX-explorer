/** The matrix of a Space: what to know before reading it, search and filters over every row, a page of rows. */
import {
  Alert,
  Button,
  Flex,
  Link,
  SearchField,
  Select,
  Text,
} from '@backstage/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '@backstage/core-plugin-api';
import { apigeeExplorerApiRef } from '../api';
import { Owner, useLinkTemplates } from './ActionLinks';
import { caveatsOf, DataWarnings } from './DataWarnings';
import { DriftPanel } from './Drift/DriftPanel';
import { UnplacedCount } from './Drift/UnplacedDrift';
import { minute } from './format';
import { allFindings, LoadedSpace } from './loadSpace';
import { useLoad } from './useLoad';
import { UsagePanel } from './Usage/UsagePanel';
import { useSpaceUsage } from './Usage/useSpaceUsage';
import { badge } from './Usage/usageModel';
import {
  driftMarks,
  filterRows,
  KindFilter,
  oldDeployments,
  PAGE_ROWS,
  rowKey,
  ShowFilter,
} from './matrixModel';
import { MatrixTable } from './MatrixTable';
import { Notices } from './Notices';
import { Resources } from './Resources';
import { Restriction } from './Restriction';

const HOW_TO_DRIFT =
  'https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/blob/HEAD/HOW_TO_INTEGRATE.md';

const SHOW: Array<{ id: ShowFilter; label: string }> = [
  { id: 'all', label: 'All rows' },
  { id: 'deviation', label: 'With a deviation' },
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
  const api = useApi(apigeeExplorerApiRef);
  const templates = useLinkTemplates();
  // Read after the matrix: a slow comparison never holds it back.
  const readDrift = useCallback(
    async () =>
      answer.drift
        ? allFindings(api, answer.space!.id, answer.organization)
        : undefined,
    [api, answer],
  );
  const differences = useLoad(readDrift);
  // While the differences are read again after a refresh, the last ones stay in place.
  const [last, setLast] = useState(differences.data);
  useEffect(() => {
    if (differences.data) setLast(differences.data);
  }, [differences.data]);
  const drift = differences.loading ? last : differences.data;
  const matrix = answer.matrix!;
  const space = answer.space!;
  const usage = useSpaceUsage(space.id, answer.organization, answer.revision);
  const traffic = useMemo(
    () =>
      new Map(
        (usage.data?.status === 'ok' ? usage.data.proxies : []).flatMap(p =>
          p.environments.map(
            v =>
              [
                `proxy/${p.name}\n${v.environment}`,
                badge(p, v, usage.data!.rules),
              ] as const,
          ),
        ),
      ),
    [usage.data],
  );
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
  const marks = useMemo(
    () =>
      answer.drift
        ? driftMarks(answer.drift, drift?.findings ?? [])
        : undefined,
    [answer, drift],
  );
  // Deviations first; the order of the answer is kept otherwise.
  const rows = useMemo(() => {
    const deviating = marks?.deviating ?? new Set<string>();
    const rank = (row: (typeof matrix.rows)[number]) =>
      deviating.has(rowKey(row)) ? 0 : 1;
    return filterRows(matrix.rows, allowed, filter, deviating).sort(
      (a, b) => rank(a) - rank(b),
    );
  }, [matrix, allowed, filter, marks]);
  const shown = rows.slice(first, first + PAGE_ROWS);
  return (
    <Flex direction="column" gap="3">
      <Flex direction="column" gap="1">
        <Text as="h2" variant="title-small" weight="bold">
          {title}
        </Text>
        <Text color="secondary" style={{ overflowWrap: 'anywhere' }}>
          Organisation {answer.organization}
          {answer.freshness?.collectedAt
            ? ` · Data from ${minute(answer.freshness.collectedAt)}`
            : ''}
        </Text>
        {space.owner ? <Owner owner={space.owner} /> : null}
      </Flex>
      <DataWarnings answer={answer} />
      {answer.drift ? (
        <>
          <a href="#apigee-matrix" style={{ textDecoration: 'underline' }}>
            Go to the matrix
          </a>
          <UnplacedCount
            key={answer.revision}
            organization={answer.organization}
          />
          {differences.loading ? (
            <div role="status">
              <Text>Reading the differences</Text>
            </div>
          ) : null}
        </>
      ) : null}
      {drift ? <DriftPanel answer={drift} /> : null}
      {differences.error ? (
        <section aria-label="Drift">
          <Alert
            status="danger"
            icon
            title="The differences could not be read"
            description="Nothing can be concluded about what differs from the desired state."
          />
        </section>
      ) : null}
      {answer.drift ? null : (
        <Text as="p" color="secondary">
          No comparison with your infrastructure code:{' '}
          <Link href={HOW_TO_DRIFT} target="_blank" rel="noreferrer">
            declare a desired state
          </Link>
          .
        </Text>
      )}
      <Restriction answer={answer} />
      <Notices answer={answer} unassigned={unassigned} ignored={ignored} />
      <div id="apigee-matrix" tabIndex={-1}>
        <Flex direction="column" gap="3">
          {matrix.rows.length === 0 ? (
            <Text as="p">
              No proxy is in this Space. A proxy is placed here by spaces.json
              (its name or a pattern), or by the annotation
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
                    o =>
                      (o.id !== 'outside' || answer.environmentRestriction) &&
                      (o.id !== 'deviation' || marks),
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
                  drift={marks}
                  organization={answer.organization}
                  links={templates}
                  traffic={traffic}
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
                    {`Rows ${first + 1}–${first + shown.length} of ${
                      rows.length
                    }`}
                  </Text>
                </Flex>
              ) : null}
            </>
          )}
        </Flex>
      </div>
      <UsagePanel usage={usage} />
      <Resources environments={matrix.environments} />
    </Flex>
  );
}
