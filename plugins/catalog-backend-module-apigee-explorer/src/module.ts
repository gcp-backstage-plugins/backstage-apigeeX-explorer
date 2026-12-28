import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import { readApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeEntityProvider } from './provider';
import { inventoryReader } from './read';

/**
 * Optional catalog module: the Apigee EntityProvider (ADR 0005 §3). Off unless
 * `apigeeExplorer.catalogProvider.enabled`.
 *
 * @public
 */
export const catalogModuleApigeeExplorer = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'apigee-explorer',
  register(reg) {
    reg.registerInit({
      deps: {
        catalog: catalogProcessingExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        auth: coreServices.auth,
        discovery: coreServices.discovery,
      },
      async init({ catalog, config, logger, scheduler, auth, discovery }) {
        const result = readApigeeExplorerConfig(
          config.getOptional('apigeeExplorer'),
        );
        if (!result.configured) return;
        // Said here as well: the backend plugin may run elsewhere.
        for (const issue of result.issues) {
          if (issue.section === 'catalogProvider') {
            logger.warn(`${issue.path}: ${issue.message}`);
          }
        }
        const { catalogProvider: settings, organizations } = result.config;
        if (!settings.enabled) return;
        const read = inventoryReader({ auth, discovery });
        for (const { name } of organizations) {
          catalog.addEntityProvider(
            new ApigeeEntityProvider({
              organization: name,
              read,
              emitUnassigned: settings.emitUnassigned,
              defaultOwner: settings.defaultOwner,
              logger,
              schedule: run =>
                scheduler.scheduleTask({
                  id: `apigee-explorer-entities:${name}`,
                  frequency: { minutes: settings.frequencyMinutes },
                  timeout: { minutes: 10 },
                  // The backend plugin starts beside the catalog: the first read waits a little for it.
                  initialDelay: { seconds: 30 },
                  fn: run,
                }),
            }),
          );
        }
      },
    });
  },
});
