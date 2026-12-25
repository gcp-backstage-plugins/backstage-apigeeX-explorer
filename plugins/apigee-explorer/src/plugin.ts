import {
  createApiFactory as createLegacyApiFactory,
  createComponentExtension,
  createPlugin,
  createRoutableExtension,
  createRouteRef as createLegacyRouteRef,
  discoveryApiRef as legacyDiscoveryApiRef,
  fetchApiRef as legacyFetchApiRef,
} from '@backstage/core-plugin-api';
import {
  ApiBlueprint,
  createApiFactory,
  createFrontendPlugin,
  createRouteRef,
  discoveryApiRef,
  fetchApiRef,
  PageBlueprint,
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

const rootRouteRef = createRouteRef();

/** The page of the plugin: it is what gives it an entry in the navigation of the application. */
const page = PageBlueprint.make({
  params: {
    path: '/apigee-explorer',
    title: 'Apigee explorer',
    routeRef: rootRouteRef,
    loader: () =>
      import('./components/ExplorerPage').then(m =>
        createElement(m.ExplorerPage),
      ),
  },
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
  routes: { root: rootRouteRef },
  extensions: [api, page, spaceTab, proxyCard],
});

const legacyRootRouteRef = createLegacyRouteRef({
  id: APIGEE_EXPLORER_PLUGIN_ID,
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
  routes: { root: legacyRootRouteRef },
});

/**
 * The page of the plugin for the legacy frontend system: mount it at `/apigee-explorer`.
 *
 * @public
 */
export const ApigeeExplorerPage = apigeeExplorerLegacyPlugin.provide(
  createRoutableExtension({
    name: 'ApigeeExplorerPage',
    component: () =>
      import('./components/ExplorerPage').then(m => m.ExplorerPage),
    mountPoint: legacyRootRouteRef,
  }),
);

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
