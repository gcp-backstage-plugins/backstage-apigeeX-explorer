/** "Refresh now" in the Space tab (#31): what is offered, what is said while it runs, and nothing that is not known. */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import type { RefreshRun } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import axe from 'axe-core';
import {
  ApigeeApiError,
  ApigeeExplorerApi,
  apigeeExplorerApiRef,
} from '../../api';
import {
  driftAnswer,
  fakeApi,
  matrixAnswer,
  matrixDrift,
  statusAnswer,
  usageAnswer,
} from '../../testData';
import { SpaceView } from '../SpaceView';
import { refreshTiming } from './RefreshAction';

jest.setTimeout(30_000);

beforeAll(() => {
  refreshTiming.pollMs = 20;
  refreshTiming.rereadMs = 150;
});

const offered = () => ({
  ...statusAnswer(),
  refresh: {
    scopes: ['inventory' as const, 'spaces' as const, 'desired-state' as const],
  },
});
const run = (change: Partial<RefreshRun> = {}): RefreshRun => ({
  id: 'r1',
  scope: 'inventory',
  state: 'running',
  requestedAt: '2026-01-15T09:00:00.000Z',
  startedAt: '2026-01-15T09:00:00.000Z',
  ...change,
});

async function render(overrides: Partial<ApigeeExplorerApi> = {}) {
  const api = fakeApi({
    getStatus: async () => offered(),
    requestRefresh: async () => ({ runId: 'r1', coalesced: false }),
    getRefreshRun: async () => run(),
    ...overrides,
  });
  const rendered = await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <SpaceView spaceId="payments" />
    </TestApiProvider>,
  );
  await screen.findByRole('grid', { name: /Payments/ });
  return { api, ...rendered };
}
const button = () => screen.findByRole('button', { name: /^Refresh now/ });
const press = async () => fireEvent.click(await button());
const said = (text: RegExp) =>
  waitFor(() =>
    expect(screen.getByRole('status', { name: 'Refresh' })).toHaveTextContent(
      text,
    ),
  );
/** A run that is what the test says at each read. */
function scripted(first: RefreshRun) {
  const now = { run: first as RefreshRun | Error };
  return {
    now,
    getRefreshRun: async () => {
      if (now.run instanceof Error) throw now.run;
      return now.run;
    },
  };
}
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};
afterEach(() => setHidden(false));

describe('the action', () => {
  it('is absent when the backend does not offer it, or its status cannot be read', async () => {
    await render({ getStatus: async () => statusAnswer() });
    expect(screen.queryByRole('button', { name: /Refresh now/ })).toBeNull();
  });

  it('is absent when the status cannot be read', async () => {
    await render({
      getStatus: async () => {
        throw new ApigeeApiError('NETWORK', 'no');
      },
    });
    expect(screen.queryByRole('button', { name: /Refresh now/ })).toBeNull();
  });

  it('says what it reads, among what the backend offers', async () => {
    await render();
    await button();
    const region = screen.getByRole('region', { name: 'Refresh' });
    expect(region).toHaveTextContent(
      /Apigee inventory, spaces\.json, the desired state/,
    );
    expect(region).not.toHaveTextContent(/traffic/i);
  });

  it('lists the sources in one order, the inventory first', async () => {
    const { api } = await render({
      getStatus: async () => ({
        ...statusAnswer(),
        refresh: { scopes: ['desired-state', 'spaces', 'inventory'] },
      }),
    });
    await press();
    await waitFor(() =>
      expect(api.requestRefresh).toHaveBeenCalledWith('inventory'),
    );
  });

  it('asks for the scope chosen', async () => {
    const { api } = await render();
    await button();
    fireEvent.click(screen.getByRole('button', { name: /What to read again/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'spaces.json' }));
    await press();
    await waitFor(() =>
      expect(api.requestRefresh).toHaveBeenCalledWith('spaces'),
    );
  });
});

