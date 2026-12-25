/** Drift on the screens (LOT-020), on answers built by the engines (`testData.ts`). */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import {
  driftReasonSchema,
  SpaceDriftResponse,
  SpaceMatrixResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { fireEvent, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { apigeeExplorerApiRef, ApigeeExplorerApi } from '../../api';
import {
  driftAnswer,
  driftFindings,
  fakeApi,
  matrixAnswer,
  matrixDrift,
} from '../../testData';
import { ProxyCard } from '../ProxyCard';
import { SpaceView } from '../SpaceView';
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

const section = () => screen.findByRole('region', { name: 'Drift' });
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
    const one = driftFindings().find(f => f.kind === 'changed')!;
    const same = driftFindings().find(f => f.kind === 'excluded')!;
    const many = [
      ...Array.from({ length: 30 }, (_, i) => ({ ...same, name: `e-${i}` })),
      ...Array.from({ length: 60 }, (_, i) => ({ ...one, name: `c-${i}` })),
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
    expect(document.body.textContent).toContain('Unknown');
    expect(document.body.textContent).not.toContain('matches what is declared');
    // Nothing compared is not "0 deviations".
    expect(drift.textContent).toContain('no deviation can be counted');
    expect(drift.textContent).not.toContain('Deviations:');
    expect(drift.textContent).not.toContain('by environment');
  });

  it('never says it matches unless the API says all is clear', async () => {
    const none = driftFindings().filter(f => f.kind === 'in-sync');
    await render({
      getSpaceDrift: async () => driftAnswer({ allClear: false }, none),
    });
    const drift = await section();
    expect(drift.textContent).toContain('the comparison is not complete');
    expect(drift.textContent).not.toContain('matches what is declared');
  });

  it('says it matches when all is clear', async () => {
    const none = driftFindings().filter(f => f.kind === 'in-sync');
    await render({
      getSpaceDrift: async () => driftAnswer({ allClear: true }, none),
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
    const none = driftFindings().filter(f => f.kind === 'in-sync');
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
          none,
        ),
    });
    const text = (await section()).textContent!;
    expect(text).toContain('spaces.json could not be read again');
    expect(text).toContain('The catalog annotations could not be read again');
    expect(text).toContain('Something this Space shares deviates');
    expect(text).toContain('API products are declared and not compared');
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
