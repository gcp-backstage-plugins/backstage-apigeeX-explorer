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
import { createApigeeInventoryClient } from './apigee';
import { scheduleInventory } from './collectors/inventory';
import { createCatalogAnnotationsSource } from './sources/catalogAnnotations';
import { createSpacesSource } from './sources/spaces';
import { prepareDatabase } from './store/database';
import { SnapshotStore } from './store/snapshotStore';

/** The plugin, with the Apigee client of the caller: the tests serve recorded answers through it. */
export function createApigeeExplorerPlugin(
  overrides: {
    apigeeClient?: typeof createApigeeInventoryClient;
  } = {},
) {
  const apigeeClient = overrides.apigeeClient ?? createApigeeInventoryClient;
  return createBackendPlugin({
    pluginId: APIGEE_EXPLORER_PLUGIN_ID,
    register(env) {
      env.registerInit({
        deps: {
          httpRouter: coreServices.httpRouter,
          config: coreServices.rootConfig,
          logger: coreServices.logger,
          database: coreServices.database,
          scheduler: coreServices.scheduler,
          urlReader: coreServices.urlReader,
          auth: coreServices.auth,
          catalog: catalogServiceRef,
        },
        async init({
          httpRouter,
          config,
          logger,
          database,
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
              logger.error(
                `Invalid configuration, ${formatConfigIssue(issue)}`,
              );
            }
            const { config: settings, invalidSections } = result;
            // Served by the REST API of LOT-011. Both sources tell what the annotations change once placed.
            let onSpaces = () => {};
            const spaces = await createSpacesSource({
              onRefresh: () => onSpaces(),
              config: settings,
              reader: urlReader,
              logger,
              scheduler,
            });
            // Claims are per organisation: without one there is nothing to read them for.
            if (settings.organizations.length) {
              const annotations = await createCatalogAnnotationsSource({
                spaces: spaces.getSpaces,
                config: settings,
                catalog,
                auth,
                logger,
                scheduler,
              });
              onSpaces = annotations.reportPlacements;
            }
            // The collector needs the organisations and the API it was told to call. Demo mode calls no API.
            if (
              !settings.demo &&
              settings.organizations.length &&
              !invalidSections.includes('apigee')
            ) {
              // A database that cannot be reached or migrated stops the collector, not the Backstage backend.
              try {
                const knex = await prepareDatabase(database, logger);
                if (knex) {
                  await scheduleInventory(
                    scheduler,
                    settings.schedules.inventory,
                    {
                      knex,
                      store: new SnapshotStore(knex),
                      client: apigeeClient({
                        baseUrl: settings.apigee.baseUrl,
                        managementPerMinute:
                          settings.apigee.rateLimits.managementPerMinute,
                        runTimeoutMs:
                          settings.schedules.inventory.timeoutMinutes * 60_000,
                        logger,
                      }),
                      organizations: settings.organizations,
                      logger,
                    },
                  );
                }
              } catch (error) {
                const reason =
                  error instanceof Error ? error.message : String(error);
                logger.error(
                  `The database is not usable, the inventory is not collected until a restart: ${reason.slice(
                    0,
                    500,
                  )}`,
                );
              }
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
}

/**
 * Backend plugin of the Apigee explorer (New Backend System).
 *
 * @public
 */
export const apigeeExplorerPlugin = createApigeeExplorerPlugin();
