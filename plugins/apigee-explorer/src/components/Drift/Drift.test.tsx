/** Drift on the screens (LOT-020), on answers built by the engines (`testData.ts`). */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import {
  driftReasonSchema,
  SpaceDriftResponse,
  SpaceMatrixResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { fireEvent, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import {
  ApigeeApiError,
  apigeeExplorerApiRef,
  ApigeeExplorerApi,
} from '../../api';
import {
  driftAnswer,
  driftFindings,
  fakeApi,
  matrixAnswer,
  matrixDrift,
  spacesAnswer,
  unplacedAnswer,
} from '../../testData';
import { ProxyCard } from '../ProxyCard';
import { ExplorerPage } from '../ExplorerPage';
import { SpaceView } from '../SpaceView';
import { driftMarks, filterRows } from '../matrixModel';
import { PagePath } from '../pagePath';
import { REASON_TEXT } from './labels';

const configured = (
  drift: Partial<NonNullable<SpaceMatrixResponse['drift']>> = {},
  findings = driftFindings(),
) => matrixAnswer({}, { drift: { ...matrixDrift(findings), ...drift } });

async function render(
  overrides: Partial<ApigeeExplorerApi> = {},
  view = <SpaceView spaceId="payments" />,
) {
  const api = fakeApi({
    getSpaceMatrix: async () => configured(),
    ...overrides,
  });
  const rendered = await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      {view}
    </TestApiProvider>,
  );
  return { api, ...rendered };
}

const stale = (): Partial<ApigeeExplorerApi> => {
  const findings = driftFindings('2020-01-01T00:00:00.000Z');
  return {
    getSpaceMatrix: async () =>
      configured({ deviations: ['desired-state-stale'] }, findings),
    getSpaceDrift: async () =>
      driftAnswer(
        {
          deviations: ['desired-state-stale'],
          desired: {
            status: 'stale',
            generatedAt: '2020-01-01T00:00:00.000Z',
            lastRead: 'ok',
            errorCount: 0,
          },
        },
        findings,
      ),
  };
};

/** Not a web address: it must not become a link. */
const SCRIPT_URL = ['javascript', 'alert(1)'].join(':');

const section = () => screen.findByRole('region', { name: 'Drift' });
const base = () => driftFindings();
const one = (kind: string) => base().find(f => f.kind === kind)!;
const none = () => base().filter(f => f.kind === 'in-sync');
const spaceWith = (
  overrides: Parameters<typeof driftAnswer>[0],
  findings = base(),
): Partial<ApigeeExplorerApi> => ({
  getSpaceDrift: async () => driftAnswer(overrides, findings),
});
const findingsIn = (drift: HTMLElement) =>
  within(drift)
    .getAllByRole('listitem')
    .map(i => i.getAttribute('aria-label'))
    .filter(Boolean) as string[];
const rowNames = () =>
  screen.getAllByRole('rowheader').map(h => h.textContent!);

describe('the drift of a Space', () => {
  it('shows the deviations first, open, with their kind, without any action', async () => {
    await render();
    const drift = await section();
    const listed = findingsIn(drift);
    expect(listed.slice(0, 2)).toEqual([
      'Changed: API proxy billing-api in test',
      'Changed: API proxy billing-api in prod',
    ]);
    expect(listed).toContain('Missing: API proxy ledger-api in dev');
    expect(listed).toContain('Not declared: API proxy refunds-api in dev');
    expect(listed.join()).not.toContain('In sync');
    const first = within(drift).getByRole('listitem', {
      name: 'Changed: API proxy billing-api in test',
    });
    expect(first.textContent).toContain('revision');
    expect(first.textContent).toContain('declared "3"');
    expect(first.textContent).toContain('observed "2"');
    expect(first.textContent).toContain('Not declared, so not compared:');
    expect(
      within(first).getByRole('link', { name: /IaC source/ }),
    ).toHaveAttribute('href', 'https://git.example.com/billing.tf');
  });

  it('counts them as the API does, for the Space and per environment', async () => {
    await render();
    const drift = await section();
    const { counts } = driftAnswer();
    expect(drift.textContent).toContain(`${counts!.deviations} in this Space`);
    const deviations = driftFindings().filter(f =>
      ['changed', 'missing', 'unmanaged'].includes(f.kind),
    );
    for (const environment of ['dev', 'test', 'prod']) {
      const n = deviations.filter(f => f.environment === environment).length;
      expect(drift.textContent).toContain(`${environment}: ${n}`);
    }
  });

  it('lists excluded items with their reason, and filters to the deviations', async () => {
    await render();
    const drift = await section();
    const excluded = within(drift).getAllByRole('listitem', {
      name: /^Excluded: shared flow common-security/,
    });
    expect(excluded[0].textContent).toContain('owned by the platform team');
    fireEvent.click(
      within(drift).getByRole('checkbox', { name: 'Only deviations' }),
    );
    expect(findingsIn(drift).join()).not.toContain('Excluded');
  });

  it('keeps the count exact and the deviations first over several pages', async () => {
    const same = one('excluded');
    const many = [
      ...Array.from({ length: 30 }, (_, i) => ({ ...same, name: `e-${i}` })),
      ...Array.from({ length: 60 }, (_, i) => ({
        ...one('changed'),
        name: `c-${i}`,
      })),
    ];
    await render({ getSpaceDrift: async () => driftAnswer({}, many) });
    const drift = await section();
    expect(drift.textContent).toContain('1–50 of 90');
    expect(findingsIn(drift).every(n => n.startsWith('Changed'))).toBe(true);
    fireEvent.click(
      within(drift).getByRole('button', { name: 'Next differences' }),
    );
    expect(findingsIn(drift).join()).toContain('Excluded');
  });

  it('marks the cells and the rows, deviations first, in words', async () => {
    await render();
    await section();
    expect(rowNames()[0]).toContain('billing-api');
    expect(rowNames().at(-1)).toContain('common-security');
    const billing = screen
      .getByRole('rowheader', { name: /billing-api/ })
      .closest('tr')!;
    expect(billing.textContent).toContain('Deviation');
    const cells = within(billing)
      .getAllByRole('gridcell')
      .map(c => c.textContent);
    expect(cells[0]).toContain('In sync');
    expect(cells[1]).toContain('Changed');
  });

  it('shows a red banner and no "in sync" when the desired state is stale', async () => {
    await render(stale());
    const drift = await section();
    expect(within(drift).getByRole('alert').textContent).toContain(
      'The desired state is too old',
    );
    expect(document.body.textContent).not.toContain('In sync');
    expect(document.body.textContent).toContain('Not checked');
    expect(document.body.textContent).not.toContain('matches what is declared');
    // Nothing compared is not "0 deviations".
    expect(drift.textContent).toContain('no deviation can be counted');
    expect(drift.textContent).not.toContain('Deviations:');
    expect(drift.textContent).not.toContain('by environment');
  });

  it('never says it matches unless the API says all is clear', async () => {
    await render({
      getSpaceDrift: async () => driftAnswer({ allClear: false }, none()),
    });
    const drift = await section();
    expect(drift.textContent).toContain('the comparison is not complete');
    expect(drift.textContent).not.toContain('matches what is declared');
  });

  it('says it matches when all is clear', async () => {
    await render({
      getSpaceDrift: async () => driftAnswer({ allClear: true }, none()),
    });
    expect((await section()).textContent).toContain(
      'Everything compared matches what is declared',
    );
  });

  it('says nothing was compared while the desired state is not read', async () => {
    await render({
      getSpaceDrift: async () =>
        driftAnswer(
          {
            status: 'collecting',
            desired: { status: 'loading', lastRead: 'loading', errorCount: 0 },
            counts: undefined,
            sharedCounts: undefined,
          },
          [],
        ),
    });
    const drift = await section();
    expect(drift.textContent).toContain('Nothing was compared yet');
    expect(drift.textContent).not.toContain('matches what is declared');
  });

  it('says the differences are not available when the backend says so', async () => {
    await render({
      getSpaceMatrix: async () =>
        configured({ status: 'unavailable', cells: [] }),
      getSpaceDrift: async () =>
        driftAnswer(
          {
            status: 'unavailable',
            counts: undefined,
            sharedCounts: undefined,
          },
          [],
        ),
    });
    const drift = await section();
    expect(drift.textContent).toContain('The differences are not available');
    expect(drift.textContent).not.toContain('matches what is declared');
  });

  it('says in words every reason why it is not all clear', async () => {
    await render({
      getSpaceDrift: async () =>
        driftAnswer(
          {
            reasons: [
              'spaces-not-current',
              'annotations-not-current',
              'shared-deviations',
              'products-not-compared',
            ],
            warnings: ['operation-groups-not-compared'],
          },
          none(),
        ),
    });
    const text = (await section()).textContent!;
    expect(text).toContain('spaces.json could not be read again');
    expect(text).toContain('The catalog annotations could not be read again');
    expect(text).toContain('Something this Space shares deviates');
    expect(text).toContain('API products are declared and not checked');
    expect(text).toContain('operation groups are not compared');
    expect(text).not.toContain('spaces-not-current');
    expect(text).not.toContain('matches what is declared');
  });

  it('has words for every reason of the API', () => {
    expect(Object.keys(REASON_TEXT).sort()).toEqual(
      [...driftReasonSchema.options].sort(),
    );
  });

  it('says the comparison cannot be read, never that nothing differs', async () => {
    await render({
      getSpaceDrift: async () => {
        throw new Error('boom');
      },
    });
    expect((await section()).textContent).toContain(
      'The differences could not be read',
    );
  });

  it('gives one line of help, and no badge, when drift is not configured', async () => {
    const { api } = await render({
      getSpaceMatrix: async () => matrixAnswer(),
    });
    await screen.findByRole('grid', { name: /Payments/ });
    expect(screen.queryByRole('region', { name: 'Drift' })).toBeNull();
    expect(screen.getByRole('link', { name: /desired state/ })).toHaveAttribute(
      'href',
      expect.stringContaining('HOW_TO_INTEGRATE.md'),
    );
    expect(document.body.textContent).not.toContain('In sync');
    expect(api.getSpaceDrift).not.toHaveBeenCalled();
  });

  it('has no accessibility violation', async () => {
    const { baseElement } = await render();
    await section();
    const found = await axe.run(baseElement, {
      rules: { region: { enabled: false } },
    });
    expect(found.violations).toEqual([]);
  });
});

describe('the drift on the card of a proxy', () => {
  const proxy = (
    drift?: Partial<NonNullable<SpaceDriftResponse>>,
    changes: Record<string, unknown> = {},
  ): Partial<ApigeeExplorerApi> => ({
    getProxy: async () => ({
      status: 'ok',
      sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
      ...(drift
        ? {
            drift: {
              status: 'ok',
              deviations: drift.deviations ?? [],
              allClear: false,
              reasons: ['spaces-not-current'],
              warnings: [],
              findings: driftFindings().filter(f => f.name === 'billing-api'),
              ...changes,
            },
          }
        : {}),
    }),
  });
  const card = <ProxyCard proxyNames={['billing-api']} />;

  it('shows a line per deviating environment and the IaC source', async () => {
    await render(proxy({}), card);
    expect(await screen.findByText('test: Changed')).toBeVisible();
    expect(screen.getByText('prod: Changed')).toBeVisible();
    expect(
      screen.getByText(/spaces.json could not be read again/),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: /IaC source/ })).toHaveAttribute(
      'href',
      'https://git.example.com/billing.tf',
    );
  });

  it('shows the report-level deviation', async () => {
    await render(proxy({ deviations: ['desired-state-invalid'] }), card);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The desired state cannot be used',
    );
  });

  it('shows neither when drift is not configured', async () => {
    await render(proxy(), card);
    await screen.findByText('billing-api');
    expect(screen.queryByRole('link', { name: /IaC source/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Changed|In sync|Drift/);
  });
});

