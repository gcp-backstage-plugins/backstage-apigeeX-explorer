import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  APIGEE_EXPLORER_PLUGIN_ID,
  ApigeeExplorerConfig,
  apigeeExplorerPermissions,
  ConfigSection,
  formatConfigIssue,
  readApigeeExplorerConfig,
  RefreshScope,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createApigeeInventoryClient } from './apigee';
import { createRateLimit } from './refresh/rateLimit';
import { RefreshService, type Runner } from './refresh/service';
import { createCiVerifier } from './refresh/verifier';
import type { Knex } from './store/database';
import { raceAbort } from './apigee/abort';
import { runInventory, scheduleInventory } from './collectors/inventory';
import { createCatalogAnnotationsSource } from './sources/catalogAnnotations';
import { createSpacesSource } from './sources/spaces';
import {
  createDesiredStateSource,
  DesiredStateSource,
} from './sources/desiredState';
import { DriftService } from './service/drift';
import { DriftStore } from './store/driftStore';
import { CollectorOffReason, createRouter, RouterOptions } from './router';
import { prepareDatabase } from './store/database';
import { SnapshotStore } from './store/snapshotStore';

/** How long a collection waits for the first read of `spaces.json`, whose proxy names it takes. */
const SPACES_WAIT_MS = 60_000;
const DRIFT_TASK_ID = 'drift';
const REFRESH_TASK_ID = 'refresh';

