/** The traffic of the proxies of a Space, and those a dormancy rule names: each with what it stands on. */
import { useApi } from '@backstage/core-plugin-api';
import { Flex, Select, Skeleton, Text } from '@backstage/ui';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback, useState } from 'react';
import { apigeeExplorerApiRef } from '../../api';
import { PAGE, Pager } from '../Drift/DriftList';
import { minute } from '../format';
import { LoadError } from '../LoadError';
import { useLoad } from '../useLoad';
import {
  namedOf,
  csv,
  summary,
  figures,
  isNamed,
  say,
  SEVERITIES,
  Severity,
  standsOn,
} from './usageModel';

const NOTHING: Record<string, string> = {
  'not-configured': 'The traffic is not read: no organisation is configured.',
  unavailable: 'The traffic cannot be read: nothing can be concluded.',
  collecting:
    'The inventory is not collected yet: nothing can be concluded from the traffic.',
};

const list = { listStyle: 'none', margin: 0, padding: 0 } as const;

function environmentLine(e: UsageResponse['environments'][number]): string {
  if (e.status === 'not-read') return `${e.environment}: not read yet.`;
  // The reasons are listed below, with everything else that silences a verdict.
  if (e.status === 'failed') return `${e.environment}: not read.`;
  if (e.status === 'partial') {
    return `${e.environment}: not read whole, nothing is concluded.`;
  }
  return e.from
    ? `${e.environment}: read ${minute(e.readAt!)}, days covered ${e.from} to ${
        e.to
      } (${e.days}).`
    : `${e.environment}: read, but no day can be relied on (no call seen lately).`;
}

const BATCH = 200;

/** Every proxy of the Space with its verdicts: the matrix and the panel read the same answer. */
export function useSpaceUsage(spaceId: string, organization?: string) {
  const api = useApi(apigeeExplorerApiRef);
  const read = useCallback(async () => {
    const first = await api.getSpaceUsage(spaceId, {
      organization,
      limit: BATCH,
    });
    const proxies = [...first.proxies];
    while (proxies.length < first.page.total) {
      const next = await api.getSpaceUsage(spaceId, {
        organization,
        limit: BATCH,
        offset: proxies.length,
      });
      // Half a list would read as a whole one.
      if (!next.proxies.length) throw new Error('The list changed: retry');
      proxies.push(...next.proxies);
    }
    return { ...first, proxies };
  }, [api, spaceId, organization]);
  return useLoad(read);
}

export function UsagePanel({
  usage,
}: {
  usage: ReturnType<typeof useSpaceUsage>;
}) {
  const { loading, data, error, reload } = usage;
  // Off, the page is as it was.
  if (data?.status === 'disabled') return null;
  return (
    <section aria-label="Traffic and unused proxies">
      <Flex direction="column" gap="2">
        <Text as="h3" variant="title-x-small" weight="bold">
          Traffic and unused proxies
        </Text>
        {loading ? <Skeleton width="100%" height={24} /> : null}
        {error ? <LoadError error={error} onRetry={reload} /> : null}
        {data && data.status !== 'ok' ? (
          <Text as="p">{NOTHING[data.status]}</Text>
        ) : null}
        {data?.status === 'ok' ? <Usage answer={data} /> : null}
      </Flex>
    </section>
  );
}