describe('what each difference says', () => {
  const only = (changes: object, kind = 'changed') => [
    { ...one(kind), name: 'x-api', environment: 'dev', ...changes },
  ];
  const text = async (changes: object, kind?: string) => {
    await render(spaceWith({}, only(changes, kind)));
    return within(await section()).getByRole('listitem', { name: /x-api/ })
      .textContent!;
  };

  it('its reason, in words', async () => {
    expect(
      await text({ kind: 'unknown', reason: 'inventory-incomplete' }),
    ).toContain('The inventory is incomplete');
  });

  it('why it is excluded', async () => {
    expect(await text({ reason: 'by hand' }, 'excluded')).toContain(
      'Excluded: by hand',
    );
  });

  it('what is declared and not reported', async () => {
    expect(await text({ unobserved: ['serviceAccount'] })).toContain(
      'Declared, not reported: serviceAccount',
    );
  });

  it('its hint, the hint of an attribute, and what is not compared', async () => {
    const all = await text({
      hint: 'differs only in case',
      attributes: [
        { attribute: 'host', expected: 'a', hint: 'only in whitespace' },
      ],
      notCompared: ['operationGroups'],
    });
    expect(all).toContain('differs only in case');
    expect(all).toContain('observed nothing (only in whitespace)');
    expect(all).toContain('Operation groups are not compared.');
  });

  it('what is not declared, for a deviation only', async () => {
    expect(
      await text({ kind: 'unknown', notDeclared: ['serviceAccount'] }),
    ).not.toContain('so not compared');
  });

  it('a link to the IaC source only when it is a web address', async () => {
    await render(spaceWith({}, only({ sourceUrl: SCRIPT_URL })));
    await section();
    expect(screen.queryByRole('link', { name: /IaC source/ })).toBeNull();
  });
});

