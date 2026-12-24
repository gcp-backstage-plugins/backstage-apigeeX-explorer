import { createFrontendPlugin } from '@backstage/frontend-plugin-api';
import { APIGEE_EXPLORER_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

/**
 * Frontend plugin of the Apigee explorer (new frontend system).
 *
 * @public
 */
export const apigeeExplorerPlugin = createFrontendPlugin({
  pluginId: APIGEE_EXPLORER_PLUGIN_ID,
  info: { packageJson: () => import('../package.json') },
  extensions: [],
});