function Usage({ answer }: { answer: UsageResponse }) {
  const all = namedOf(answer.proxies, 'info');
  const candidates = all.filter(p => p.candidate).length;
  const hidden = answer.proxies.filter(
    p => p.environments.some(isNamed) && !all.includes(p),
  ).length;
  const offered = SEVERITIES.filter(s =>
    answer.rules.some(r => r.severity === s),
  );
  const [show, setShow] = useState<Severity | 'all'>(
    all.length ? offered[0] : 'all',
  );
  const [first, setFirst] = useState(0);
  const listed =
    show === 'all' ? answer.proxies : namedOf(answer.proxies, show);
  const asked = Math.max(...answer.windows);
  return (
    <>
      <Text as="p">A call is {answer.traffic.replace(/^E/, 'e')}</Text>
      <ul style={list}>
        {answer.environments.map(e => (
          <li key={e.environment} style={{ overflowWrap: 'anywhere' }}>
            <Text>{environmentLine(e)}</Text>
          </li>
        ))}
      </ul>
      {answer.inventoryReadAt ? (
        <Text as="p">
          Inventory read {minute(answer.inventoryReadAt)}. A call may show a day
          late: {asked} days is the longest period looked at.
        </Text>
      ) : null}
      {answer.silencedBy.length ? (
        <>
          <Text as="p" weight="bold">
            Why some of it cannot be told
          </Text>
          <ul style={list}>
            {answer.silencedBy.map(x => (
              <li
                key={`${x.environment}/${x.reason}`}
                style={{ overflowWrap: 'anywhere' }}
              >
                <Text>
                  {x.environment ? `${x.environment}: ` : ''}
                  {x.reason}
                </Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {answer.undefinedExceptionClasses.length ? (
        <Text as="p">
          Exception classes that the configuration does not define, and that
          exempt nothing:{' '}
          {answer.undefinedExceptionClasses
            .map(c => `${c.class} (${c.proxy})`)
            .join(', ')}
          .
        </Text>
      ) : null}
      <Text as="p" weight="bold">
        {answer.rules.length
          ? `Of ${answer.proxies.length} proxies, ${
              candidates === 1
                ? '1 is a candidate to check (unused everywhere it is deployed)'
                : `${candidates} are candidates to check (unused everywhere they are deployed)`
            }; ${all.length - candidates} more ${
              all.length - candidates === 1 ? 'is' : 'are'
            } named by a rule in some environments only. A candidate is an invitation to check, not an order to delete.`
          : 'No dormancy rule is configured: nothing is called unused.'}
      </Text>
      {hidden ? (
        <Text as="p">
          {hidden === 1
            ? '1 proxy named by a rule is not listed: it cannot be told everywhere.'
            : `${hidden} proxies named by a rule are not listed: they cannot be told everywhere.`}
        </Text>
      ) : null}
      <Select
        label="Show"
        value={show}
        onChange={key => {
          setShow(key as Severity | 'all');
          setFirst(0);
        }}
        options={[
          ...offered.map(s => ({
            id: s,
            label: `Named by a rule, ${s} and above`,
          })),
          { id: 'all', label: 'All proxies' },
        ]}
      />
      {listed.length ? (
        // A plain anchor: the Link of the design system takes a data: address for a script and empties it.
        <a
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(
            csv(listed, answer.windows, answer.inventoryReadAt),
          )}`}
          download="apigee-proxy-traffic.csv"
          style={{ textDecoration: 'underline' }}
        >
          Download these {listed.length} as CSV
        </a>
      ) : null}
      <ul style={list}>
        {listed.slice(first, first + PAGE).map(proxy => (
          <li
            key={proxy.name}
            style={{ overflowWrap: 'anywhere', marginBottom: 12 }}
          >
            <Text as="h4" weight="bold">
              {proxy.name}
            </Text>
            <ul style={list}>
              {proxy.environments.map(verdict => (
                <li key={verdict.environment}>
                  <Text as="p">
                    <strong>{verdict.environment}</strong>:{' '}
                    {say(verdict, answer.rules)}
                  </Text>
                  {figures(verdict, answer.windows) ? (
                    <Text as="p" variant="body-small">
                      {figures(verdict, answer.windows)}
                    </Text>
                  ) : null}
                  {standsOn(verdict) ? (
                    <Text as="p" variant="body-small">
                      {standsOn(verdict)}
                    </Text>
                  ) : null}
                </li>
              ))}
            </ul>
            {summary(proxy) ? (
              <Text as="p" weight="bold">
                {summary(proxy)}
              </Text>
            ) : null}
          </li>
        ))}
      </ul>
      <Pager
        first={first}
        total={listed.length}
        onFirst={setFirst}
        what="proxies"
      />
    </>
  );
}
