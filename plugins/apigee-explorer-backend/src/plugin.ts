import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  APIGEE_EXPLORER_PLUGIN_ID,
  formatConfigIssue,
  readApigeeExplorerConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { Router } from 'express';
import { createCatalogAnnotationsSource } from './sources/catalogAnnotations';
import { createSpacesSource } from './sources/spaces';

/**
 * Backend plugin of the Apigee explorer (New Backend System).
 *
 * @public
 */
export const apigeeExplorerPlugin = createBackendPlugin({
  pluginId: APIGEE_EXPLORER_PLUGIN_ID,
  register(env) {
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        urlReader: coreServices.urlReader,
        auth: coreServices.auth,
        catalog: catalogServiceRef,
      },
      async init({
        httpRouter,
        config,
        logger,
        scheduler,
        urlReader,
        auth,
        catalog,
      }) {
        // An invalid section is logged by key and leaves only what depends on it off (ADR 0004 §6); the plugin
        // itself always starts.
        const result = readApigeeExplorerConfig(
          config.getOptional('apigeeExplorer'),
        );
        if (!result.configured) {
          logger.warn(
            'apigeeExplorer is not configured: the plugin starts and does nothing until the section exists',
          );
        } else {
          for (const issue of result.issues) {
            logger.error(`Invalid configuration, ${formatConfigIssue(issue)}`);
          }
          // Served by the REST API of LOT-011. Both sources tell what the annotations change once placed.
          let onSpaces = () => {};
          const spaces = await createSpacesSource({
            onRefresh: () => onSpaces(),
            config: result.config,
            reader: urlReader,
            logger,
            scheduler,
          });
          // Claims are per organisation: without one there is nothing to read them for.
          if (result.config.organizations.length) {
            const annotations = await createCatalogAnnotationsSource({
              spaces: spaces.getSpaces,
              config: result.config,
              catalog,
              auth,
              logger,
              scheduler,
            });
            onSpaces = annotations.reportPlacements;
          }
        }

        const router = Router();
        router.get('/health', (_req, res) => {
          res.json({ status: 'ok' });
        });
        httpRouter.use(router);
      },
    });
  },
});
