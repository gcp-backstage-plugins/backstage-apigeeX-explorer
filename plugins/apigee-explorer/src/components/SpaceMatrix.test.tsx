/** The Space tab of #23, on answers built by the engines (`testData.ts`). */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import type { SpaceMatrixResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { fireEvent, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { useState } from 'react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { COLLECTED_AT, fakeApi, matrixAnswer } from '../testData';
import { SpaceView } from './SpaceView';

async function render(
  answer: SpaceMatrixResponse = matrixAnswer(),
  api = fakeApi({ getSpaceMatrix: async () => answer }),
) {
  const rendered = await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <SpaceView spaceId="payments" />
    </TestApiProvider>,
  );
  return { api, ...rendered };
}

const table = () => screen.findByRole('grid', { name: /Payments/ });
const rowOf = (name: string) =>
  screen.getByRole('rowheader', { name: new RegExp(name) }).closest('tr')!;
/** The cells of a row, in the order of the columns. */
const cells = (name: string) =>
  within(rowOf(name))
    .getAllByRole('gridcell')
    .map(cell => cell.textContent);
const rowNames = () =>
  screen.queryAllByRole('rowheader').map(header => header.textContent);
const freshness = (
  overrides: Partial<NonNullable<SpaceMatrixResponse['freshness']>>,
) => ({ ...matrixAnswer().freshness!, ...overrides });
const about = () => screen.getByRole('region', { name: 'About this data' });
const allowedRegion = () =>
  screen.getByRole('region', { name: 'Allowed environments' });

describe('the matrix', () => {
  it('has one row per proxy and one column per environment, as the answer says', async () => {
    await render();
    await table();
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(
      ['Name', 'dev', 'test', 'prod'],
    );
    expect(cells('billing-api')).toEqual([
      expect.stringContaining('Revision 3'),
      expect.stringContaining('Revision 2'),
      expect.stringContaining('Revision 2'),
    ]);
    expect(cells('billing-api')[0]).toContain('2026-01-02');
    expect(rowOf('billing-api').textContent).toContain('Revisions differ');
    expect(cells('refunds-api').slice(1)).toEqual(['Absent', 'Absent']);
    expect(rowOf('common-security').textContent).toContain('Shared flow');
    expect(screen.getByText(/Data from 2026-01-15 08:30 UTC/)).toBeVisible();
  });

  it('tells an environment that was not read from an absence, and shows old data as old', async () => {
    const answer = matrixAnswer();
    for (const row of answer.matrix!.rows) {
      row.cells[2] = {
        environment: 'prod',
        status: 'unknown',
        reason: 'environment-not-collected',
      };
      row.revisionSkew = 'unknown';
    }
    answer.matrix!.environments[2] = { name: 'prod', collected: false };
    answer.freshness = freshness({
      coverage: 'partial',
      notCheckedEnvironments: ['prod'],
      staleEnvironments: [
        {
          environment: 'prod',
          collectedAt: '2025-12-31T00:00:00.000Z',
          errorClass: 'ApigeeAuthError',
        },
      ],
      warnings: ['partial', 'environments-not-checked', 'environments-stale'],
    });
    answer.staleDeployments = [
      {
        environment: 'prod',
        collectedAt: '2025-12-31T00:00:00.000Z',
        kind: 'proxy',
        name: 'billing-api',
        revision: '1',
      },
    ];
    await render(answer);
    await table();
    expect(cells('billing-api')[2]).toBe(
      'Not readOld data of 2025-12-31: revision 1',
    );
    // Old data that does not name the proxy claims nothing about it.
    expect(cells('refunds-api')[2]).toBe('Not read');
    expect(about()).toHaveTextContent(/partial/);
    expect(about()).toHaveTextContent(/Not read: prod/);
    expect(about()).toHaveTextContent(
      /prod was last read 2025-12-31.*ApigeeAuthError/,
    );
  });

  it.each([
    ['collector-off', /collector is off/],
    ['last-run-failed', /last collection failed \(ApigeeRequestError/],
    ['outdated', /is old/],
  ] as const)('says %s', async (warning, text) => {
    await render(
      matrixAnswer(
        {},
        {
          freshness: freshness({
            warnings: [warning],
            lastRun: {
              status: 'failed',
              startedAt: COLLECTED_AT,
              errorClass: 'ApigeeRequestError',
              warningCounts: [],
            },
          }),
        },
      ),
    );
    await table();
    expect(about()).toHaveTextContent(text);
  });

  it.each([
    ['collecting', /A source was not read yet: what is shown/],
    ['unavailable', /A source cannot be read: what is shown/],
  ] as const)(
    'shows what a %s answer holds, and says it is not complete',
    async (status, text) => {
      await render(
        matrixAnswer(
          { allowed: ['dev', 'test', 'prod'] },
          {
            status,
            sources: {
              spaces: { status: 'ok' },
              annotations: {
                status: status === 'collecting' ? 'loading' : 'unavailable',
              },
            },
          },
        ),
      );
      await table();
      expect(screen.getByText(text)).toBeVisible();
      expect(about()).toHaveTextContent(/catalog annotations/);
      expect(allowedRegion()).toHaveTextContent(/not everything was checked/i);
    },
  );

  it('says when a source of the Spaces is old', async () => {
    await render(
      matrixAnswer(
        {},
        {
          sources: {
            spaces: { status: 'invalid-update' },
            annotations: { status: 'stale' },
          },
        },
      ),
    );
    await table();
    expect(about()).toHaveTextContent(/spaces\.json/);
    expect(about()).toHaveTextContent(/catalog annotations/);
  });

  it('shows the conflicts, the ignored exceptions and the unassigned proxies', async () => {
    await render(
      matrixAnswer(
        {},
        {
          conflicts: [
            {
              proxy: 'shared-name',
              spaces: ['orders', 'payments'],
              layer: 'name',
            },
          ],
          overrides: {
            overridden: [],
            joined: [],
            ignoredExceptions: [
              {
                proxy: 'billing-api',
                entity: 'component:default/x',
                reason: 'not-accepted',
              },
            ],
          },
        },
      ),
    );
    await table();
    expect(screen.getByText(/shared-name \(orders, payments\)/)).toBeVisible();
    expect(
      screen.getByText(/billing-api.*component:default\/x/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/2 proxies of the organisation are in no Space/),
    ).toBeVisible();
    expect(screen.getByText(/legacy-api, probe-api/)).toBeVisible();
  });

  it.each([
    [
      'the read fails',
      async () => {
        throw new ApigeeApiError('NETWORK', 'x');
      },
    ],
    [
      'the answer does not know',
      async () => ({
        ...(await fakeApi().listSpaces({})),
        status: 'collecting' as const,
        unassigned: undefined,
        unassignedCount: undefined,
      }),
    ],
  ])(
    'says it cannot tell the unassigned proxies when %s',
    async (_name, listSpaces) => {
      await render(matrixAnswer(), fakeApi({ listSpaces }));
      await table();
      expect(
        await screen.findByText(/proxies in no Space are not known/),
      ).toBeVisible();
      expect(screen.queryByText(/are in no Space:/)).not.toBeInTheDocument();
    },
  );

  it('lists the resources of each environment on demand', async () => {
    await render();
    await table();
    const button = screen.getByRole('button', {
      name: /environment resources/,
    });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByText(/Target servers: backend/)).toHaveLength(3);
    expect(
      screen.getAllByText(/PreProxyFlowHook: common-security/),
    ).toHaveLength(3);
  });

  it('explains how proxies are assigned when the Space has none', async () => {
    const answer = matrixAnswer();
    answer.matrix!.rows = [];
    answer.page.total = 0;
    await render(answer);
    expect(await screen.findByText(/No proxy is in this Space/)).toBeVisible();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });
});

// #125.
describe('the allowed environments', () => {
  it('tells a deployment outside them in words and with an icon', async () => {
    await render(matrixAnswer({ allowed: ['dev'] }));
    await table();
    const [dev, test] = within(rowOf('billing-api')).getAllByRole('gridcell');
    expect(test).toHaveTextContent('Outside allowed environments');
    expect(test.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(dev).not.toHaveTextContent('Outside');
    expect(allowedRegion()).toHaveTextContent(/4 deployments outside/);
    expect(allowedRegion()).toHaveTextContent(
      'billing-api in test (revision 2)',
    );
  });

  it('marks every cell, also beyond the findings the answer lists', async () => {
    const answer = matrixAnswer({ allowed: ['dev'] });
    answer.environmentRestriction!.findings =
      answer.environmentRestriction!.findings.slice(0, 1);
    await render(answer);
    await table();
    const [, , prod] = within(rowOf('invoices-api')).getAllByRole('gridcell');
    expect(prod).toHaveTextContent('Outside allowed environments');
    fireEvent.click(screen.getByRole('button', { name: /All rows/ }));
    fireEvent.click(
      await screen.findByRole('option', { name: /Outside allowed/ }),
    );
    expect(rowNames()).toEqual([
      expect.stringContaining('billing-api'),
      expect.stringContaining('invoices-api'),
    ]);
  });

  it('says none was found only when everything was checked', async () => {
    await render(matrixAnswer({ allowed: ['dev', 'test', 'prod'] }));
    await table();
    expect(allowedRegion()).toHaveTextContent(
      /No deployment outside.*everything was checked/,
    );
  });

  it.each([
    [
      'a partial check',
      (a: SpaceMatrixResponse) => {
        a.environmentRestriction!.coverage = 'partial';
        a.environmentRestriction!.notCheckedEnvironments = ['qa'];
      },
      /Not checked: qa/,
    ],
    [
      'a proxy in conflict',
      (a: SpaceMatrixResponse) => {
        a.environmentRestriction!.coverage = 'partial';
        a.environmentRestriction!.notCheckedProxies = [
          { proxy: 'shared-name', reason: 'conflict' },
        ];
      },
      /shared-name.*not checked: conflict/i,
    ],
    [
      'old data',
      (a: SpaceMatrixResponse) => {
        a.freshness!.warnings = ['last-run-failed'];
      },
      /not complete or not current/,
    ],
    [
      'an unknown environment name',
      (a: SpaceMatrixResponse) => {
        a.environmentRestriction!.warnings = [
          {
            code: 'unknown-environment',
            space: 'payments',
            path: '/spaces/0/allowedEnvironments/1',
          },
        ];
      },
      /"test" is not an environment the collection knows/,
    ],
  ])('never says all is fine with %s', async (_name, change, text) => {
    const answer = matrixAnswer({ allowed: ['dev', 'test', 'prod'] });
    change(answer);
    await render(answer);
    await table();
    expect(allowedRegion()).toHaveTextContent(text);
    expect(allowedRegion()).toHaveTextContent(/not everything was checked/i);
    expect(allowedRegion()).not.toHaveTextContent('everything was checked.');
  });
});

const search = (text: string) =>
  fireEvent.change(screen.getByRole('searchbox', { name: /Search/ }), {
    target: { value: text },
  });
const counted = () => screen.getByRole('status', { name: 'Rows' });

describe('search and filters', () => {
  it('keeps the matching rows and counts them', async () => {
    await render();
    await table();
    expect(counted()).toHaveTextContent('4 of 4 rows');
    search('BILL');
    expect(rowNames()).toEqual([expect.stringContaining('billing-api')]);
    expect(counted()).toHaveTextContent('1 of 4 rows');
    search('zzz');
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.getByText('No row matches.')).toBeVisible();
  });

  it.each([
    [/Revisions differ/, ['billing-api']],
    [/Absent somewhere/, ['refunds-api']],
    [/Outside allowed/, ['billing-api', 'invoices-api']],
  ])('filters on %s', async (choice, expected) => {
    await render(matrixAnswer({ allowed: ['dev'] }));
    await table();
    fireEvent.click(screen.getByRole('button', { name: /All rows/ }));
    fireEvent.click(await screen.findByRole('option', { name: choice }));
    expect(rowNames()).toEqual(
      expected.map(name => expect.stringContaining(name)),
    );
  });
});

describe('many rows', () => {
  const environments = Array.from({ length: 10 }, (_, i) => `env-${i}`);

  it('loads every page, draws one at a time, and searches them all', async () => {
    const full = matrixAnswer({ proxies: 1200, environments });
    const total = full.matrix!.rows.length;
    const api = fakeApi({
      getSpaceMatrix: async (_id, query) => ({
        ...full,
        matrix: {
          ...full.matrix!,
          rows: full.matrix!.rows.slice(
            query.offset ?? 0,
            (query.offset ?? 0) + 1000,
          ),
        },
        page: { limit: 1000, offset: query.offset ?? 0, total },
      }),
    });
    await render(full, api);
    await table();
    expect(api.getSpaceMatrix).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole('rowheader')).toHaveLength(50);
    expect(screen.getByText(`Rows 1–50 of ${total}`)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Next rows' }));
    expect(screen.getByText(`Rows 51–100 of ${total}`)).toBeVisible();
    search('service-1199');
    expect(rowNames()).toEqual([expect.stringContaining('service-1199-api')]);
  }, 30_000);

  it('draws 500 rows by 10 environments within the bound', async () => {
    const answer = matrixAnswer({ proxies: 500, environments });
    const started = performance.now();
    await render(answer);
    await table();
    expect(screen.getAllByRole('gridcell')).toHaveLength(500);
    expect(performance.now() - started).toBeLessThan(5000);
  }, 30_000);

  it('starts again when the data changes between two pages', async () => {
    const full = matrixAnswer({ proxies: 3 });
    const page = (offset: number, revision: string) => ({
      ...full,
      revision,
      matrix: {
        ...full.matrix!,
        rows: full.matrix!.rows.slice(offset, offset + 2),
      },
      page: { limit: 2, offset, total: 4 },
    });
    const api = fakeApi();
    api.getSpaceMatrix
      .mockResolvedValueOnce(page(0, 'r0'))
      .mockResolvedValueOnce(page(2, 'r1'))
      .mockResolvedValueOnce(page(0, 'r1'))
      .mockResolvedValueOnce(page(2, 'r1'));
    await render(full, api);
    await table();
    expect(api.getSpaceMatrix).toHaveBeenCalledTimes(4);
    expect(screen.getAllByRole('rowheader')).toHaveLength(4);
  });
});

it('shows no table of the Space left while the next one is read', async () => {
  const api = fakeApi({
    getSpaceMatrix: (id: string) =>
      id === 'payments'
        ? Promise.resolve(matrixAnswer())
        : new Promise<SpaceMatrixResponse>(() => {}),
  });
  function Switch() {
    const [space, setSpace] = useState('payments');
    return (
      <>
        <button
          type="button"
          data-testid="switch"
          onClick={() => setSpace('b')}
        >
          switch
        </button>
        <SpaceView spaceId={space} />
      </>
    );
  }
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <Switch />
    </TestApiProvider>,
  );
  await table();
  fireEvent.click(screen.getByTestId('switch'));
  expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  expect(screen.queryByText('billing-api')).not.toBeInTheDocument();
});

it('has no accessibility violation that jsdom can see', async () => {
  const { baseElement } = await render(
    matrixAnswer(
      { allowed: ['dev'] },
      { freshness: freshness({ warnings: ['partial'] }) },
    ),
  );
  await table();
  await screen.findByText(/in no Space/);
  fireEvent.click(
    screen.getByRole('button', { name: /environment resources/ }),
  );
  const result = await axe.run(baseElement, {
    // jsdom draws nothing: contrast is checked in a browser. `region` is the job of the application's page.
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  expect(result.violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
}, 30_000);