describe('the comparison as a whole', () => {
  const said = async (overrides: Parameters<typeof driftAnswer>[0]) => {
    await render(spaceWith(overrides, none()));
    return (await section()).textContent!;
  };

  it('says an evaluation failed', async () => {
    expect(
      await said({
        evaluation: { outdated: true, failedAt: '2026-01-15T10:00:00.000Z' },
      }),
    ).toContain('The last evaluation failed (2026-01-15 10:00 UTC)');
  });

  it('says the desired state could not be read again', async () => {
    expect(
      await said({
        desired: { status: 'loaded', lastRead: 'stale', errorCount: 0 },
      }),
    ).toContain('an earlier one is compared');
  });

  it('never gives a count of 0 for an environment that was not checked', async () => {
    const findings = [
      { ...one('in-sync'), environment: 'dev' },
      { ...one('changed'), name: 'u', environment: 'test' },
      {
        ...one('in-sync'),
        kind: 'unknown' as const,
        name: 'v',
        environment: 'test',
      },
      {
        ...one('in-sync'),
        kind: 'unknown' as const,
        name: 'w',
        environment: 'qa',
      },
    ];
    await render(
      spaceWith(
        {
          notCheckedEnvironments: ['prod'],
          freshness: {
            ...matrixAnswer().freshness!,
            staleEnvironments: [
              { environment: 'old', collectedAt: '2026-01-01T00:00:00.000Z' },
            ],
          },
        },
        findings,
      ),
    );
    const text = (await section()).textContent!;
    expect(text).toContain('dev: 0');
    expect(text).toContain('test: 1, others not checked');
    expect(text).toContain('qa: not checked');
    expect(text).toContain('prod: not checked');
    expect(text).toContain('old: not checked');
    expect(text).toContain('Not checked: prod.');
    expect(text).not.toMatch(/(prod|qa|old): 0/);
  });

  it('counts what deviates where not all was checked, and says so', async () => {
    const changed = (environment: string) => ({
      ...one('changed'),
      environment,
    });
    await render(
      spaceWith(
        {
          freshness: {
            ...matrixAnswer().freshness!,
            notCheckedEnvironments: ['unread'],
            failedEnvironments: [
              { environment: 'failed', errorClass: 'ApigeeAuthError' },
            ],
          },
          notCheckedEnvironments: ['partly'],
        },
        [changed('partly')],
      ),
    );
    const text = (await section()).textContent!;
    expect(text).toContain('partly: 1, not all checked');
    expect(text).toContain('unread: not checked');
    expect(text).toContain('failed: not checked');
  });

  it('never gives 0 while the inventory is incomplete', async () => {
    await render(spaceWith({ deviations: ['inventory-incomplete'] }, none()));
    const text = (await section()).textContent!;
    expect(text).toContain('dev: not all checked');
    expect(text).not.toContain('dev: 0');
  });
});