describe('a run is followed to its end', () => {
  it('says each step, then reads the page again, with the filter and the focus kept', async () => {
    const s = scripted(
      run({ state: 'queued', startsAt: '2026-01-15T09:05:12.345Z' }),
    );
    let collected = '2026-01-15T08:30:00.000Z';
    const { api } = await render({
      getRefreshRun: s.getRefreshRun,
      getSpaceMatrix: async () => {
        const answer = matrixAnswer();
        answer.freshness = { ...answer.freshness!, collectedAt: collected };
        return answer;
      },
    });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search a name' }), {
      target: { value: 'billing' },
    });
    (await button()).focus();
    await press();
    await said(/Waiting for the minimum interval: not before 09:05:13 UTC/);
    s.now.run = run();
    await said(/Reading the Apigee inventory/);
    const reads = api.getSpaceMatrix.mock.calls.length;
    collected = '2026-01-15T09:06:00.000Z';
    s.now.run = run({ state: 'succeeded', endedAt: collected });
    await said(
      /Done: the Apigee inventory was read again, and the page shows it/,
    );
    expect(
      await screen.findByText(/Data from 2026-01-15 09:06 UTC/),
    ).toBeVisible();
    expect(api.getSpaceMatrix.mock.calls.length).toBeGreaterThan(reads);
    expect(
      screen.getByRole('searchbox', { name: 'Search a name' }),
    ).toHaveValue('billing');
    expect(document.activeElement).toBe(await button());
    // It reads no more once over.
    const polled = api.getRefreshRun.mock.calls.length;
    await new Promise(r => setTimeout(r, 80));
    expect(api.getRefreshRun.mock.calls.length).toBe(polled);
  });

  it('says it joins a run already asked for', async () => {
    await render({
      requestRefresh: async () => ({ runId: 'r1', coalesced: true }),
    });
    await press();
    await said(/already asked for: this one joins it/);
  });

  it('says it waits for the run that is reading', async () => {
    await render({
      getRefreshRun: async () => run({ state: 'queued', afterCurrent: true }),
    });
    await press();
    await said(/A reading is under way: the next one starts after it/);
  });

  it('shows the class of a failure, and keeps the data', async () => {
    await render({
      getRefreshRun: async () =>
        run({ state: 'failed', errorClass: 'ApigeeAuthError' }),
    });
    await press();
    await said(/reading failed: Apigee refused the access.*previous data/);
    expect(
      screen.getByRole('status', { name: 'Refresh' }),
    ).not.toHaveTextContent('ApigeeAuthError');
    expect(screen.getByText(/Data from 2026-01-15 08:30 UTC/)).toBeVisible();
  });

  it('says the reading is done even when the page cannot read it', async () => {
    const s = scripted(run());
    let broken = false;
    await render({
      getRefreshRun: s.getRefreshRun,
      getSpaceMatrix: async () => {
        if (broken) throw new ApigeeApiError('NETWORK', 'no');
        return matrixAnswer();
      },
    });
    await press();
    await said(/Reading/);
    broken = true;
    s.now.run = run({ state: 'succeeded' });
    await said(/Done, but the page could not read the new data: reload it/);
    expect(screen.getByRole('grid', { name: /Payments/ })).toBeVisible();
  });
});

describe('what is not known is not said', () => {
  it('after an answer to the request that was lost', async () => {
    await render({
      requestRefresh: async () => {
        throw new ApigeeApiError('NETWORK', 'no');
      },
    });
    await press();
    await said(/Not known whether the request was received/);
  });

  it('when the run cannot be read for a moment, then is', async () => {
    const s = scripted(run());
    await render({ getRefreshRun: s.getRefreshRun });
    await press();
    await said(/Reading the Apigee inventory/);
    s.now.run = new ApigeeApiError('NETWORK', 'no');
    await said(/did not answer.*last known: reading/);
    s.now.run = run({ state: 'succeeded' });
    await said(/Done/);
  });

  it('when the run cannot be read for long: it can be looked at again', async () => {
    const s = scripted(run());
    s.now.run = new ApigeeApiError('HTTP_502', 'no', 502);
    const { api } = await render({ getRefreshRun: s.getRefreshRun });
    await press();
    await said(/Not known how the reading ended/);
    const polled = api.getRefreshRun.mock.calls.length;
    s.now.run = run({ state: 'succeeded' });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await said(/Done/);
    expect(api.getRefreshRun.mock.calls.length).toBeGreaterThan(polled);
  });

  it('when the run is no longer kept', async () => {
    await render({
      getRefreshRun: async () => {
        throw new ApigeeApiError('NotFoundError', 'Unknown run', 404);
      },
    });
    await press();
    await said(/Not known how the reading ended: it is no longer kept/);
  });
});

