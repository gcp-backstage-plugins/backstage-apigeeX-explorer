/**
 * Old or missing data never looks fine: each state of an answer, against each place of the screens that could say or
 * suggest that all is well.
 */
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import type {
  SpaceMatrixResponse,
  SpacesResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { screen } from '@testing-library/react';
import { apigeeExplorerApiRef } from '../api';
import { fakeApi, matrixAnswer, spacesAnswer } from '../testData';
import { ExplorerPage } from './ExplorerPage';
import { SpaceView } from './SpaceView';

type Answer = SpaceMatrixResponse | SpacesResponse;
type Freshness = NonNullable<SpaceMatrixResponse['freshness']>;

const freshness = (
  warnings: Freshness['warnings'],
  overrides: Partial<Freshness> = {},
): Freshness => ({ ...matrixAnswer().freshness!, warnings, ...overrides });

const spaces = (status: string) => (a: Answer) => {
  a.sources = {
    ...a.sources,
    spaces: { status: status as Answer['sources']['spaces']['status'] },
  };
};
const annotations = (status: string) => (a: Answer) => {
  a.sources = {
    ...a.sources,
    annotations: {
      status: status as Answer['sources']['annotations']['status'],
    },
  };
};
const warned =
  (warnings: Freshness['warnings'], more: Partial<Freshness> = {}) =>
  (a: Answer) => {
    a.freshness = freshness(warnings, more);
  };

const STATES: Array<[string, (a: Answer) => void]> = [
  ['collector off', warned(['collector-off'])],
  ['failed run', warned(['last-run-failed'])],
  ['outdated', warned(['outdated'])],
  ['partial inventory', warned(['partial'])],
  [
    'environment not checked',
    warned(['environments-not-checked'], {
      notCheckedEnvironments: ['qa'],
    }),
  ],
  [
    'stale environment',
    warned(['environments-stale'], {
      staleEnvironments: [
        { environment: 'qa', collectedAt: '2026-01-01T00:00:00.000Z' },
      ],
    }),
  ],
  ['spaces.json stale', spaces('stale')],
  ['spaces.json invalid', spaces('invalid-update')],
  ['spaces.json too large', spaces('too-large')],
  ['spaces.json refused', spaces('refused')],
  ['sources section invalid', spaces('invalid-configuration')],
  ['spaces.json loading', spaces('loading')],
  ['catalog stale', annotations('stale')],
  ['catalog unavailable', annotations('unavailable')],
  ['catalog loading', annotations('loading')],
  [
    'answer not ok',
    (a: Answer) => {
      a.status = 'collecting';
    },
  ],
];

const inApp = (element: JSX.Element, api = fakeApi()) =>
  renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      {element}
    </TestApiProvider>,
  );

describe.each(STATES)('%s', (_name, change) => {
  it('the Space says it, and does not say that all was checked', async () => {
    const answer = matrixAnswer({ allowed: ['dev', 'test', 'prod'] });
    change(answer);
    await inApp(
      <SpaceView spaceId="payments" />,
      fakeApi({ getSpaceMatrix: async () => answer }),
    );
    const restriction = await screen.findByRole('region', {
      name: 'Allowed environments',
    });
    expect(restriction).toHaveTextContent(/not everything was checked/i);
    expect(restriction).not.toHaveTextContent('everything was checked.');
    expect(restriction.querySelector('[data-status="success"]')).toBeNull();
    expect(
      screen.getByRole('region', { name: 'About this data' }),
    ).toBeInTheDocument();
  });

  it('an empty Space says that it may miss proxies', async () => {
    const answer = matrixAnswer();
    answer.matrix!.rows = [];
    answer.page.total = 0;
    change(answer);
    await inApp(
      <SpaceView spaceId="payments" />,
      fakeApi({ getSpaceMatrix: async () => answer }),
    );
    expect(await screen.findByText(/No proxy is in this Space/)).toBeVisible();
    expect(screen.getByText(/this may not be the whole list/)).toBeVisible();
  });

  it('the page without a chosen Space says it', async () => {
    const answer = spacesAnswer();
    change(answer);
    await inApp(<ExplorerPage />, fakeApi({ listSpaces: async () => answer }));
    expect(
      await screen.findByRole('region', { name: 'About this data' }),
    ).toBeInTheDocument();
  });
});

it('a complete and current Space says nothing of the sort', async () => {
  const answer = matrixAnswer({ allowed: ['dev', 'test', 'prod'] });
  answer.matrix!.rows = [];
  answer.page.total = 0;
  await inApp(
    <SpaceView spaceId="payments" />,
    fakeApi({ getSpaceMatrix: async () => answer }),
  );
  expect(await screen.findByText(/everything was checked\./)).toBeVisible();
  expect(
    screen
      .getByRole('region', { name: 'Allowed environments' })
      .querySelector('[data-status="success"]'),
  ).not.toBeNull();
  expect(screen.queryByText(/may not be the whole list/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'About this data' })).toBeNull();
});