describe('what the Space shares', () => {
  it('comes after what is its own, one line per resource with its environments', async () => {
    await render();
    const drift = await section();
    const listed = findingsIn(drift);
    const firstShared = listed.findIndex(n => !n.includes('API proxy'));
    expect(listed.slice(firstShared).some(n => n.includes('API proxy'))).toBe(
      false,
    );
    expect(listed).toContain(
      'Not declared: target server backend in dev, test, prod',
    );
    expect(listed).toContain(
      'Excluded: shared flow common-security in dev, test, prod',
    );
    expect(drift.textContent).toContain('Shared with other Spaces');
  });

  it('keeps two lines for a resource that differs differently', async () => {
    const changed = (environment: string, observed: string) => ({
      ...one('changed'),
      resourceType: 'targetServer' as const,
      name: 't',
      environment,
      attributes: [{ attribute: 'host', expected: 'a', actual: observed }],
    });
    await render(spaceWith({}, [changed('dev', 'b'), changed('test', 'c')]));
    expect(findingsIn(await section())).toEqual([
      'Changed: target server t in dev',
      'Changed: target server t in test',
    ]);
  });
});

describe('the pages of the differences', () => {
  it('go forward and back, and start again with the filter', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...one('changed'),
      name: `c-${i}`,
    }));
    await render(spaceWith({}, many));
    const drift = await section();
    const press = (name: string) =>
      fireEvent.click(within(drift).getByRole('button', { name }));
    const button = (name: string) =>
      within(drift).getByRole('button', { name });
    expect(button('Previous differences')).toBeDisabled();
    press('Next differences');
    expect(button('Next differences')).toBeDisabled();
    expect(drift.textContent).toContain('51–60 of 60');
    press('Previous differences');
    expect(drift.textContent).toContain('1–50 of 60');
    press('Next differences');
    fireEvent.click(
      within(drift).getByRole('checkbox', { name: 'Only deviations' }),
    );
    expect(drift.textContent).toContain('1–50 of 60');
  });

  it('are all read, and of one evaluation', async () => {
    const all = base();
    const pages = jest.fn(async (_id: string, q: { offset?: number }) =>
      driftAnswer(
        {
          findings: all.slice(q.offset ?? 0, (q.offset ?? 0) + 10),
          page: { limit: 10, offset: q.offset ?? 0, total: all.length },
        },
        all,
      ),
    );
    await render({ getSpaceDrift: pages });
    expect(findingsIn(await section())).toContain(
      'Excluded: shared flow common-security in dev, test, prod',
    );
    expect(pages.mock.calls.length).toBeGreaterThan(1);
  });

  it('are given up when the data keeps changing', async () => {
    let n = 0;
    await render({
      getSpaceDrift: async (_id, q) =>
        driftAnswer({
          evaluation: { outdated: false, evaluatedAt: String(n++) },
          page: { limit: 1, offset: q.offset ?? 0, total: 99 },
        }),
    });
    expect((await section()).textContent).toContain(
      'The differences could not be read',
    );
  });
});