describe('a refusal', () => {
  it('for too soon disables the action for the time given, without losing it', async () => {
    const { api } = await render({
      requestRefresh: async () => {
        throw new ApigeeApiError('TOO_MANY_REQUESTS', 'Try later', 429, {
          retryAfterSeconds: 30,
        });
      },
    });
    (await button()).focus();
    await press();
    await said(/Not possible yet: try again in 30 s/);
    // The time left counts down on the button: the announced sentence does not change every second.
    await screen.findByRole(
      'button',
      { name: 'Refresh now (in 29 s)' },
      { timeout: 3000 },
    );
    await said(/try again in 30 s/);
    expect(await button()).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(await button());
    await press();
    expect(api.requestRefresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, /do not have the permission apigee-explorer\.refresh/],
    [404, /not available on this backend/],
    [400, /scope is unknown/],
  ])('of status %i is said', async (status, text) => {
    await render({
      requestRefresh: async () => {
        throw new ApigeeApiError('X', 'The scope is unknown', status);
      },
    });
    await press();
    await said(text);
  });
});

describe('a hidden tab', () => {
  it('reads nothing until it is shown again', async () => {
    const s = scripted(run());
    const { api } = await render({ getRefreshRun: s.getRefreshRun });
    await press();
    await said(/Reading/);
    setHidden(true);
    await new Promise(r => setTimeout(r, 40));
    const polled = api.getRefreshRun.mock.calls.length;
    const read = api.getSpaceMatrix.mock.calls.length;
    s.now.run = run({ state: 'succeeded' });
    await new Promise(r => setTimeout(r, 120));
    expect(api.getRefreshRun.mock.calls.length).toBe(polled);
    expect(api.getSpaceMatrix.mock.calls.length).toBe(read);
    setHidden(false);
    await said(/Done/);
    await waitFor(() =>
      expect(api.getSpaceMatrix.mock.calls.length).toBeGreaterThan(read),
    );
  });
});

describe('accessibility', () => {
  it('has no axe violation while a run is followed', async () => {
    const { baseElement } = await render();
    await press();
    await said(/Reading/);
    const result = await axe.run(baseElement, {
      rules: { region: { enabled: false } },
    });
    expect(result.violations).toEqual([]);
  });
});

const answerReadAt = (collectedAt: string, spacesAt?: string) => {
  const answer = matrixAnswer();
  answer.freshness = { ...answer.freshness!, collectedAt };
  answer.sources = {
    ...answer.sources,
    spaces: { status: 'ok', fetchedAt: spacesAt },
  };
  return answer;
};
const statusText = () => screen.getByRole('status', { name: 'Refresh' });

