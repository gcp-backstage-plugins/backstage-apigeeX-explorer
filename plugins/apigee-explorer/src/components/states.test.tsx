/** The states of #22: no access, session, not found, network, and a retry. */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { fireEvent, screen } from '@testing-library/react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { fakeApi, matrixAnswer } from '../testData';
import { SpaceView } from './SpaceView';

async function render(api = fakeApi()) {
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <SpaceView spaceId="payments" />
    </TestApiProvider>,
  );
  return api;
}

const failing = (error: unknown) =>
  fakeApi({
    getSpaceMatrix: async () => {
      throw error;
    },
  });

describe('a Space that cannot be loaded', () => {
  it.each([
    [new ApigeeApiError('FORBIDDEN', 'Not allowed', 403), /do not have access/],
    [new ApigeeApiError('HTTP_401', 'x', 401), /session has expired/],
    [
      new ApigeeApiError('NOT_FOUND', 'Unknown Space', 404),
      /No Space "payments"/,
    ],
    [new ApigeeApiError('NETWORK', 'x'), /could not be reached/],
    [new ApigeeApiError('INTERNAL', 'Internal error', 500), /INTERNAL/],
  ])('says why: %s', async (error, text) => {
    await render(failing(error));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('retries', async () => {
    const api = fakeApi();
    api.getSpaceMatrix.mockRejectedValueOnce(
      new ApigeeApiError('NETWORK', 'x'),
    );
    api.getSpaceMatrix.mockResolvedValue(matrixAnswer());
    await render(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('heading', { name: 'Payments' }),
    ).toBeInTheDocument();
  });

  it('asks which organisation when the API says there are several', async () => {
    const api = fakeApi({
      getSpaceMatrix: async (_id, query) => {
        if (!query?.organization) {
          throw new ApigeeApiError('INVALID_REQUEST', 'x', 400, {
            organizations: ['org-a', 'org-b'],
          });
        }
        return matrixAnswer();
      },
    });
    await render(api);
    fireEvent.click(await screen.findByRole('button', { name: 'org-b' }));
    expect(
      await screen.findByRole('heading', { name: 'Payments' }),
    ).toBeInTheDocument();
    expect(api.getSpaceMatrix).toHaveBeenLastCalledWith(
      'payments',
      expect.objectContaining({ organization: 'org-b' }),
    );
  });
});

describe('the states of an answer', () => {
  it.each([
    ['collecting', /first collection has not finished/],
    ['not-configured', /not configured/],
    ['unavailable', /cannot be read/],
    ['no-spaces', /No Space is declared/],
  ] as const)('%s is told, without a table', async (status, text) => {
    await render(
      fakeApi({
        getSpaceMatrix: async () =>
          matrixAnswer(
            {},
            {
              status,
              matrix: undefined,
              space: undefined,
              freshness: undefined,
            },
          ),
      }),
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });
});
