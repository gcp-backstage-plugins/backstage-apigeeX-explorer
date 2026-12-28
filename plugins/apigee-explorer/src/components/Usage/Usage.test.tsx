/** What the page says of the traffic (#35): "unused" never without its day, and never an order. */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { apigeeExplorerApiRef } from '../../api';
import { fakeApi, usageAnswer } from '../../testData';
import { ProxyCard } from '../ProxyCard';
import { UsagePanel, useSpaceUsage } from './UsagePanel';
import {
  badge,
  csv,
  figures,
  namedOf,
  say,
  summary,
  Verdict,
} from './usageModel';

const rules = [{ id: 'dead', windowDays: 90, severity: 'high' as const }];
const verdict = (over: Partial<Verdict> = {}): Verdict => ({
  environment: 'prod',
  status: 'active',
  lastCallDate: '2026-11-29',
  dataCoverageDays: 90,
  through: '2026-11-29',
  from: '2026-09-01',
  to: '2026-11-29',
  readAt: '2026-11-30T06:00:00.000Z',
  windows: {
    '30': { requests: 1200, errors: 3 },
    '90': { requests: 3600, errors: 9 },
  },
  ...over,
});
const dead = verdict({
  status: 'dead',
  severity: 'high',
  lastCallDate: null,
  windows: { '90': { requests: 0, errors: 0 } },
});

const answer = usageAnswer({
  status: 'ok',
  rules,
  silencedBy: [{ environment: 'env-x', reason: 'not read by the inventory' }],
  environments: [
    {
      environment: 'prod',
      status: 'ok',
      readAt: '2026-11-30T06:00:00.000Z',
      from: '2026-09-01',
      to: '2026-11-29',
      days: 90,
    },
    {
      environment: 'dev',
      status: 'partial',
      days: 0,
      because: ['today was cut.'],
    },
  ],
  proxies: [
    {
      name: '=old-api',
      candidate: true,
      unusedIn: ['prod', 'dev'],
      usedIn: [],
      environments: [dead, verdict({ environment: 'dev' })],
    },
    {
      name: 'half-api',
      candidate: false,
      unusedIn: ['prod'],
      usedIn: [],
      environments: [
        dead,
        verdict({
          environment: 'dev',
          status: 'unknown',
          reason: 'partial-read',
          through: undefined,
          from: undefined,
          to: undefined,
          readAt: undefined,
          dataCoverageDays: 0,
          windows: {},
        }),
      ],
    },
    {
      name: 'busy-api',
      candidate: false,
      unusedIn: [],
      usedIn: ['prod'],
      environments: [verdict()],
    },
  ],
  page: { limit: 1000, offset: 0, total: 3 },
});

const Panel = () => <UsagePanel usage={useSpaceUsage('payments')} />;

async function panel(api = fakeApi({ getSpaceUsage: async () => answer })) {
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <Panel />
    </TestApiProvider>,
  );
  return screen.getByRole('region', { name: 'Traffic and unused proxies' });
}

describe('the words of a verdict', () => {
  it('never says unused without the day it holds through, and asks to check', () => {
    const said = say(dead, rules);
    expect(said).toBe(
      'Possibly unused (rule "dead"): no calls through 2026-11-29, over the 90 days read back from it. Check before you decide anything. No call known.',
    );
    expect(said).not.toMatch(/delete|remove/i);
  });

  it('gives the calls of a rule that is not about silence', () => {
    const said = say(verdict({ status: 'dead', severity: 'high' }), rules);
    expect(said).toContain(
      '3,600 calls, 9 in error, in the 90 days read through 2026-11-29',
    );
    expect(said).not.toContain('unused');
  });

  it.each([
    ['partial-read', 'the traffic was not read whole'],
    ['too-recent:dead', 'deployed too recently to tell'],
    ['coverage:dead', 'fewer days were read than the rule asks for'],
    ['contradiction:dead', 'two sources disagree about the calls'],
    ['something-new', 'something-new'],
  ])('says why it cannot tell: %s', (reason, words) => {
    expect(say(verdict({ status: 'unknown', reason }), rules)).toBe(
      `Cannot tell: ${words}.`,
    );
  });

  it('says what was not read, never zero', () => {
    expect(
      figures(
        verdict({
          dataCoverageDays: 19,
          windows: { '7': { requests: 200, errors: 3 } },
        }),
        [7, 30],
      ),
    ).toBe(
      '7 days: 200 calls, 3 in error (1.5 %); 30 days: not read (19 of 30 days read)',
    );
  });

  it('says "unused" of one environment, and "candidate" only of one unused everywhere', () => {
    const [candidate, half] = answer.proxies;
    expect(badge(candidate, dead, rules)).toBe(
      'Possibly unused here: no calls through 2026-11-29',
    );
    expect(summary(candidate)).toBe(
      'Candidate: unused in prod, dev, everywhere it is deployed. Check before you decide anything.',
    );
    expect(summary({ ...half, usedIn: ['dev'] })).toBe(
      'Not a candidate: unused in prod, used in dev. Removing the proxy removes it everywhere.',
    );
    // An environment nobody knows about leaves the proxy out of the list.
    expect(namedOf(answer.proxies, 'info').map(p => p.name)).toEqual([
      '=old-api',
    ]);
    expect(namedOf(answer.proxies, 'high')).toHaveLength(1);
  });

  it('keeps a cell that looks like a formula as text', () => {
    const text = csv(answer.proxies, [90]);
    expect(text).toContain('"\'=old-api","yes","prod dev","","prod"');
    expect(text.split('\r\n')).toHaveLength(6);
    expect(text).toContain('"2026-11-29"');
  });
});