describe('"the page shows it" is said only of data as recent as the run', () => {
  const done = run({
    state: 'succeeded',
    startedAt: '2026-01-15T09:00:00.000Z',
  });

  it('says it may take a few seconds over old data, reads once more, and says it then', async () => {
    let collected = '2026-01-15T08:30:00.000Z';
    const { api } = await render({
      getRefreshRun: async () => done,
      getSpaceMatrix: async () => answerReadAt(collected),
    });
    await press();
    await said(/was read again; it may take a few seconds to show here/);
    expect(statusText()).not.toHaveTextContent('the page shows it');
    const reads = api.getSpaceMatrix.mock.calls.length;
    collected = '2026-01-15T09:00:05.000Z';
    await said(/and the page shows it/);
    expect(api.getSpaceMatrix.mock.calls.length).toBe(reads + 1);
  });

  it('reads once more only, and keeps saying what it knows', async () => {
    const { api } = await render({
      getRefreshRun: async () => done,
      getSpaceMatrix: async () => answerReadAt('2026-01-15T08:30:00.000Z'),
    });
    const before = api.getSpaceMatrix.mock.calls.length;
    await press();
    await new Promise(r => setTimeout(r, 500));
    expect(api.getSpaceMatrix.mock.calls.length).toBe(before + 2);
    expect(statusText()).toHaveTextContent('it may take a few seconds');
  });

  it.each([
    ['spaces', 'spaces.json'],
    ['desired-state', 'the desired state'],
  ] as const)(
    'compares %s with the time its own data was read',
    async (scope, name) => {
      await render({
        getRefreshRun: async () => ({ ...done, scope }),
        getSpaceMatrix: async () =>
          answerReadAt('2026-01-15T08:30:00.000Z', '2026-01-15T09:00:01.000Z'),
        getSpaceDrift: async () => ({
          ...driftAnswer(),
          desired: {
            ...driftAnswer().desired!,
            fetchedAt: '2026-01-15T09:00:01.000Z',
          },
        }),
      });
      await button();
      fireEvent.click(
        screen.getByRole('button', { name: /What to read again/ }),
      );
      fireEvent.click(
        await screen.findByRole('option', {
          name: scope === 'spaces' ? 'spaces.json' : 'Desired state',
        }),
      );
      await press();
      await said(/and the page shows it/);
      expect(statusText()).toHaveTextContent(name);
    },
  );
});

describe('the states nothing held', () => {
  it.each([
    [401, /your session has expired/],
    [403, /you may no longer read it/],
  ])('says why a run can no longer be read (%i)', async (status, text) => {
    await render({
      getRefreshRun: async () => {
        throw new ApigeeApiError('X', 'no', status);
      },
    });
    await press();
    await said(text);
  });

  it('keeps the focus on the action when "Check again" goes', async () => {
    const s = scripted(run());
    s.now.run = new ApigeeApiError('HTTP_502', 'no', 502);
    await render({ getRefreshRun: s.getRefreshRun });
    await press();
    await said(/Not known how the reading ended/);
    const again = screen.getByRole('button', { name: 'Check again' });
    again.focus();
    s.now.run = run();
    fireEvent.click(again);
    await said(/Reading the Apigee inventory/);
    expect(document.activeElement).toBe(await button());
  });

  it('says a run was given up, never its code', async () => {
    await render({
      getRefreshRun: async () =>
        run({ state: 'failed', errorClass: 'abandoned' }),
    });
    await press();
    await said(/reading was given up: it took too long/);
    expect(statusText()).not.toHaveTextContent('abandoned');
  });

  it('asks for one read of a run at a time, however often the tab is shown', async () => {
    let calls = 0;
    await render({
      getRefreshRun: () => {
        calls += 1;
        return new Promise(() => {});
      },
    });
    await press();
    await waitFor(() => expect(calls).toBe(1));
    setHidden(false);
    setHidden(false);
    await new Promise(r => setTimeout(r, 60));
    expect(calls).toBe(1);
  });

  it('reads no run once the Space is left', async () => {
    let answer!: () => void;
    let calls = 0;
    const rendered = await render({
      getRefreshRun: () => {
        calls += 1;
        return new Promise(resolve => {
          answer = () => resolve(run());
        });
      },
    });
    await press();
    await waitFor(() => expect(calls).toBe(1));
    rendered.unmount();
    await act(async () => answer());
    await new Promise(r => setTimeout(r, 80));
    expect(calls).toBe(1);
  });

  it('keeps the differences shown, and says they are read again, after a refresh', async () => {
    let held = false;
    const { api } = await render({
      getRefreshRun: async () => run({ state: 'succeeded' }),
      getSpaceMatrix: async () => {
        return matrixAnswer({}, { drift: matrixDrift() });
      },
      getSpaceDrift: () => {
        if (held) return new Promise(() => {});
        return Promise.resolve(driftAnswer());
      },
    });
    const panel = await screen.findByRole('region', { name: 'Drift' });
    held = true;
    await press();
    expect(await screen.findByText('Reading the differences')).toBeVisible();
    expect(panel).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Drift' })).toBeInTheDocument();
    expect(api.getSpaceDrift.mock.calls.length).toBeGreaterThan(1);
  });

  it('offers nothing when the backend offers no source', async () => {
    await render({
      getStatus: async () => ({ ...statusAnswer(), refresh: { scopes: [] } }),
    });
    expect(screen.queryByRole('region', { name: 'Refresh' })).toBeNull();
  });
});

