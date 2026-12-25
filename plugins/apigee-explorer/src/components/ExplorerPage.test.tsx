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
