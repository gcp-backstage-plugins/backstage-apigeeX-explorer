import { createApigeeUsageSource } from './apigee';
import { scheduleUsage } from './collectors/usage';
import { windowsOf } from './service/usage';
import { UsageStore } from './store/usageStore';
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
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createApigeeInventoryClient } from './apigee';
import { createRateLimit } from './refresh/rateLimit';
import { buildRunners } from './refresh/runners';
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
import { Demo, DemoRefused, prepareDemo, refuseOtherData } from './demo/demo';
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
    /** Instead of the Analytics API: the tests and the demo. */
    usageSource?: typeof createApigeeUsageSource;
    /** Where the demo data is, instead of looking for it: the tests. */
    demoData?: string;
    /** Keeps the collector off and serves what is stored: the tests of the answers on seeded data. */
    collectorOff?: CollectorOffReason;
  } = {},
) {
  const apigeeClient = overrides.apigeeClient ?? createApigeeInventoryClient;
  const spacesWaitMs = overrides.spacesWaitMs ?? SPACES_WAIT_MS;
  const usageSource = overrides.usageSource ?? createApigeeUsageSource;
  return createBackendPlugin({
    pluginId: APIGEE_EXPLORER_PLUGIN_ID,
    register(env) {
      env.registerInit({
        deps: {
          httpRouter: coreServices.httpRouter,
          config: coreServices.rootConfig,
          lifecycle: coreServices.lifecycle,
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
          lifecycle,
        }) {
          permissionsRegistry.addPermissions(apigeeExplorerPermissions);
          let settings: ApigeeExplorerConfig | undefined;
          let invalidSections: ConfigSection[] = [];
          let invalidKeys: string[] = [];
          const storage: RouterOptions['storage'] = {};
          let collectorOff: CollectorOffReason | undefined = 'no-organization';
          let demoProblem: string | undefined;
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
            let loaded = result.config;
            let clientFactory = apigeeClient;
            let usageFactory = usageSource;
            if (loaded.demo) {
              const configured = loaded.organizations.map(o => o.name);
              let demo: Demo | undefined;
              try {
                demo = prepareDemo(loaded, { data: overrides.demoData });
                await refuseOtherData(database);
                lifecycle.addShutdownHook(demo.remove);
                loaded = demo.config;
                clientFactory = demo.apigeeClient;
                usageFactory = demo.usageSource;
                logger.warn(
                  `Demo mode: every organisation, proxy and figure served is invented and nothing is asked of Google.${
                    configured.length
                      ? ` The configured organisations (${configured.join(
                          ', ',
                        )}) are ignored.`
                      : ''
                  }`,
                );
              } catch (error) {
                demo?.remove();
                const refused = error as DemoRefused;
                demoProblem =
                  error instanceof DemoRefused
                    ? error.message
                    : 'The demo could not be prepared: see the backend log, or remove apigeeExplorer.demo.';
                logger.error(
                  `${demoProblem} Nothing is served. (${
                    refused.detail ?? refused.message
                  })`,
                );
                // Never the configured data under the name of a demo, and nothing of it touched.
                loaded = {
                  ...loaded,
                  demo: false,
                  organizations: [],
                  sources: {},
                };
              }
            }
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
            // Claims are per organisation: without one there is nothing to read them for. A demo reads none either: a
            // real entity would appear among invented data.
            if (loaded.organizations.length && !loaded.demo) {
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
            if (demoProblem) collectorOff = 'demo-mode';
            else if (!loaded.organizations.length) {
              collectorOff = 'no-organization';
            } else if (invalidSections.includes('apigee')) {
              collectorOff = 'invalid-apigee-section';
            } else collectorOff = overrides.collectorOff;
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
                  storage.usage = new UsageStore(knex);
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
                  if (!collectorOff && loaded.usage.enabled) {
                    const snapshots = storage.store;
                    await scheduleUsage(scheduler, loaded.schedules.usage, {
                      knex,
                      store: storage.usage,
                      source: usageFactory({
                        baseUrl: loaded.apigee.baseUrl,
                        analyticsPerMinute:
                          loaded.apigee.rateLimits.analyticsPerMinute,
                        logger,
                      }),
                      organizations: loaded.organizations,
                      environmentsOf: async organization => {
                        if (organization.environments !== 'all') {
                          return organization.environments;
                        }
                        const { snapshot } = await snapshots.getStored(
                          organization.name,
                        );
                        return (
                          snapshot?.environments.map(e => e.environment) ?? []
                        );
                      },
                      windows: windowsOf(loaded),
                      proxiesOf: async organization => {
                        const stored = await snapshots.getStored(
                          organization.name,
                        );
                        const { snapshot } = stored;
                        if (!snapshot) return [];
                        return [
                          ...snapshot.proxies.map(x => x.name),
                          ...snapshot.unlisted,
                          ...snapshot.deployments.map(d => d.name),
                          ...(snapshot.notCheckedDeployments ?? []).map(
                            d => d.name,
                          ),
                        ];
                      },
                      logger,
                    });
                  }
                  if (!collectorOff) {
                    const inventoryRun: Parameters<
                      typeof scheduleInventory
                    >[2] = {
                      knex,
                      store: storage.store,
                      client: clientFactory({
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
            const { timeoutMinutes: inventoryMinutes } =
              loaded.schedules.inventory;
            const runners = buildRunners({
              ...reads,
              timeoutMinutes: {
                // Each organisation has its own time, as in the scheduled collection.
                inventory: inventoryMinutes * loaded.organizations.length + 1,
                spaces: loaded.schedules.spaces.timeoutMinutes,
                'desired-state': loaded.schedules.desiredState.timeoutMinutes,
              },
            });
            const service = new RefreshService({
              knex,
              runners,
              minIntervalSeconds: loaded.refresh.minIntervalSeconds,
              logger,
            });
            // A task for each scope: none waits for another.
            for (const scope of service.scopes()) {
              await scheduler.scheduleTask({
                id: `${REFRESH_TASK_ID}-${scope}`,
                // Every instance: the documents it keeps in memory are its own.
                scope: 'local',
                frequency: { seconds: 15 },
                timeout: {
                  milliseconds: runners[scope]!.limitMs,
                },
                fn: () => service.tick(scope),
              });
            }
            return {
              service,
              refusals: createRateLimit(loaded.refresh.maxRequestsPerMinute),
              users: createRateLimit(loaded.refresh.maxRequestsPerMinute),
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
              demoProblem,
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
