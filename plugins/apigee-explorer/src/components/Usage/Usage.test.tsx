/** What the page says of the traffic (#35): "unused" never without its day, and never an order. */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import axe from 'axe-core';
import { apigeeExplorerApiRef } from '../../api';
import {
  fakeApi,
  matrixAnswer,
  statusAnswer,
  usageAnswer,
} from '../../testData';
import { SpaceView } from '../SpaceView';
import { ProxyCard } from '../ProxyCard';
import { UsagePanel } from './UsagePanel';
import { useSpaceUsage } from './useSpaceUsage';
import {
  badge,
  csv,
  figures,
  lineOf,
  namedOf,
  noCalls,
  say,
  stateOf,
  summary,
  UsageProxy,
  Verdict,
} from './usageModel';

const rules = [
  { id: 'dead', windowDays: 90, severity: 'high' as const },
  { id: 'dormant', windowDays: 30, severity: 'medium' as const },
];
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
      environments: [dead, { ...dead, environment: 'dev' }],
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

const on = async () => ({ ...statusAnswer(), usage: { enabled: true } });
const api = (answered = answer, over = {}) =>
  fakeApi({ getStatus: on, getSpaceUsage: async () => answered, ...over });

const Panel = () => <UsagePanel usage={useSpaceUsage('payments')} />;

async function render(
  fake: ReturnType<typeof fakeApi>,
  node = <Panel />,
  routeEntries?: string[],
) {
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, fake]]}>
      {node}
    </TestApiProvider>,
    routeEntries ? { routeEntries } : undefined,
  );
  return fake;
}

async function panel(fake = api(), routeEntries?: string[]) {
  await render(fake, <Panel />, routeEntries);
  return screen.findByRole('region', { name: 'Traffic and unused proxies' });
}

/** A proxy silent for 30 days by the shorter rule, and called 40 days ago. */
const lull: UsageProxy = {
  name: 'lull-api',
  candidate: true,
  unusedIn: ['prod'],
  usedIn: [],
  environments: [
    verdict({
      status: 'dormant',
      severity: 'medium',
      lastCallDate: '2026-10-21',
      through: '2026-11-29',
      windows: { '30': { requests: 0, errors: 0 } },
    }),
  ],
};

