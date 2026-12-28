/** The differences that belong to no Space: listed on the page of the plugin, counted on the page of a Space. */
import { useApi } from '@backstage/core-plugin-api';
import { Flex, Text } from '@backstage/ui';
import type { DriftUnplacedResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback, useContext, useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { apigeeExplorerApiRef } from '../../api';
import { PagePath } from '../pagePath';
import { useLoad } from '../useLoad';
import { DriftEntries, PAGE, Pager } from './DriftList';
import { DriftBanner, notCompared, REASON_TEXT } from './labels';

const isOff = (answer: DriftUnplacedResponse) =>
  answer.status === 'not-configured';

/** How many deviate, or why none can be counted. */
function summaryOf(answer: DriftUnplacedResponse): string {
  const { counts, reasons } = answer;
  if (!counts || notCompared(answer)) {
    return 'Not checked: no deviation can be counted.';
  }
  const n = counts.deviations;
  const belong = `${n} ${
    n === 1 ? 'deviation belongs' : 'deviations belong'
  } to no Space`;
  if (answer.allClear) {
    return 'Everything that belongs to no Space matches what is declared.';
  }
  return reasons.some(r => r !== 'deviations')
    ? `${belong}; not everything was checked.`
    : `${belong}.`;
}

export function UnplacedDrift({ organization }: { organization?: string }) {
  const api = useApi(apigeeExplorerApiRef);
  const [first, setFirst] = useState(0);
  const read = useCallback(
    () => api.getUnplacedDrift({ organization, limit: PAGE, offset: first }),
    [api, organization, first],
  );
  const loaded = useLoad(read);
  // The page shown stays while the next one is read: its buttons, and the focus on them, stay with it.
  const [kept, setKept] = useState<DriftUnplacedResponse>();
  useEffect(() => {
    if (loaded.data) setKept(loaded.data);
  }, [loaded.data]);
  const { error } = loaded;
  const data = loaded.data ?? (loaded.loading ? kept : undefined);
  if (data && isOff(data)) return null;
  // What the count above says already is not said twice.
  const explained = data?.reasons.filter(r => r !== 'deviations') ?? [];
  // The findings in sync are the last of the answer: the pages stop before them.
  const listed = data?.counts
    ? data.counts.deviations + data.counts.unknown + data.counts.excluded
    : 0;
  return (
    <section aria-label="Differences in no Space">
      <Flex direction="column" gap="2">
        <Text as="h2" variant="title-x-small" weight="bold">
          Differences in no Space
        </Text>
        {error ? (
          <Text as="p">
            The differences that belong to no Space could not be read.
          </Text>
        ) : null}
        {loaded.loading ? (
          <div role="status">
            <Text>Reading the differences of no Space</Text>
          </div>
        ) : null}
        {data ? (
          <>
            <DriftBanner deviations={data.deviations} />
            <Text as="p">{summaryOf(data)}</Text>
            {!data.allClear && explained.length ? (
              <ul>
                {explained.map(reason => (
                  <li key={reason}>
                    <Text>{REASON_TEXT[reason]}</Text>
                  </li>
                ))}
              </ul>
            ) : null}
            <DriftEntries
              entries={data.findings
                .filter(f => f.kind !== 'in-sync')
                .map(finding => ({
                  finding,
                  environments: [finding.environment ?? 'the organisation'],
                  shared: false,
                }))}
            />
            <Pager first={first} total={listed} onFirst={setFirst} />
          </>
        ) : null}
      </Flex>
    </section>
  );
}

/** One line on the page of a Space: how many differences no Space holds, and where they are. */
export function UnplacedCount({ organization }: { organization?: string }) {
  const api = useApi(apigeeExplorerApiRef);
  const read = useCallback(
    () => api.getUnplacedDrift({ organization, limit: 1 }),
    [api, organization],
  );
  const { data, error } = useLoad(read);
  const page = useContext(PagePath);
  if ((!data && !error) || (data && isOff(data))) return null;
  const n = data?.counts?.deviations ?? 0;
  const checked =
    data?.counts &&
    !notCompared(data) &&
    data.reasons.every(r => r === 'deviations');
  let line = `${n} ${
    n === 1 ? 'deviation belongs' : 'deviations belong'
  } to no Space.`;
  if (!checked) {
    line = n
      ? `${line} Differences of no Space: not all checked.`
      : 'Differences of no Space: not all checked.';
  }
  return (
    <Text as="p">
      {line}{' '}
      {page ? (
        <RouterLink
          style={{ textDecoration: 'underline' }}
          to={{
            pathname: page,
            search: organization
              ? `?organization=${encodeURIComponent(organization)}`
              : '',
          }}
        >
          See them
        </RouterLink>
      ) : null}
    </Text>
  );
}