describe('the traffic follows the data of the Space', () => {
  const listing = (name: string) =>
    usageAnswer({
      status: 'ok',
      rules: [{ id: 'dead', windowDays: 90, severity: 'high' }],
      environments: [],
      proxies: [
        {
          name,
          candidate: true,
          unusedIn: ['prod'],
          usedIn: [],
          environments: [
            {
              environment: 'prod',
              status: 'dead',
              severity: 'high',
              lastCallDate: null,
              dataCoverageDays: 90,
              windows: { '90': { requests: 0, errors: 0 } },
            },
          ],
        },
      ],
      page: { limit: 200, offset: 0, total: 1 },
    });

  async function followed(scope: string, second: () => Promise<any>) {
    let revision = 'one';
    let reads = 0;
    const s = scripted(run());
    const rendered = await render({
      getStatus: async () => ({ ...offered(), usage: { enabled: true } }),
      getRefreshRun: s.getRefreshRun,
      getSpaceMatrix: async () => ({ ...matrixAnswer(), revision }),
      getSpaceUsage: async () => {
        reads++;
        return reads === 1 ? listing('old-api') : second();
      },
    });
    const panel = await screen.findByRole('region', {
      name: 'Traffic and unused proxies',
    });
    await within(panel).findAllByText(/old-api/);
    fireEvent.click(screen.getByRole('button', { name: /What to read again/ }));
    fireEvent.click(await screen.findByRole('option', { name: scope }));
    await press();
    await said(/Reading/);
    expect(rendered.api.getSpaceUsage).toHaveBeenCalledTimes(1);
    revision = 'two';
    s.now.run = run({ state: 'succeeded' });
    await waitFor(() =>
      expect(rendered.api.getSpaceUsage).toHaveBeenCalledTimes(2),
    );
    return { ...rendered, panel };
  }

  it.each(['spaces.json', 'Apigee inventory'])(
    'reads it again once after %s, the former list kept and said so',
    async scope => {
      let answer!: (value: unknown) => void;
      const t = await followed(
        scope,
        () =>
          new Promise(resolve => {
            answer = resolve;
          }),
      );
      expect(within(t.panel).getAllByText(/old-api/)[0]).toBeVisible();
      expect(t.panel).toHaveTextContent(
        /of the data read before; it is being read again/,
      );
      await act(async () => answer(listing('new-api')));
      await within(t.panel).findAllByText(/new-api/);
      expect(within(t.panel).queryByText(/old-api/)).toBeNull();
      expect(t.panel).not.toHaveTextContent(/of the data read before/);
      expect(t.api.getSpaceUsage).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the former list, and says so, when it cannot be read again', async () => {
    const t = await followed('spaces.json', async () => {
      throw new ApigeeApiError('NETWORK', 'no');
    });
    await waitFor(() =>
      expect(t.panel).toHaveTextContent(
        /of the data read before: it could not be read again/,
      ),
    );
    expect(within(t.panel).getAllByText(/old-api/)[0]).toBeVisible();
  });
});