describe('the matrix beside a slow drift', () => {
  it('is shown without waiting for the differences', async () => {
    await render({ getSpaceDrift: () => new Promise(() => {}) });
    expect(
      await screen.findByRole('grid', { name: /Payments/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Reading the differences')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Go to the matrix' }),
    ).toHaveAttribute('href', '#apigee-matrix');
    expect(document.getElementById('apigee-matrix')).toContainElement(
      screen.getByRole('grid', { name: /Payments/ }),
    );
  });

  it('says in a badge why a cell was not checked', async () => {
    await render({
      getSpaceMatrix: async () => {
        const drift = matrixDrift();
        drift.cells = drift.cells.map(c => ({
          ...c,
          finding: 'unknown' as const,
          reason: 'desired-state-stale',
        }));
        return matrixAnswer({}, { drift });
      },
    });
    await section();
    expect(screen.getByRole('grid').textContent).toContain(
      'Not checked: desired state too old',
    );
    expect(screen.getByRole('grid').textContent).not.toContain('Unknown');
  });

  it('marks the row of a proxy whose key value map differs, not of an excluded one', async () => {
    const map = (kind: 'changed' | 'excluded', proxy: string) => ({
      ...one(kind),
      resourceType: 'keyValueMap' as const,
      scope: 'proxy' as const,
      environment: null,
      name: `${proxy}/m`,
    });
    await render({
      getSpaceMatrix: async () => configured({ cells: [] }),
      ...spaceWith({}, [
        map('changed', 'invoices-api'),
        map('excluded', 'refunds-api'),
      ]),
    });
    await section();
    expect(rowNames()[0]).toContain('invoices-api');
    expect(rowNames().find(n => n.includes('refunds-api'))).not.toContain(
      'Deviation',
    );
  });
});

