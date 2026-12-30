/** The traffic of the proxies of a Space, and those a dormancy rule names: each with what it stands on. */
import { Button, Flex, Select, Text } from '@backstage/ui';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PAGE, Pager } from '../Drift/DriftList';
import { minute } from '../format';
import { LoadError } from '../LoadError';
import {
  csv,
  lastCall,
  namedOf,
  SEVERITIES,
  Severity,
  stateOf,
  UsageProxy,
} from './usageModel';
import { NOTHING } from './words';
import type { SpaceUsage } from './useSpaceUsage';
import { UsageTable } from './UsageTable';

/** The choice of the list, in the address: a link gives the same list. */
const PARAM = 'traffic';

const list = { listStyle: 'none', margin: 0, padding: 0 } as const;

function environmentLine(e: UsageResponse['environments'][number]): string {
  if (e.status === 'not-read') return `${e.environment}: not read yet.`;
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

function save(text: string, demo?: boolean) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = demo
    ? 'apigee-proxy-traffic-demo-invented.csv'
    : 'apigee-proxy-traffic.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function UsagePanel({
  usage,
}: {
  usage: SpaceUsage & { reload: () => void };
}) {
  const { phase, data, error, former, reload } = usage;
  // Off, the page is as it was.
  if (phase === 'off' || phase === 'unknown') return null;
  return (
    <section aria-label="Traffic and unused proxies">
      <Flex direction="column" gap="2">
        <Text as="h3" variant="title-x-small" weight="bold">
          Traffic and unused proxies
        </Text>
        {phase === 'reading' ? (
          <div role="status">
            <Text>Reading the traffic…</Text>
          </div>
        ) : null}
        {former ? (
          <div role="status">
            <Text>
              {error
                ? 'What is shown here is of the data read before: it could not be read again.'
                : 'What is shown here is of the data read before; it is being read again.'}
            </Text>
          </div>
        ) : null}
        {error ? <LoadError error={error} onRetry={reload} /> : null}
        {data && data.status !== 'ok' && data.status !== 'disabled' ? (
          <Text as="p">{NOTHING[data.status]}</Text>
        ) : null}
        {data?.status === 'ok' ? (
          <Usage answer={data} complete={phase === 'done'} />
        ) : null}
      </Flex>
    </section>
  );
}

const byLastCall = (a: UsageProxy, b: UsageProxy) =>
  lastCall(a).localeCompare(lastCall(b)) || a.name.localeCompare(b.name);

function Usage(props: { answer: UsageResponse; complete: boolean }) {
  const { answer, complete } = props;
  const [params, setParams] = useSearchParams();
  const [first, setFirst] = useState(0);
  const states = answer.proxies.map(stateOf);
  const count = (state: string) => states.filter(s => s === state).length;
  const candidates = count('candidate');
  const partly = count('partly');
  const notTold = count('not-told');
  const offered = SEVERITIES.filter(s =>
    answer.rules.some(r => r.severity === s),
  );
  const options = [
    { id: 'unused', label: 'Candidates and partly unused' },
    ...offered.map(s => ({
      id: `named-${s}`,
      label: `Named by a rule, ${s} and above`,
    })),
    { id: 'not-told', label: 'Not told' },
    { id: 'all', label: 'All proxies' },
  ];
  let fallback = 'all';
  if (candidates + partly) fallback = 'unused';
  else if (notTold) fallback = 'not-told';
  const asked = params.get(PARAM);
  const show = options.some(o => o.id === asked) ? asked! : fallback;
  let listed = answer.proxies;
  if (show === 'unused') {
    listed = answer.proxies
      .filter((_, i) => states[i] === 'candidate' || states[i] === 'partly')
      .sort(byLastCall);
  } else if (show === 'not-told') {
    listed = answer.proxies.filter((_, i) => states[i] === 'not-told');
  } else if (show !== 'all') {
    listed = namedOf(answer.proxies, show.slice('named-'.length) as Severity);
  }
  const from = first < listed.length ? first : 0;
  const trouble =
    answer.silencedBy.length > 0 ||
    answer.environments.some(e => e.status !== 'ok' || !e.from) ||
    answer.proxies.some(p =>
      p.environments.some(e => e.reason === 'usage-run-stale'),
    );
  return (
    <>
      <Text as="p">
        A call is {answer.traffic.replace(/^E/, 'e')} A candidate has no call
        everywhere it is deployed: check before you decide anything, it is not
        an order to delete.
      </Text>
      <details open={trouble}>
        <summary>
          <Text>What was read, and when</Text>
        </summary>
        <ul style={list}>
          {answer.environments.map(e => (
            <li key={e.environment} style={{ overflowWrap: 'anywhere' }}>
              <Text>{environmentLine(e)}</Text>
            </li>
          ))}
        </ul>
        {answer.inventoryReadAt ? (
          <Text as="p">
            Inventory read {minute(answer.inventoryReadAt)}. A call may show a
            day late: {Math.max(...answer.windows)} days is the longest period
            looked at.
          </Text>
        ) : null}
      </details>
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
      {complete ? null : (
        <div role="status">
          <Text as="p">
            Reading the traffic… {answer.proxies.length} of {answer.page.total}{' '}
            proxies read: the counts, the order and the list are not complete
            yet.
          </Text>
        </div>
      )}
      <Text as="p" weight="bold">
        {answer.rules.length
          ? `Of ${answer.proxies.length} proxies: ${candidates} ${
              candidates === 1 ? 'candidate' : 'candidates'
            }, ${partly} partly unused, ${notTold} not told.`
          : 'No dormancy rule is configured: nothing is called unused.'}
      </Text>
      <Flex gap="3" align="end" style={{ flexWrap: 'wrap' }}>
        <Select
          style={{ flex: '1 1 14rem', minWidth: 0 }}
          label="Show"
          value={show}
          onChange={key => {
            setParams(
              current => {
                const next = new URLSearchParams(current);
                next.set(PARAM, String(key));
                return next;
              },
              { replace: true },
            );
            setFirst(0);
          }}
          options={options}
        />
        {listed.length ? (
          <Button
            variant="secondary"
            isDisabled={!complete}
            onPress={() =>
              save(
                csv(
                  listed,
                  answer.windows,
                  answer.rules,
                  answer.inventoryReadAt,
                  answer.demo,
                ),
                answer.demo,
              )
            }
          >
            Download these {listed.length} as CSV
          </Button>
        ) : null}
      </Flex>
      {listed.length ? (
        <UsageTable proxies={listed.slice(from, from + PAGE)} answer={answer} />
      ) : (
        <Text as="p">No proxy in this list.</Text>
      )}
      <Pager
        first={from}
        total={listed.length}
        onFirst={setFirst}
        what="proxies"
      />
    </>
  );
}
