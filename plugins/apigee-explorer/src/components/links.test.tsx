/** Action links (#24): only the adopter's templates, on the card and in the matrix, and the owner. */
import { configApiRef } from '@backstage/core-plugin-api';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import {
  mockApis,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import type { ProxyResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { fakeApi, matrixAnswer } from '../testData';
import { ProxyCard } from './ProxyCard';
import { SpaceView } from './SpaceView';

const LINKS = {
  Traffic: 'https://console.example.com/o/{organization}/p/{proxy}',
  Deployment:
    'https://console.example.com/o/{organization}/e/{environment}/p/{proxy}?r={revision}',
  Bad: ['javascript', 'alert(1)'].join(':'),
};

const proxyAnswer = (name: string): ProxyResponse => {
  const row = matrixAnswer().matrix!.rows.find(r => r.name === name)!;
  return {
    status: 'ok',
    organization: 'example-org',
    sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
    proxy: {
      name,
      listed: true,
      revisions: ['1', '2', '3'],
      environments: ['dev', 'test', 'prod'],
      row,
      revisionInfo: [],
      space: { status: 'assigned', space: 'payments' },
      spaceOwner: 'group:default/team-a',
      ignoredExceptions: [],
      staleDeployments: [],
    },
  };
};

const render = (ui: JSX.Element, links: object | undefined, api = fakeApi()) =>
  renderInTestApp(
    <TestApiProvider
      apis={[
        [apigeeExplorerApiRef, api],
        [
          configApiRef,
          mockApis.config({
            data: links ? { apigeeExplorer: { links } } : {},
          }),
        ],
      ]}
    >
      {ui}
    </TestApiProvider>,
    { mountedRoutes: { '/catalog/:namespace/:kind/:name': entityRouteRef } },
  );

const card = (links?: object, names = ['billing-api']) =>
  render(
    <ProxyCard proxyNames={names} />,
    links,
    fakeApi({
      getProxy: async name => {
        if (name === 'nobody') {
          throw new ApigeeApiError('NotFoundError', 'Unknown API proxy', 404);
        }
        return proxyAnswer(name);
      },
    }),
  );

const hrefs = () =>
  screen
    .queryAllByRole('link')
    .map(a => a.getAttribute('href'))
    .filter(h => h!.startsWith('https://') || h!.startsWith('javascript'));

describe('the card of a proxy', () => {
  it('says where it is deployed, with the links of the templates and the owner', async () => {
    await card(LINKS);
    expect(await screen.findByText(/dev: revision 3/)).toBeVisible();
    expect(screen.getByText(/prod: revision 2/)).toBeVisible();
    const traffic = screen.getByRole('link', { name: 'Traffic: billing-api' });
    expect(traffic).toHaveAttribute(
      'href',
      'https://console.example.com/o/example-org/p/billing-api',
    );
    expect(traffic).toHaveAttribute('target', '_blank');
    expect(traffic.getAttribute('rel')).toContain('noopener');
    expect(
      screen.getByRole('link', { name: 'Deployment: billing-api in dev' }),
    ).toHaveAttribute(
      'href',
      'https://console.example.com/o/example-org/e/dev/p/billing-api?r=3',
    );
    expect(screen.getByRole('link', { name: /team-a/ })).toHaveAttribute(
      'href',
      '/catalog/default/group/team-a',
    );
    expect(hrefs().every(h => h!.startsWith('https://'))).toBe(true);
    expect(screen.queryByText(/Bad/)).toBeNull();
  });

  it('has no console link and no error with no template', async () => {
    await card();
    expect(await screen.findByText(/dev: revision 3/)).toBeVisible();
    expect(hrefs()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says of an unknown proxy that it is not found, beside the known one', async () => {
    await card(LINKS, ['billing-api', 'nobody']);
    const items = await screen.findAllByRole('listitem');
    const unknown = items.find(i => i.textContent!.startsWith('nobody'))!;
    await within(unknown).findByText(/Not in the inventory of Apigee/);
    expect(within(unknown).queryByRole('link')).toBeNull();
  });

  it('has no axe violation', async () => {
    const { baseElement } = await card(LINKS);
    await screen.findByText(/dev: revision 3/);
    const result = await axe.run(baseElement, {
      rules: { region: { enabled: false } },
    });
    expect(result.violations).toEqual([]);
  });
});

describe('the matrix', () => {
  it('links the proxy, each deployment of it, and the owner; no shared flow', async () => {
    await render(<SpaceView spaceId="payments" />, LINKS);
    await screen.findByRole('grid', { name: /Payments/ });
    expect(
      screen.getByRole('link', { name: 'Traffic: billing-api' }),
    ).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Deployment: billing-api in test' }),
    ).toHaveAttribute(
      'href',
      'https://console.example.com/o/example-org/e/test/p/billing-api?r=2',
    );
    // Absent: nothing to open.
    expect(
      screen.queryByRole('link', { name: 'Deployment: refunds-api in prod' }),
    ).toBeNull();
    expect(screen.queryByRole('link', { name: /common-security/ })).toBeNull();
    expect(screen.getByRole('link', { name: /team-a/ })).toBeVisible();
  });

  it('has no link with no template, the owner apart', async () => {
    await render(<SpaceView spaceId="payments" />, undefined);
    await screen.findByRole('grid', { name: /Payments/ });
    expect(hrefs().filter(h => h!.includes('console'))).toEqual([]);
  });
});