describe('the differences that belong to no Space', () => {
  const findings = () => [
    { ...one('missing'), name: 'ghost-api' },
    {
      ...one('missing'),
      resourceType: 'apiProduct' as const,
      name: 'shop',
      environment: null,
    },
    {
      ...one('unmanaged'),
      resourceType: 'sharedFlow' as const,
      name: 'unused-flow',
    },
    { ...one('in-sync'), name: 'matching' },
  ];
  const page = (api: Partial<ApigeeExplorerApi>, url = '/') =>
    renderInTestApp(
      <TestApiProvider apis={[[apigeeExplorerApiRef, fakeApi(api)]]}>
        <ExplorerPage />
      </TestApiProvider>,
      { routeEntries: [url] },
    );
  const region = () =>
    screen.findByRole('region', { name: 'Differences in no Space' });

  it('are counted and listed on the page, products and unused shared flows too', async () => {
    await page({
      getUnplacedDrift: async () => unplacedAnswer({}, findings()),
    });
    const section_ = await region();
    expect(section_.textContent).toContain('3 deviations belong to no Space');
    expect(findingsIn(section_)).toEqual([
      'Missing: API proxy ghost-api in dev',
      'Missing: API product shop in the organisation',
      'Not declared: shared flow unused-flow in dev',
    ]);
  });

  it('are listed when no Space is declared', async () => {
    await page({
      listSpaces: async () => ({
        ...spacesAnswer({ status: 'no-spaces', spaces: [] }),
      }),
      getUnplacedDrift: async () => unplacedAnswer({}, findings()),
    });
    expect((await region()).textContent).toContain('3 deviations');
  });

  it('are read page by page', async () => {
    const many = Array.from({ length: 70 }, (_, i) => ({
      ...one('missing'),
      name: `g-${i}`,
    }));
    const read = jest.fn(async (q: { offset?: number }) =>
      unplacedAnswer(
        { page: { limit: 50, offset: q.offset ?? 0, total: 70 } },
        many,
      ),
    );
    await page({ getUnplacedDrift: read });
    const section_ = await region();
    expect(section_.textContent).toContain('1–50 of 70');
    fireEvent.click(
      within(section_).getByRole('button', { name: 'Next differences' }),
    );
    expect(await screen.findByText('51–70 of 70')).toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 50, limit: 50 }),
    );
  });

  it('are paged over what is listed: the unknown and excluded too', async () => {
    const many = [
      ...Array.from({ length: 20 }, (_, i) => ({
        ...one('missing'),
        name: `m-${i}`,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        ...one('excluded'),
        name: `e-${i}`,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        ...one('missing'),
        kind: 'unknown' as const,
        name: `u-${i}`,
      })),
    ];
    await page({ getUnplacedDrift: async () => unplacedAnswer({}, many) });
    expect((await region()).textContent).toContain('of 60');
  });

  it.each([
    [
      'nothing was compared',
      { counts: undefined, reasons: ['nothing-compared' as const] },
      'Not checked',
    ],
    [
      'the desired state is stale',
      { deviations: ['desired-state-stale' as const] },
      'Not checked',
    ],
    [
      'something was not checked',
      { reasons: ['unknown-items' as const] },
      'not everything was checked',
    ],
    [
      'all is clear',
      { allClear: true, reasons: [] },
      'matches what is declared',
    ],
  ])('say so when %s', async (_case, overrides, words) => {
    await page({
      getUnplacedDrift: async () => unplacedAnswer(overrides, []),
    });
    const text = (await region()).textContent!;
    expect(text).toContain(words);
    expect(text.includes('matches what is declared')).toBe(
      words === 'matches what is declared',
    );
  });

  it('say when they cannot be read', async () => {
    await page({
      getUnplacedDrift: async () => {
        throw new Error('boom');
      },
    });
    expect((await region()).textContent).toContain('could not be read');
  });

  it('are not mentioned without a desired state', async () => {
    await page({});
    await screen.findByRole('button', { name: /Payments/ });
    expect(
      screen.queryByRole('region', { name: 'Differences in no Space' }),
    ).toBeNull();
  });

  it('are counted on the page of a Space, the number of them', async () => {
    await render({
      getUnplacedDrift: async () => unplacedAnswer({}, findings()),
    });
    expect(
      await screen.findByText(/3 deviations belong to no Space/),
    ).toBeInTheDocument();
  });

  it('are not said to be none when they were not checked', async () => {
    await render({
      getUnplacedDrift: async () =>
        unplacedAnswer({ reasons: ['nothing-compared'] }, []),
    });
    expect(
      await screen.findByText(/Differences of no Space: not all checked/),
    ).toBeInTheDocument();
  });
});

