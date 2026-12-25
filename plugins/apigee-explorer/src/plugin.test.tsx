import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import { PageBlueprint } from '@backstage/frontend-plugin-api';
import {
  EntityCardBlueprint,
  EntityContentBlueprint,
} from '@backstage/plugin-catalog-react/alpha';
import type { Entity } from '@backstage/catalog-model';
import { screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ApigeeApiError, apigeeExplorerApiRef } from './api';
import { fakeApi } from './testData';

const makeContent = jest.spyOn(EntityContentBlueprint, 'make');
const makeCard = jest.spyOn(EntityCardBlueprint, 'make');
const makePage = jest.spyOn(PageBlueprint, 'make');

const entity = (
  kind: string,
  annotations: Record<string, string> = {},
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name: 'one', annotations },
  spec: {},
});
const SPACE = { 'apigee.googleapis.com/space': 'payments' };
const PROXY = { 'apigee.googleapis.com/proxy-name': 'billing-api' };

const contentParams = () => {
  require('./plugin');
  return (makeContent.mock.calls[0][0] as any).params;
};
const cardParams = () => {
  require('./plugin');
  return (makeCard.mock.calls[0][0] as any).params;
};

async function inApp(element: ReactElement, on: Entity, api = fakeApi()) {
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, api]]}>
      <EntityProvider entity={on}>{element}</EntityProvider>
    </TestApiProvider>,
  );
  return api;
}

describe('the frontend plugin', () => {
  it('is the default export, with its id, a title and an icon for the navigation', () => {
    const { apigeeExplorerPlugin } = require('./plugin');
    expect(require('./index').default).toBe(apigeeExplorerPlugin);
    expect(apigeeExplorerPlugin.pluginId).toBe('apigee-explorer');
    expect(apigeeExplorerPlugin.title).toBe('Apigee explorer');
    expect(apigeeExplorerPlugin.icon).toBeDefined();
  });

  it('has a page of its own, registered for the navigation, in both systems', () => {
    require('./plugin');
    const { params } = makePage.mock.calls[0][0] as any;
    expect(params).toMatchObject({
      path: '/apigee-explorer',
      title: 'Apigee explorer',
    });
    expect(params.routeRef).toBeDefined();
    expect(require('./index').ApigeeExplorerPage).toBeDefined();
  });

  it('offers the tab on a System that carries the Space annotation only', () => {
    const { filter } = contentParams();
    expect(filter(entity('System', SPACE))).toBe(true);
    expect(filter(entity('System'))).toBe(false);
    expect(filter(entity('Component', SPACE))).toBe(false);
  });

  it('offers the card on an API, Component or Resource that names a proxy', () => {
    const { filter } = cardParams();
    for (const kind of ['API', 'Component', 'Resource']) {
      expect(filter(entity(kind, PROXY))).toBe(true);
      expect(filter(entity(kind))).toBe(false);
    }
    expect(filter(entity('System', PROXY))).toBe(false);
  });

  it('new frontend system: the tab loads the Space of the entity, with its organisation', async () => {
    const api = fakeApi();
    await inApp(
      await contentParams().loader(),
      entity('System', {
        ...SPACE,
        'apigee.googleapis.com/organization': 'example-org',
      }),
      api,
    );
    expect(
      await screen.findByRole('heading', { name: 'Payments' }),
    ).toBeInTheDocument();
    expect(api.getSpaceMatrix).toHaveBeenCalledWith(
      'payments',
      expect.objectContaining({ organization: 'example-org' }),
    );
  });

  it('the card names each proxy of the annotation, and says no access', async () => {
    const api = fakeApi({
      getStatus: async () => {
        throw new ApigeeApiError('FORBIDDEN', 'x', 403);
      },
    });
    await inApp(
      await cardParams().loader(),
      entity('API', {
        'apigee.googleapis.com/proxy-name': ' billing-api , refunds-api,',
      }),
      api,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /do not have access/,
    );
    expect(screen.getByText('billing-api')).toBeInTheDocument();
    expect(screen.getByText('refunds-api')).toBeInTheDocument();
  });

  it('new frontend system: the card names the proxies of the entity', async () => {
    await inApp(await cardParams().loader(), entity('Component', PROXY));
    expect(await screen.findByText('billing-api')).toBeInTheDocument();
  });

  it('legacy export: the same tab and card', async () => {
    const {
      EntityApigeeExplorerContent,
      EntityApigeeExplorerCard,
      isApigeeExplorerAvailable,
    } = require('./index');
    expect(isApigeeExplorerAvailable(entity('System', SPACE))).toBe(true);
    expect(isApigeeExplorerAvailable(entity('API', PROXY))).toBe(true);
    expect(isApigeeExplorerAvailable(entity('API'))).toBe(false);
    await inApp(<EntityApigeeExplorerContent />, entity('System', SPACE));
    expect(
      await screen.findByRole('heading', { name: 'Payments' }),
    ).toBeInTheDocument();
    await inApp(<EntityApigeeExplorerCard />, entity('API', PROXY));
    expect(
      await screen.findByRole('heading', { name: 'Apigee API proxies' }),
    ).toBeInTheDocument();
  });

  it('legacy export: without the annotation, says which one is missing', async () => {
    const { EntityApigeeExplorerContent } = require('./index');
    await inApp(<EntityApigeeExplorerContent />, entity('System'));
    expect(
      (await screen.findAllByText(/apigee\.googleapis\.com\/space/)).length,
    ).toBeGreaterThan(0);
  });
});