describe('the words of a silence', () => {
  const words = 'no calls in 30 days, through 2026-11-29; last call 2026-10-21';

  it('always carry the period and the last call, in every place', () => {
    expect(noCalls(30, '2026-11-29', null)).toBe(
      'no calls in 30 days, through 2026-11-29; last call none known',
    );
    const [only] = lull.environments;
    expect(say(only, rules)).toBe(
      `Possibly unused (rule "dormant"): ${words}.`,
    );
    expect(badge(lull, only, rules)).toBe(`Possibly unused here: ${words}`);
    expect(csv([lull], [30], rules)).toContain(`"${words}","30","90"`);
  });

  it('says "no calls" only of a silence the server names and the figures show', () => {
    const [only] = lull.environments;
    expect(badge({ ...lull, unusedIn: [] }, only, rules)).toBe(
      'Named by "dormant"',
    );
    const busy = { ...only, windows: { '30': { requests: 5, errors: 0 } } };
    expect(badge(lull, busy, rules)).toBe('Named by "dormant"');
    expect(namedOf([lull], 'medium')).toHaveLength(1);
    expect(namedOf([lull], 'high')).toHaveLength(0);
  });

  it('keeps the other words of a cell', () => {
    const busy = answer.proxies[2];
    const one = (over: Partial<Verdict>) => badge(busy, verdict(over), rules);
    expect(one({ status: 'unknown' })).toBe('Traffic: cannot tell');
    expect(one({ status: 'exempt' })).toBe('Traffic: exempt');
    expect(one({ status: 'dead' })).toBe('Named by "dead"');
    expect(one({})).toBe('Called, last on 2026-11-29');
    expect(one({ lastCallDate: null })).toBe('Traffic: named by no rule');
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
    // The exception may be another entity's, with names that cannot be read: never "that names it".
    ['exceptions-not-read', 'an exception could concern it, see why above'],
  ])('says why it cannot tell: %s', (reason, why) => {
    expect(say(verdict({ status: 'unknown', reason }), rules)).toBe(
      `Cannot tell: ${why}.`,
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
    expect(figures(verdict({ from: undefined }), [30])).toBe('');
    // A window that was read whole and has no figure is left out, not called unread.
    expect(figures(verdict(), [7, 30])).toBe(
      '30 days: 1,200 calls, 3 in error (0.3 %)',
    );
  });
});

describe('a proxy as a whole', () => {
  const [candidate, half, busy] = answer.proxies;

  it('is a candidate, partly unused, not told, named, exempt or in use', () => {
    const of = (over: Partial<UsageProxy>) => stateOf({ ...busy, ...over });
    expect(stateOf(candidate)).toBe('candidate');
    expect(stateOf(half)).toBe('not-told');
    expect(of({ unusedIn: ['prod'] })).toBe('partly');
    expect(
      of({ environments: [verdict({ status: 'dead', severity: 'high' })] }),
    ).toBe('named');
    expect(of({ environments: [verdict({ status: 'exempt' })] })).toBe(
      'exempt',
    );
    expect(of({})).toBe('in-use');
  });

  it('gives on its line what the weakest silence proves', () => {
    expect(lineOf(candidate, rules)).toEqual({
      unusedIn: 'prod, dev',
      lastCall: 'none known',
      through: '2026-11-29',
      period: '90 days',
      state: 'candidate',
    });
    const two = {
      ...lull,
      unusedIn: ['prod', 'dev'],
      environments: [
        ...lull.environments,
        { ...dead, environment: 'dev', through: '2026-11-28' },
      ],
    };
    expect(lineOf(two, rules)).toMatchObject({
      period: 'at least 30 days',
      through: '2026-11-28',
      lastCall: '2026-10-21',
    });
    expect(lineOf(busy, rules)).toMatchObject({
      unusedIn: '',
      period: undefined,
      through: undefined,
    });
  });

  it('says where it is used beside where it is not', () => {
    expect(summary(candidate)).toBe(
      'Candidate: unused in prod, dev, everywhere it is deployed.',
    );
    expect(summary({ ...half, usedIn: ['dev'] })).toBe(
      'Not a candidate: unused in prod, used in dev. Removing the proxy removes it everywhere.',
    );
    expect(summary(busy)).toBeUndefined();
    expect(namedOf(answer.proxies, 'info').map(p => p.name)).toEqual([
      '=old-api',
    ]);
    expect(namedOf(answer.proxies, 'high')).toHaveLength(1);
  });

  it.each(['=', '+', '-', '@', '\t', '\r'])(
    'keeps a cell that starts with %j as text, and doubles its quotes',
    start => {
      const text = csv(
        [{ ...busy, name: `${start}x "y"` }],
        [90],
        rules,
        '2026-11-30T06:00:00.000Z',
      );
      expect(text).toContain(`"'${start}x ""y""","no"`);
      expect(text).toContain('"2026-11-30T06:00:00.000Z","3600","9"');
    },
  );

  it('leaves an ordinary name as it is', () => {
    expect(csv([busy], [90], rules)).toContain('"busy-api","no","","prod"');
  });
});

describe('the panel of a Space', () => {
  it('gives one line per proxy and opens what it stands on', async () => {
    const region = await panel();
    const table = await within(region).findByRole('table', {
      name: 'Proxies and their traffic',
    });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(table).toHaveTextContent(
      '=old-apiprod, devnone known2026-11-2990 daysCandidate',
    );
    expect(table).not.toHaveTextContent('Possibly unused');
    expect(region).toHaveTextContent(
      'Of 3 proxies: 1 candidate, 0 partly unused, 1 not told.',
    );
    const open = within(table).getByRole('button', { name: /=old-api/ });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(open);
    expect(table).toHaveTextContent(
      'Possibly unused (rule "dead"): no calls in 90 days, through 2026-11-29; last call none known.',
    );
    expect(table).toHaveTextContent('Read 2026-11-30 06:00 UTC');
    fireEvent.click(open);
    expect(table).not.toHaveTextContent('Possibly unused');
    // Said once, above.
    expect(region.textContent!.match(/check before you decide/gi)).toHaveLength(
      1,
    );
    expect(region.textContent!.match(/A call is/g)).toHaveLength(1);
  });

  it('opens what was read when something is wrong, and folds it when all is well', async () => {
    const region = await panel();
    await within(region).findByText('env-x: not read by the inventory');
    expect(region.querySelector('details')).toHaveAttribute('open');
    expect(region).toHaveTextContent(
      'dev: not read whole, nothing is concluded.',
    );
  });

  it('keeps it folded when every environment was read', async () => {
    const region = await panel(
      api({
        ...answer,
        silencedBy: [],
        environments: [answer.environments[0]],
      }),
    );
    await within(region).findByRole('table');
    expect(region.querySelector('details')).not.toHaveAttribute('open');
  });

  const listOf = async (proxies: UsageProxy[], over = {}) => {
    const region = await panel(
      api({
        ...answer,
        silencedBy: [],
        environments: [answer.environments[0]],
        proxies,
        page: { limit: 200, offset: 0, total: proxies.length },
        ...over,
      }),
    );
    await within(region).findByRole('table');
    return region;
  };

  it('lists the partly unused beside the candidates', async () => {
    const [candidate, , busy] = answer.proxies;
    const partly = { ...busy, name: 'partly-api', unusedIn: ['prod'] };
    const region = await listOf([candidate, partly, busy]);
    expect(region).toHaveTextContent('1 candidate, 1 partly unused');
    expect(
      within(region).getByRole('button', { name: /partly-api/ }),
    ).toBeInTheDocument();
    expect(
      within(region).queryByRole('button', { name: /busy-api/ }),
    ).toBeNull();
  });

  it('shows what is not told when nothing is unused', async () => {
    const [, half, busy] = answer.proxies;
    const region = await listOf([{ ...half, unusedIn: [] }, busy]);
    expect(
      within(region).getByRole('button', { name: /half-api/ }),
    ).toBeInTheDocument();
    expect(
      within(region).queryByRole('button', { name: /busy-api/ }),
    ).toBeNull();
  });

  it('opens what was read for a reason alone', async () => {
    const region = await listOf([answer.proxies[0]], {
      silencedBy: [{ reason: 'the inventory is too old' }],
    });
    expect(region.querySelector('details')).toHaveAttribute('open');
  });

  it('takes the list from the address and keeps the choice there', async () => {
    const region = await panel(api(), ['/?traffic=not-told']);
    expect(
      await within(region).findByRole('button', { name: /half-api/ }),
    ).toBeInTheDocument();
    expect(
      within(region).queryByRole('button', { name: /=old-api/ }),
    ).toBeNull();
    fireEvent.click(within(region).getByRole('button', { name: /Show/ }));
    fireEvent.click(screen.getByRole('option', { name: 'All proxies' }));
    expect(
      await within(region).findByRole('button', { name: /busy-api/ }),
    ).toBeInTheDocument();
  });

  it('says in every row of a CSV of the demo, and in its name, that the data is invented', () => {
    const rows = csv([lull], [30], rules, undefined, true).split('\r\n');
    expect(rows[0].startsWith('"data","proxy"')).toBe(true);
    expect(rows.slice(1).every(r => r.startsWith('"invented (demo)",'))).toBe(
      true,
    );
    expect(csv([lull], [30], rules)).not.toContain('invented');
  });

  it('builds the CSV when it is asked for, and not before', async () => {
    const made: Blob[] = [];
    URL.createObjectURL = jest.fn((blob: Blob) => {
      made.push(blob);
      return 'blob:csv';
    });
    URL.revokeObjectURL = jest.fn();
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const region = await panel();
    const button = await within(region).findByRole('button', {
      name: 'Download these 1 as CSV',
    });
    expect(made).toHaveLength(0);
    fireEvent.click(button);
    expect(made).toHaveLength(1);
    const text = await made[0].text();
    expect(text).toContain('"\'=old-api","yes","prod dev"');
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('names the file of a CSV of the demo so', async () => {
    URL.createObjectURL = jest.fn(() => 'blob:csv');
    URL.revokeObjectURL = jest.fn();
    let name = '';
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function named(this: HTMLAnchorElement) {
        name = this.download;
      });
    const region = await panel(api({ ...answer, demo: true }));
    fireEvent.click(
      await within(region).findByRole('button', { name: /as CSV/ }),
    );
    expect(name).toBe('apigee-proxy-traffic-demo-invented.csv');
    click.mockRestore();
  });

  it('gives cards on a narrow screen', async () => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
    });
    const region = await panel();
    const name = await within(region).findByRole('button', {
      name: /=old-api/,
    });
    expect(within(region).queryByRole('table')).toBeNull();
    expect(region).toHaveTextContent('No calls through2026-11-29');
    fireEvent.click(name);
    expect(region).toHaveTextContent('Possibly unused (rule "dead")');
    delete (window as any).matchMedia;
  });

  const many = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...answer.proxies[0],
      name: `p${from + i}`,
    }));
  const paged = (
    pages: Array<() => Promise<ReturnType<typeof usageAnswer>>>,
  ) => {
    let at = 0;
    return fakeApi({
      getStatus: on,
      getSpaceUsage: () => pages[Math.min(at++, pages.length - 1)](),
    });
  };
  const pageOf = (proxies: UsageProxy[], total: number) => async () => ({
    ...answer,
    proxies,
    page: { limit: 200, offset: 0, total },
  });

  it('shows the first proxies while the others are read, and says so', async () => {
    let finish!: (value: ReturnType<typeof usageAnswer>) => void;
    const region = await panel(
      paged([
        pageOf(many(0, 2), 3),
        () => new Promise(resolve => (finish = resolve)),
      ]),
    );
    expect(
      await within(region).findByRole('button', { name: /p0/ }),
    ).toBeInTheDocument();
    expect(region).toHaveTextContent('2 of 3 proxies read');
    expect(
      within(region).getByRole('button', { name: 'Download these 2 as CSV' }),
    ).toBeDisabled();
    await act(async () => finish(await pageOf(many(2, 1), 3)()));
    expect(region).not.toHaveTextContent('proxies read:');
    expect(
      within(region).getByRole('button', { name: 'Download these 3 as CSV' }),
    ).toBeEnabled();
  });

  it.each([
    ['a proxy comes twice', pageOf(many(1, 1), 3)],
    ['the total changes', pageOf(many(2, 1), 4)],
    ['a page is empty', pageOf([], 3)],
  ])('reads again when %s between two pages', async (_n, second) => {
    const fake = paged([
      pageOf(many(0, 2), 3),
      second,
      pageOf(many(0, 2), 3),
      pageOf(many(2, 1), 3),
    ]);
    const region = await panel(fake);
    expect(
      await within(region).findByRole('button', {
        name: 'Download these 3 as CSV',
      }),
    ).toBeEnabled();
    expect(fake.getSpaceUsage).toHaveBeenCalledTimes(4);
    expect(fake.getSpaceUsage).toHaveBeenLastCalledWith(
      'payments',
      expect.objectContaining({ offset: 2, limit: 200 }),
    );
  });

  it('gives up, and offers to retry, on a list that never holds still', async () => {
    const region = await panel(paged([pageOf([], 3)]));
    expect(await within(region).findByRole('alert')).toHaveTextContent(
      'CHANGING',
    );
  });

  it('says that it is reading before anything comes', async () => {
    const region = await panel(
      api(answer, { getSpaceUsage: () => new Promise(() => {}) }),
    );
    expect(within(region).getByRole('status')).toHaveTextContent(
      'Reading the traffic…',
    );
  });

  it('is not there at all while usage is off, and asks for nothing', async () => {
    const fake = await render(fakeApi());
    await waitFor(() => expect(fake.getStatus).toHaveBeenCalled());
    expect(
      screen.queryByRole('region', { name: 'Traffic and unused proxies' }),
    ).toBeNull();
    expect(screen.queryByText('Reading the traffic…')).toBeNull();
    expect(fake.getSpaceUsage).not.toHaveBeenCalled();
  });

  it.each([
    ['unavailable', /cannot be read/],
    ['collecting', /not collected yet/],
    ['not-configured', /no organisation is configured/],
  ] as const)('says why there is nothing: %s', async (status, why) => {
    const region = await panel(api(usageAnswer({ status })));
    expect(await within(region).findByText(why)).toBeInTheDocument();
    expect(within(region).queryByRole('table')).toBeNull();
  });

  it('calls nothing unused without a rule', async () => {
    const region = await panel(
      api({
        ...answer,
        rules: [],
        proxies: [answer.proxies[2]],
        page: { limit: 200, offset: 0, total: 1 },
      }),
    );
    expect(
      await within(region).findByText(
        'No dormancy rule is configured: nothing is called unused.',
      ),
    ).toBeInTheDocument();
  });

  it('has no accessibility violation, open or closed', async () => {
    const region = await panel();
    fireEvent.click(
      await within(region).findByRole('button', { name: /=old-api/ }),
    );
    const found = await axe.run(region, {
      rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
      },
    });
    expect(found.violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  }, 30_000);

  it('puts the same words in the cell of the matrix', async () => {
    const matrix = matrixAnswer();
    const row = matrix.matrix!.rows.find(r => r.kind === 'proxy')!;
    const environment = row.cells.find(
      c => c.status === 'deployed',
    )!.environment;
    const fake = fakeApi({
      getStatus: on,
      getSpaceUsage: async () =>
        usageAnswer({
          status: 'ok',
          rules,
          proxies: [
            {
              ...lull,
              name: row.name,
              unusedIn: [environment],
              environments: [{ ...lull.environments[0], environment }],
            },
          ],
          page: { limit: 200, offset: 0, total: 1 },
        }),
    });
    await render(fake, <SpaceView spaceId="payments" />);
    const grid = await screen.findByRole('grid');
    await waitFor(() =>
      expect(grid).toHaveTextContent(
        'Possibly unused here: no calls in 30 days, through 2026-11-29; last call 2026-10-21',
      ),
    );
  });
});