describe('the card when it cannot say "matches"', () => {
  const answer = (drift?: object, status = 'ok') =>
    ({
      status,
      sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
      ...(drift
        ? {
            drift: {
              status: 'ok',
              deviations: [],
              allClear: false,
              reasons: [],
              warnings: [],
              findings: [],
              ...drift,
            },
          }
        : {}),
    } as any);
  const card = async (getProxy: ApigeeExplorerApi['getProxy']) => {
    await render({ getProxy }, <ProxyCard proxyNames={['a-api']} />);
    await screen.findByText(
      /desired state|Not checked|checked against|not available/i,
    );
    return document.body.textContent!;
  };

  it.each([
    [
      'it matches',
      async () => answer({ allClear: true }),
      'Matches the desired state.',
    ],
    [
      'the proxy is not in the inventory',
      async () => {
        throw new ApigeeApiError('NotFoundError', 'no', 404);
      },
      'Not in the inventory of Apigee: not checked against the desired state.',
    ],
    [
      'the read fails',
      async () => {
        throw new ApigeeApiError('Error', 'no', 500);
      },
      'Whether it differs from the desired state could not be read.',
    ],
    [
      'the drift is unavailable',
      async () =>
        answer({ status: 'unavailable', reasons: ['drift-unavailable'] }),
      'The differences are not available.',
    ],
    [
      'no desired state is configured',
      async () => answer(),
      'No desired state is configured: not checked.',
    ],
    [
      'the inventory is not available',
      async () => answer(undefined, 'collecting'),
      'Not checked: the inventory is not available.',
    ],
    ['nothing says why', async () => answer({}), 'Not checked.'],
  ])('when %s', async (_case, getProxy, words) => {
    const text = await card(getProxy as any);
    expect(text).toContain(words);
    expect(text.includes('Matches the desired state')).toBe(
      words === 'Matches the desired state.',
    );
  });
});

describe('the marks of the matrix', () => {
  const row = (name: string) => ({ kind: 'proxy' as const, name });
  const cell = (name: string, finding: 'unknown' | 'changed') => ({
    kind: 'proxy' as const,
    name,
    environment: 'dev',
    finding,
  });
  const marks = driftMarks(
    {
      status: 'ok',
      deviations: [],
      allClear: false,
      reasons: [],
      cells: [cell('a', 'changed'), cell('b', 'unknown')],
    },
    [],
  );

  it('tell a row with a deviation from one that was not checked', () => {
    expect([...marks.deviating]).toEqual(['proxy/a']);
    expect([...marks.unknown]).toEqual(['proxy/b']);
  });

  it('filter the rows with a deviation', () => {
    const rows = [row('a'), row('b')].map(r => ({
      ...r,
      listed: true,
      revisionSkew: 'no' as const,
      cells: [],
    }));
    const shown = filterRows(
      rows,
      undefined,
      { search: '', show: 'deviation', kind: 'all' },
      marks.deviating,
    );
    expect(shown.map(r => r.name)).toEqual(['a']);
  });
});

describe('the card of a proxy that was not checked', () => {
  const unknown = () => ({
    ...driftFindings().find(f => f.kind === 'changed')!,
    kind: 'unknown' as const,
    environment: 'dev',
    sourceUrl: SCRIPT_URL,
  });

  it('says so per environment, and links no other than a web address', async () => {
    await render(
      {
        getProxy: async () => ({
          status: 'ok',
          sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
          drift: {
            status: 'ok',
            deviations: [],
            allClear: false,
            reasons: ['unknown-items'],
            warnings: [],
            findings: [
              unknown(),
              { ...unknown(), kind: 'changed', environment: 'test' },
            ],
          },
        }),
      },
      <ProxyCard proxyNames={['billing-api']} />,
    );
    expect(await screen.findByText('dev: Not checked')).toBeVisible();
    expect(screen.queryByRole('link', { name: /IaC source/ })).toBeNull();
  });
});

