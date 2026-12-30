import { EntityProvider } from '@backstage/plugin-catalog-react';
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { screen, waitFor } from '@testing-library/react';
import { apigeeExplorerApiRef } from '../api';
import { fakeApi, statusAnswer } from '../testData';
import { rootRouteRef } from '../routes';
import { DemoNotice } from './DemoNotice';
import { NewSystemSpaceContent } from './EntityViews';
import { ExplorerPage } from './ExplorerPage';
import { ProxyCard } from './ProxyCard';

const demo = () =>
  fakeApi({ getStatus: async () => ({ ...statusAnswer(), demo: true }) });
const show = (node: JSX.Element, api = demo()) =>
  renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      {node}
    </TestApiProvider>,
  );

describe('the demo, told on the page', () => {
  it.each([
    ['the page', <ExplorerPage />],
    ['the card of an entity', <ProxyCard proxyNames={['orders-api']} />],
  ])('says on %s that the data is invented', async (_n, node) => {
    await show(node);
    expect(await screen.findByText('Demo: invented data')).toBeInTheDocument();
  });

  it('says nothing outside the demo, nor when the status cannot be read', async () => {
    for (const api of [
      fakeApi(),
      fakeApi({
        getStatus: async () => {
          throw new Error('down');
        },
      }),
    ]) {
      await show(<DemoNotice />, api);
      await waitFor(() => expect(api.getStatus).toHaveBeenCalled());
      expect(screen.queryByText('Demo: invented data')).toBeNull();
    }
  });

  it('says why a demo asked for shows nothing', async () => {
    await show(
      <ExplorerPage />,
      fakeApi({
        getStatus: async () => ({
          ...statusAnswer(),
          demoProblem: 'The demo data is not in this installation.',
        }),
      }),
    );
    expect(
      await screen.findByText('The demo is not available: nothing is shown'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('The demo data is not in this installation.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Demo: invented data')).toBeNull();
  });

  it('is on the Space tab of an entity', async () => {
    await renderInTestApp(
      <TestApiProvider apis={[[apigeeExplorerApiRef, demo()]]}>
        <EntityProvider
          entity={{
            apiVersion: 'backstage.io/v1alpha1',
            kind: 'System',
            metadata: {
              name: 'orders',
              annotations: { 'apigee.googleapis.com/space': 'orders' },
            },
          }}
        >
          <NewSystemSpaceContent />
        </EntityProvider>
      </TestApiProvider>,
      { mountedRoutes: { '/apigee-explorer': rootRouteRef as any } },
    );
    expect(await screen.findByText('Demo: invented data')).toBeInTheDocument();
  });
});
