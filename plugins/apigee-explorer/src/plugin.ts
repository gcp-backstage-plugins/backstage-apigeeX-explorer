import {
  createApiFactory as createLegacyApiFactory,
  createComponentExtension,
  createPlugin,
  discoveryApiRef as legacyDiscoveryApiRef,
  fetchApiRef as legacyFetchApiRef,
} from '@backstage/core-plugin-api';
import {
  ApiBlueprint,
  createApiFactory,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import {
  EntityCardBlueprint,
  EntityContentBlueprint,
} from '@backstage/plugin-catalog-react/alpha';
import { APIGEE_EXPLORER_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createElement } from 'react';
import { apigeeExplorerApiRef, ApigeeExplorerClient } from './api';
import { isProxyEntity, isSpaceEntity } from './entity';
import { icon } from './icon';

const api = ApiBlueprint.make({
  params: defineParams =>
    defineParams(
      createApiFactory({
        api: apigeeExplorerApiRef,
        deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
        factory: deps => new ApigeeExplorerClient(deps),
      }),
    ),
});

const spaceTab = EntityContentBlueprint.make({
  params: {
    path: '/apigee',
    title: 'Apigee',
    filter: isSpaceEntity,
    loader: () =>
      import('./components/EntityViews').then(m =>
        createElement(m.EntitySpaceContent),
      ),
  },
});

const proxyCard = EntityCardBlueprint.make({
  params: {
    filter: isProxyEntity,
    loader: () =>
      import('./components/EntityViews').then(m =>
        createElement(m.EntityProxyCard),
      ),
  },
});

/**
 * Frontend plugin of the Apigee explorer (new frontend system).
 *
 * @public
 */
export const apigeeExplorerPlugin = createFrontendPlugin({
  pluginId: APIGEE_EXPLORER_PLUGIN_ID,
  title: 'Apigee explorer',
  icon,
  info: { packageJson: () => import('../package.json') },
  extensions: [api, spaceTab, proxyCard],
});

/**
 * The same plugin for applications on the legacy frontend system.
 *
 * @public
 */
export const apigeeExplorerLegacyPlugin = createPlugin({
  id: APIGEE_EXPLORER_PLUGIN_ID,
  apis: [
    createLegacyApiFactory({
      api: apigeeExplorerApiRef,
      deps: {
        discoveryApi: legacyDiscoveryApiRef,
        fetchApi: legacyFetchApiRef,
      },
      factory: deps => new ApigeeExplorerClient(deps),
    }),
  ],
});

/**
 * The Space tab of a `System`, for the legacy `EntityLayout`.
 *
 * @public
 */
export const EntityApigeeExplorerContent = apigeeExplorerLegacyPlugin.provide(
  createComponentExtension({
    name: 'EntityApigeeExplorerContent',
    component: {
      lazy: () =>
        import('./components/EntityViews').then(m => m.EntitySpaceContent),
    },
  }),
);

/**
 * The card of an entity that names API proxies, for the legacy `EntityLayout`.
 *
 * @public
 */
export const EntityApigeeExplorerCard = apigeeExplorerLegacyPlugin.provide(
  createComponentExtension({
    name: 'EntityApigeeExplorerCard',
    component: {
      lazy: () =>
        import('./components/EntityViews').then(m => m.EntityProxyCard),
    },
  }),
);