/** The plugin, with the Apigee client of the caller: the tests serve recorded answers through it. */
export function createApigeeExplorerPlugin(
  overrides: {
    apigeeClient?: typeof createApigeeInventoryClient;
    /** Instead of the bound on the wait for `spaces.json`: the tests. */
    spacesWaitMs?: number;
    /** Instead of the network, for the keys of the CI platforms: the tests. */
    fetch?: typeof fetch;
  } = {},
) {
  const apigeeClient = overrides.apigeeClient ?? createApigeeInventoryClient;
  const spacesWaitMs = overrides.spacesWaitMs ?? SPACES_WAIT_MS;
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
          httpAuth: coreServices.httpAuth,
          permissions: coreServices.permissions,
          permissionsRegistry: coreServices.permissionsRegistry,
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
          httpAuth,
          permissions,
          permissionsRegistry,
        }) {
          permissionsRegistry.addPermissions(apigeeExplorerPermissions);
          let settings: ApigeeExplorerConfig | undefined;
          let invalidSections: ConfigSection[] = [];
          let invalidKeys: string[] = [];
          const storage: RouterOptions['storage'] = {};
          let collectorOff: CollectorOffReason | undefined = 'no-organization';
          let spacesState: RouterOptions['spaces'];
          let desired: DesiredStateSource | undefined;
          let refresh: RouterOptions['refresh'];
          let spacesRead: (() => Promise<{ status: string }>) | undefined;
          let inventoryRead: Runner['run'] | undefined;
          let drift: DriftService | undefined;
          let annotationsState: RouterOptions['annotations'];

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
            const loaded = result.config;
            settings = loaded;
            invalidSections = result.invalidSections;
            invalidKeys = result.issues.map(issue => issue.path);
            // Both sources tell what the annotations change once placed.
            let onSpaces = () => {};
            const spaces = await createSpacesSource({
              onRefresh: () => onSpaces(),
              config: loaded,
              reader: urlReader,
              logger,
              scheduler,
            });
            spacesState = spaces.getSpaces;
            spacesRead = spaces.refresh;
            // Claims are per organisation: without one there is nothing to read them for.
            if (loaded.organizations.length) {
              const annotations = await createCatalogAnnotationsSource({
                spaces: spaces.getSpaces,
                config: loaded,
                catalog,
                auth,
                logger,
                scheduler,
              });
              onSpaces = annotations.reportPlacements;
              annotationsState = () => annotations.getState();
            }
            // The collector needs the organisations and the API it was told to call. Demo mode calls no API.
            if (!loaded.organizations.length) collectorOff = 'no-organization';
            else if (loaded.demo) collectorOff = 'demo-mode';
            else if (invalidSections.includes('apigee')) {
              collectorOff = 'invalid-apigee-section';
            } else collectorOff = undefined;
            // What is stored is served whether or not the collector runs.
            if (loaded.organizations.length) {
              // A database that cannot be reached or migrated stops the collector, not the Backstage backend.
              try {
                const knex = await prepareDatabase(database, logger, reason => {
                  storage.problem = reason;
                });
                if (!knex) collectorOff ??= 'storage-unavailable';
                else {
                  storage.store = new SnapshotStore(knex);
                  const reports = new DriftStore(knex);
                  desired = await createDesiredStateSource({
                    config: loaded,
                    reader: urlReader,
                    logger,
                    scheduler,
                    memory: reports,
                  });
                  // What is kept of an organisation goes with its setting; not when the settings that say it have errors.
                  if (
                    !invalidSections.some(s =>
                      ['drift', 'organizations', 'sources'].includes(s),
                    )
                  ) {
                    const source = desired;
                    await reports
                      .keepOnly(
                        loaded.organizations
                          .map(o => o.name)
                          .filter(
                            name =>
                              source.get(name, new Date()).status !==
                              'not-configured',
                          ),
                      )
                      .catch(error =>
                        logger.warn(
                          `The drift reports of removed settings were not deleted (${
                            (error as Error)?.name
                          })`,
                        ),
                      );
                  }
                  if (desired) {
                    drift = new DriftService({
                      config: loaded,
                      snapshots: storage.store,
                      reports,
                      desired,
                      logger,
                    });
                    const service = drift;
                    // Compares what is stored, whether or not the collector runs; nothing is called.
                    await scheduler.scheduleTask({
                      id: DRIFT_TASK_ID,
                      frequency: { minutes: 1 },
                      timeout: { minutes: 5 },
                      fn: () => service.run(),
                    });
                  }
                  if (!collectorOff) {
                    const inventoryRun: Parameters<typeof scheduleInventory>[2] = {
                      knex,
                      store: storage.store,
                      client: apigeeClient({
                        baseUrl: loaded.apigee.baseUrl,
                        managementPerMinute:
                          loaded.apigee.rateLimits.managementPerMinute,
                        runTimeoutMs:
                          loaded.schedules.inventory.timeoutMinutes * 60_000,
                        logger,
                      }),
                      organizations: loaded.organizations,
                      logger,
                      apiProducts: loaded.drift.compareApiProducts,
                      // `spaces.json` names no organisation: with several, the names of one would make the others
                      // partial, so none is passed.
                      alsoNamedProxies:
                        loaded.organizations.length === 1
                          ? async signal => {
                              await raceAbort(
                                spaces.firstAttempt,
                                AbortSignal.any([
                                  signal,
                                  AbortSignal.timeout(spacesWaitMs),
                                ]),
                              ).catch(() => undefined);
                              const { document } = spaces.getSpaces();
                              return (
                                document?.spaces.flatMap(
                                  s => s.proxies?.map(p => p.name) ?? [],
                                ) ?? []
                              );
                            }
                          : undefined,
                    };
                    await scheduleInventory(
                      scheduler,
                      loaded.schedules.inventory,
                      inventoryRun,
                    );
                    const snapshots = storage.store;
                    inventoryRead = async () => {
                      if (!(await runInventory(inventoryRun))) return 'busy';
                      // The run records its own failures: what it says of the organisations is what counts.
                      for (const { name } of loaded.organizations) {
                        const last = await snapshots.lastRun('inventory', name);
                        if (last?.status === 'failed') {
                          return { errorClass: last.errorClass ?? 'failed' };
                        }
                      }
                      return {};
                    };
                  }
                  if (loaded.refresh.enabled) {
                    refresh = await startRefresh(loaded, knex, {
                      spaces: spacesRead,
                      desired: desired?.refresh,
                      inventory: inventoryRead,
                      drift,
                    });
                  }
                }
              } catch (error) {
                if (!storage.store) storage.problem = 'setup-failed';
                collectorOff ??= 'storage-unavailable';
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
            // Without a database the desired state is still read and checked.
            if (loaded.organizations.length && !desired) {
              await createDesiredStateSource({
                config: loaded,
                reader: urlReader,
                logger,
                scheduler,
              });
            }
            if (loaded.drift.compareApiProducts) {
              logger.info(
                collectorOff
                  ? 'apigeeExplorer.drift.compareApiProducts is on and the collector is off: no API product is read'
                  : 'apigeeExplorer.drift.compareApiProducts is on: the API products are read, and compared where a desired state is configured',
              );
            }
          }

          async function startRefresh(
            loaded: ApigeeExplorerConfig,
            knex: Knex,
            reads: {
              spaces?: () => Promise<{ status: string }>;
              desired?: () => Promise<string | undefined>;
              inventory?: Runner['run'];
              drift?: DriftService;
            },
          ): Promise<RouterOptions['refresh']> {
            // What was read is compared at once, not at the next turn of the drift task.
            const compared = async (errorClass?: string) => {
              await reads.drift?.run();
              return { errorClass };
            };
            const runners: Partial<Record<RefreshScope, Runner>> = {};
            const { spaces, desired: readDesired, inventory } = reads;
            if (spaces) {
              runners.spaces = {
                where: 'local',
                run: async () => {
                  const { status } = await spaces();
                  return compared(status === 'ok' ? undefined : status);
                },
              };
            }
            if (readDesired) {
              runners['desired-state'] = {
                where: 'local',
                run: async () => compared(await readDesired()),
              };
            }
            if (inventory) {
              runners.inventory = {
                where: 'shared',
                run: async () => {
                  const outcome = await inventory();
                  return outcome === 'busy'
                    ? outcome
                    : compared(outcome.errorClass);
                },
              };
            }
            // `usage` joins here with the traffic collection (#34).
            const service = new RefreshService({
              knex,
              runners,
              minIntervalSeconds: loaded.refresh.minIntervalSeconds,
              logger,
            });
            await scheduler.scheduleTask({
              id: REFRESH_TASK_ID,
              // Every instance: the documents it keeps in memory are its own.
              scope: 'local',
              frequency: { seconds: 15 },
              timeout: { minutes: 30 },
              fn: () => service.tick(),
            });
            return {
              service,
              limit: createRateLimit(loaded.refresh.maxRequestsPerMinute),
              ...(loaded.refresh.callers.length
                ? {
                    verify: createCiVerifier({
                      callers: loaded.refresh.callers,
                      fetch: overrides.fetch,
                    }),
                  }
                : {}),
            };
          }

          httpRouter.use(
            createRouter({
              refresh,
              drift,
              config: settings,
              invalidSections,
              invalidKeys,
              logger,
              httpAuth,
              permissions,
              storage,
              collectorOff,
              spaces: spacesState,
              annotations: annotationsState,
            }),
          );
          httpRouter.addAuthPolicy({
            path: '/v1/health',
            allow: 'unauthenticated',
          });
          // Opened only when a CI caller is configured. It opens this one path: every other route keeps the default
          // policy, and the handler checks the caller itself.
          if (refresh?.verify) {
            httpRouter.addAuthPolicy({
              path: '/v1/refresh/ci',
              allow: 'unauthenticated',
            });
          }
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