describe('the cells and rows of the matrix', () => {
  const marked = (kind: 'missing' | 'unknown' | 'in-sync') => ({
    getSpaceMatrix: async () => {
      const drift = matrixDrift([]);
      // refunds-api is absent in test and prod.
      drift.cells = [
        {
          kind: 'proxy',
          name: 'refunds-api',
          environment: 'test',
          finding: kind,
        },
      ];
      return matrixAnswer({}, { drift });
    },
  });
  const rowOf = async (kind: 'missing' | 'unknown' | 'in-sync') => {
    await render(marked(kind));
    await section();
    return screen
      .getByRole('rowheader', { name: /refunds-api/ })
      .closest('tr')!;
  };

  it('badges an absent cell that the drift speaks of', async () => {
    const row = await rowOf('missing');
    const cell = within(row).getAllByRole('gridcell')[1];
    expect(cell.textContent).toBe('MissingAbsent');
    expect(cell.querySelector('path')!.closest('svg')).toHaveAttribute(
      'fill',
      '#d0312d',
    );
  });

  it('says of a row that it was not checked', async () => {
    const row = await rowOf('unknown');
    expect(within(row).getByRole('rowheader').textContent).toContain(
      'Not checked',
    );
  });

  it('keeps the red for a deviation', async () => {
    const row = await rowOf('in-sync');
    const cell = within(row).getAllByRole('gridcell')[1];
    expect(cell.querySelector('svg')).toHaveAttribute('fill', 'currentColor');
  });

  it('are not marked when the drift is not available', () => {
    const { drift } = matrixAnswer({}, { drift: matrixDrift() });
    const marks = driftMarks({ ...drift!, status: 'unavailable' }, []);
    expect(marks.cells.size).toBe(0);
    expect(marks.deviating.size).toBe(0);
  });
});

describe('the pages of the differences of no Space', () => {
  it('keep their buttons, and the focus, while a page is read', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...one('missing'),
      name: `g-${i}`,
    }));
    let release: () => void = () => {};
    await renderInTestApp(
      <TestApiProvider
        apis={[
          [
            apigeeExplorerApiRef,
            fakeApi({
              getUnplacedDrift: async q => {
                if (q.offset) {
                  await new Promise<void>(resolve => {
                    release = resolve;
                  });
                }
                return unplacedAnswer(
                  {
                    page: { limit: 50, offset: q.offset ?? 0, total: 120 },
                  },
                  many,
                );
              },
            }),
          ],
        ]}
      >
        <ExplorerPage />
      </TestApiProvider>,
    );
    const next = await screen.findByRole('button', {
      name: 'Next differences',
    });
    next.focus();
    fireEvent.click(next);
    expect(
      screen.getByText('Reading the differences of no Space'),
    ).toBeTruthy();
    expect(next).toBeInTheDocument();
    expect(next).toHaveFocus();
    release();
    expect(await screen.findByText('51–100 of 120')).toBeInTheDocument();
  });
});

describe('the link to the differences of no Space', () => {
  it('goes to where the page is mounted', async () => {
    await renderInTestApp(
      <TestApiProvider
        apis={[
          [
            apigeeExplorerApiRef,
            fakeApi({
              getSpaceMatrix: async () => configured(),
              getUnplacedDrift: async () => unplacedAnswer({}, []),
            }),
          ],
        ]}
      >
        <PagePath.Provider value="/somewhere/apigee">
          <SpaceView spaceId="payments" />
        </PagePath.Provider>
      </TestApiProvider>,
    );
    expect(
      await screen.findByRole('link', { name: 'See them' }),
    ).toHaveAttribute('href', '/somewhere/apigee?organization=example-org');
  });

  it('is not offered when the page is mounted nowhere', async () => {
    await render({
      getUnplacedDrift: async () => unplacedAnswer({}, []),
    });
    await screen.findByText(/belong to no Space/);
    expect(screen.queryByRole('link', { name: 'See them' })).toBeNull();
  });
});
