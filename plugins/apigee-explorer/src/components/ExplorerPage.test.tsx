/** The page of the plugin, the target of its navigation entry. */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { fireEvent, screen } from '@testing-library/react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { fakeApi, spacesAnswer } from '../testData';
import { ExplorerPage } from './ExplorerPage';

async function render(api = fakeApi(), url = '/') {
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <ExplorerPage />
    </TestApiProvider>,
    { routeEntries: [url] },
  );
  return api;
}

describe('the Apigee explorer page', () => {
  it('lists the Spaces and opens one', async () => {
    const api = await render();
    expect(
      await screen.findByRole('heading', { name: 'Apigee explorer' }),
    ).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Payments/ }));
    expect(
      await screen.findByRole('grid', { name: /Payments/ }),
    ).toBeInTheDocument();
    expect(api.getSpaceMatrix).toHaveBeenCalledWith(
      'payments',
      expect.anything(),
    );
    expect(screen.getByRole('button', { name: /Payments/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('opens the Space of its address', async () => {
    await render(fakeApi(), '/?space=payments');
    expect(
      await screen.findByRole('grid', { name: /Payments/ }),
    ).toBeInTheDocument();
  });

  it.each([
    ['no-spaces', /No Space is declared/],
    ['collecting', /first collection has not finished/],
    ['unavailable', /cannot be read/],
    ['not-configured', /not configured/],
  ] as const)('says %s', async (status, text) => {
    await render(
      fakeApi({
        listSpaces: async () => spacesAnswer({ status, spaces: [] }),
      }),
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('lists what an incomplete answer holds, and says it is not complete', async () => {
    await render(
      fakeApi({
        listSpaces: async () => spacesAnswer({ status: 'collecting' }),
      }),
    );
    expect(
      await screen.findByRole('button', { name: /Payments/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/A source was not read yet/)).toBeVisible();
  });

  it('says it has no access', async () => {
    await render(
      fakeApi({
        listSpaces: async () => {
          throw new ApigeeApiError('FORBIDDEN', 'x', 403);
        },
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /do not have access/,
    );
  });
});

it('shows the proxies in no Space and their ignored exceptions', async () => {
  await render(
    fakeApi({
      listSpaces: async () =>
        spacesAnswer({
          ignoredExceptions: [
            {
              proxy: 'legacy-api',
              entity: 'component:default/legacy',
              reason: 'not-accepted',
            },
          ],
          ignoredExceptionCount: 1,
        }),
    }),
  );
  expect(
    await screen.findByText(/legacy-api.*component:default\/legacy/),
  ).toBeInTheDocument();
  expect(screen.getByText(/legacy-api, probe-api/)).toBeVisible();
});

it('reads the Spaces again when the matrix was read on newer data', async () => {
  const api = fakeApi();
  api.listSpaces.mockResolvedValueOnce(spacesAnswer({ revision: 'r0' }, 2));
  api.listSpaces.mockResolvedValue(spacesAnswer({ revision: 'r1' }, 3));
  await render(api, '/?space=payments');
  expect(
    await screen.findByRole('button', { name: /Payments · 3 proxies/ }),
  ).toBeInTheDocument();
});

it('reads them again once only for one revision', async () => {
  const api = fakeApi({
    listSpaces: async () => spacesAnswer({ revision: 'r0' }),
  });
  await render(api, '/?space=payments');
  await screen.findByRole('grid', { name: /Payments/ });
  await new Promise(resolve => setTimeout(resolve, 100));
  // Another Space and back, read on the same data: the list is not asked for again.
  fireEvent.click(screen.getByRole('button', { name: /Orders/ }));
  await screen.findByRole('grid', { name: /Payments/ });
  fireEvent.click(screen.getByRole('button', { name: /Payments/ }));
  await screen.findByRole('grid', { name: /Payments/ });
  await new Promise(resolve => setTimeout(resolve, 100));
  // The page's reads ask for whole pages; the Space's asks for one Space, for the unassigned proxies.
  expect(
    api.listSpaces.mock.calls.filter(c => c[0].limit === 1000),
  ).toHaveLength(2);
});

it('lists the Spaces of every page', async () => {
  const api = fakeApi({
    listSpaces: async query => {
      const all = spacesAnswer();
      return {
        ...all,
        spaces: all.spaces.slice(query.offset ?? 0, (query.offset ?? 0) + 1),
        page: { limit: 1, offset: query.offset ?? 0, total: 2 },
      };
    },
  });
  await render(api);
  expect(
    await screen.findByRole('button', { name: /Payments/ }),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Orders/ })).toBeInTheDocument();
});

it('keeps the organisation when a Space is chosen', async () => {
  const api = await render(fakeApi(), '/?organization=example-org');
  fireEvent.click(await screen.findByRole('button', { name: /Payments/ }));
  await screen.findByRole('grid', { name: /Payments/ });
  expect(api.getSpaceMatrix).toHaveBeenCalledWith(
    'payments',
    expect.objectContaining({ organization: 'example-org' }),
  );
});
