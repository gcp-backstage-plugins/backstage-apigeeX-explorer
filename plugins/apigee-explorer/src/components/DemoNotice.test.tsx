import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { screen, waitFor } from '@testing-library/react';
import { apigeeExplorerApiRef } from '../api';
import { fakeApi, statusAnswer } from '../testData';
import { DemoNotice } from './DemoNotice';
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
});
