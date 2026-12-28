/** The page of the plugin, one route reference per frontend system. */
import { createRouteRef as createLegacyRouteRef } from '@backstage/core-plugin-api';
import { createRouteRef } from '@backstage/frontend-plugin-api';
import { APIGEE_EXPLORER_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

export const rootRouteRef = createRouteRef();

export const legacyRootRouteRef = createLegacyRouteRef({
  id: APIGEE_EXPLORER_PLUGIN_ID,
});
