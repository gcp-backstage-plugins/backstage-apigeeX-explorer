/** One line per proxy; what it stands on opens under it. Cards on a narrow screen. */
import { Button, Text } from '@backstage/ui';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { CSSProperties, Fragment, useEffect, useState } from 'react';
import {
  figures,
  lineOf,
  say,
  standsOn,
  STATES,
  summary,
  UsageProxy,
} from './usageModel';

const NARROW = '(max-width: 700px)';

function useNarrow(): boolean {
  const matches = () => window.matchMedia?.(NARROW).matches ?? false;
  const [narrow, setNarrow] = useState(matches);
  useEffect(() => {
    const media = window.matchMedia?.(NARROW);
    if (!media) return undefined;
    const change = () => setNarrow(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return narrow;
}

const wrap: CSSProperties = { overflowWrap: 'anywhere' };
const cell: CSSProperties = {
  ...wrap,
  textAlign: 'left',
  verticalAlign: 'top',
  padding: '6px 8px',
  borderTop: '1px solid var(--bui-border-2)',
};
const COLUMNS = [
  'Proxy',
  'Unused in',
  'Last call known',
  'No calls through',
  'Period',
  'State',
];

function Details(props: { proxy: UsageProxy; answer: UsageResponse }) {
  const { proxy, answer } = props;
  return (
    <div style={wrap}>
      {summary(proxy) ? <Text as="p">{summary(proxy)}</Text> : null}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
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
    </div>
  );
}

export function UsageTable(props: {
  proxies: UsageProxy[];
  answer: UsageResponse;
}) {
  const { proxies, answer } = props;
  const narrow = useNarrow();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) =>
    setOpen(current => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const rows = proxies.map(proxy => {
    const line = lineOf(proxy, answer.rules);
    const values = [
      line.unusedIn || '—',
      line.lastCall,
      line.through ?? '—',
      line.period ?? '—',
      STATES[line.state],
    ];
    const name = (
      <Button
        size="small"
        variant="tertiary"
        aria-expanded={open.has(proxy.name)}
        onPress={() => toggle(proxy.name)}
        style={{ ...wrap, height: 'auto', whiteSpace: 'normal' }}
      >
        {open.has(proxy.name) ? '▾' : '▸'} {proxy.name}
      </Button>
    );
    return { proxy, name, values };
  });
  if (narrow) {
    return (
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rows.map(({ proxy, name, values }) => (
          <li
            key={proxy.name}
            style={{
              borderTop: '1px solid var(--bui-border-2)',
              padding: '8px 0',
            }}
          >
            {name}
            <dl style={{ margin: 0 }}>
              {values.map((value, i) => (
                <div
                  key={COLUMNS[i + 1]}
                  style={{ display: 'flex', gap: 8, ...wrap }}
                >
                  <dt style={{ flex: '0 0 9rem' }}>
                    <Text color="secondary">{COLUMNS[i + 1]}</Text>
                  </dt>
                  <dd style={{ margin: 0, minWidth: 0 }}>
                    <Text>{value}</Text>
                  </dd>
                </div>
              ))}
            </dl>
            {open.has(proxy.name) ? (
              <Details proxy={proxy} answer={answer} />
            ) : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table
      aria-label="Proxies and their traffic"
      style={{ borderCollapse: 'collapse', width: '100%' }}
    >
      <thead>
        <tr>
          {COLUMNS.map(column => (
            <th key={column} scope="col" style={cell}>
              <Text weight="bold">{column}</Text>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ proxy, name, values }) => (
          <Fragment key={proxy.name}>
            <tr>
              <th scope="row" style={cell}>
                {name}
              </th>
              {values.map((value, i) => (
                <td key={COLUMNS[i + 1]} style={cell}>
                  <Text>{value}</Text>
                </td>
              ))}
            </tr>
            {open.has(proxy.name) ? (
              <tr>
                <td colSpan={COLUMNS.length} style={cell}>
                  <Details proxy={proxy} answer={answer} />
                </td>
              </tr>
            ) : null}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