describe('the card of an entity', () => {
  const card = (fake: ReturnType<typeof fakeApi>, name = 'half-api') =>
    render(fake, <ProxyCard proxyNames={[name]} />);

  it('gives every environment of the proxy, the unknown with its reason', async () => {
    await card(api(answer, { getProxyUsage: async () => answer }));
    const list = await screen.findByRole('list', {
      name: 'Traffic of half-api',
    });
    expect(list).toHaveTextContent(
      'prod: Possibly unused (rule "dead"): no calls in 90 days, through 2026-11-29; last call none known.',
    );
    expect(list).toHaveTextContent(
      'dev: Cannot tell: the traffic was not read whole.',
    );
    expect(
      screen.getAllByText(/Check before you decide anything/),
    ).toHaveLength(1);
  });

  it('gives the reasons it sends to, above the environments', async () => {
    const told = {
      ...answer,
      silencedBy: [
        { reason: 'the names of component:default/x cannot be read' },
      ],
      proxies: [
        {
          ...answer.proxies[1],
          environments: [
            verdict({ status: 'unknown', reason: 'exceptions-not-read' }),
          ],
        },
      ],
    };
    await card(api(told, { getProxyUsage: async () => told }));
    const list = await screen.findByRole('list', {
      name: 'Traffic of half-api',
    });
    const why = screen.getByText(/component:default\/x cannot be read/);
    expect(
      why.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('says "check first" once for the whole card', async () => {
    const fake = api(answer, { getProxyUsage: async () => answer });
    await render(fake, <ProxyCard proxyNames={['=old-api', 'half-api']} />);
    await screen.findByRole('list', { name: 'Traffic of half-api' });
    expect(
      screen.getAllByText(/Check before you decide anything/),
    ).toHaveLength(1);
  });

  it('says that the traffic cannot be read, and reads it again on demand', async () => {
    let calls = 0;
    await card(
      api(answer, {
        getProxyUsage: async () => {
          if (!calls++) throw new Error('down');
          return answer;
        },
      }),
    );
    expect(
      await screen.findByText('The traffic of this proxy could not be read.'),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry the traffic of half-api' }),
    );
    expect(
      await screen.findByRole('list', { name: 'Traffic of half-api' }),
    ).toBeInTheDocument();
  });

  it('says why there is no traffic to give', async () => {
    await card(
      api(answer, {
        getProxyUsage: async () => usageAnswer({ status: 'unavailable' }),
      }),
    );
    expect(
      await screen.findByText(/The traffic cannot be read/),
    ).toBeInTheDocument();
  });

  it('asks for nothing while usage is off', async () => {
    const fake = fakeApi();
    await card(fake);
    await screen.findByText(/No desired state is configured/);
    expect(fake.getProxyUsage).not.toHaveBeenCalled();
    expect(screen.queryByText(/traffic/i)).toBeNull();
  });
});