describe('the panel of a Space', () => {
  it('lists the candidates first, with the period, and the rest on demand', async () => {
    const region = await panel();
    expect(await within(region).findByText('=old-api')).toBeInTheDocument();
    expect(within(region).queryByText('half-api')).toBeNull();
    expect(region).toHaveTextContent(
      'Of 3 proxies, 1 is a candidate to check (unused everywhere it is deployed); 0 more are named by a rule in some environments only.',
    );
    expect(region).toHaveTextContent('env-x: not read by the inventory');
    // Named somewhere but not listed: said, or it would read as in use.
    expect(region).toHaveTextContent(
      '1 proxy named by a rule is not listed: it cannot be told everywhere.',
    );
    expect(region).toHaveTextContent('not an order to delete');
    // What is listed is said by the choice itself: the lowest severity a rule has.
    expect(
      within(region).getByRole('button', { name: /Show/ }),
    ).toHaveTextContent('Named by a rule, high and above');
    expect(region).toHaveTextContent(
      'days covered 2026-09-01 to 2026-11-29 (90)',
    );
    expect(region).toHaveTextContent(
      'dev: not read whole, nothing is concluded.',
    );
    expect(region).toHaveTextContent('Candidate: unused in prod, dev');
    fireEvent.click(within(region).getByRole('button', { name: /Show/ }));
    fireEvent.click(screen.getByRole('option', { name: 'All proxies' }));
    expect(await within(region).findByText('half-api')).toBeInTheDocument();
    expect(region).toHaveTextContent(
      'Not a candidate: unused in prod, not shown unused elsewhere.',
    );
    expect(
      within(region).getByRole('link', { name: 'Download these 3 as CSV' }),
    ).toHaveAttribute('download', 'apigee-proxy-traffic.csv');
    // The file itself, not a link that a component took for a script and emptied.
    expect(
      within(region).getByRole('link', { name: 'Download these 3 as CSV' }),
    ).toHaveAttribute('href', expect.stringMatching(/^data:text\/csv;/));
  });

  it('has no accessibility violation', async () => {
    const region = await panel();
    await within(region).findByText('=old-api');
    const found = await axe.run(region, {
      rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
      },
    });
    expect(found.violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  }, 30_000);

  it.each([
    ['unavailable', /cannot be read/],
    ['collecting', /not collected yet/],
  ] as const)('says why there is nothing: %s', async (status, words) => {
    const region = await panel(
      fakeApi({ getSpaceUsage: async () => usageAnswer({ status }) }),
    );
    expect(await within(region).findByText(words)).toBeInTheDocument();
    expect(region).not.toHaveTextContent('Possibly unused');
  });

  it('leaves the page as it was while the traffic is off', async () => {
    const api = fakeApi();
    await renderInTestApp(
      <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
        <Panel />
      </TestApiProvider>,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Traffic and unused proxies' }),
      ).toBeNull(),
    );
    expect(api.getSpaceUsage).toHaveBeenCalled();
  });

  it('calls nothing unused without a rule', async () => {
    const region = await panel(
      fakeApi({
        getSpaceUsage: async () => ({
          ...answer,
          rules: [],
          proxies: [
            {
              name: 'a',
              candidate: false,
              unusedIn: [],
              usedIn: ['prod'],
              environments: [verdict()],
            },
          ],
          page: { limit: 1000, offset: 0, total: 1 },
        }),
      }),
    );
    expect(
      await within(region).findByText(
        'No dormancy rule is configured: nothing is called unused.',
      ),
    ).toBeInTheDocument();
  });
});

describe('the card of an entity', () => {
  it('gives every environment of the proxy, the unknown with its reason', async () => {
    const api = fakeApi({ getProxyUsage: async () => answer });
    await renderInTestApp(
      <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
        <ProxyCard proxyNames={['half-api']} />
      </TestApiProvider>,
    );
    const list = await screen.findByRole('list', {
      name: 'Traffic of half-api',
    });
    expect(list).toHaveTextContent(
      'prod: Possibly unused (rule "dead"): no calls through 2026-11-29',
    );
    expect(list).toHaveTextContent(
      'dev: Cannot tell: the traffic was not read whole.',
    );
  });
});
