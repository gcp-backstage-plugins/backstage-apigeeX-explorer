import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import {
  ANNOTATION_LOCATION,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import {
  catalogProcessingExtensionPoint,
  catalogServiceRef,
} from '@backstage/plugin-catalog-node';
import { readApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeEntityProvider } from './provider';
import { inventoryReader } from './read';

const ORPHANS =
  'catalog.orphanProviderStrategy: keep (https://backstage.io/docs/features/software-catalog/configuration/)';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Optional catalog module: the Apigee EntityProvider (ADR 0005 §3). Off unless
 * `apigeeExplorer.catalogProvider.enabled`.
 *
 * The catalog deletes the entities of a provider that is no longer registered. So a mistake in the settings never
 * unregisters one: it stays, idle, and the mistake is said. Only an absent section or `enabled: false` (or nothing
 * saying `enabled`) registers none.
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
        entities: catalogServiceRef,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        auth: coreServices.auth,
        discovery: coreServices.discovery,
      },
      async init({
        catalog,
        entities,
        config,
        logger,
        scheduler,
        auth,
        discovery,
      }) {
        const raw = config.getOptional('apigeeExplorer');
        const section = isObject(raw) ? raw.catalogProvider : undefined;
        if (!isObject(raw) || section === undefined || section === null) return;
        const enabled = isObject(section) ? section.enabled : section;
        if (enabled === false) return;
        const result = readApigeeExplorerConfig(raw);
        if (!result.configured) return;
        const mistakes = result.issues.filter(
          i => i.section === 'catalogProvider',
        );
        const settings = result.config.catalogProvider;
        if (!mistakes.length && !settings.enabled) return;
        for (const issue of mistakes) {
          logger.error(
            `${issue.path}: ${issue.message}. The catalog provider is idle, its entities stay.`,
          );
        }

        const list = Array.isArray(raw.organizations) ? raw.organizations : [];
        const names = list.map(o =>
          isObject(o) && typeof o.name === 'string' && o.name
            ? o.name
            : undefined,
        );
        if (!list.length || names.includes(undefined)) {
          logger.error(
            `apigeeExplorer.organizations cannot be read whole: the catalog deletes the entities of an organisation that has no provider any more, unless ${ORPHANS} is set`,
          );
        }

        const read = inventoryReader({ auth, discovery });
        const registered = new Set<string>();
        names.forEach((name, i) => {
          if (!name || registered.has(name)) return;
          registered.add(name);
          const own = result.issues.filter(issue =>
            issue.path.startsWith(`apigeeExplorer.organizations[${i}]`),
          );
          for (const issue of own) {
            logger.error(
              `${issue.path}: ${issue.message}. The entities of "${name}" stay as they are.`,
            );
          }
          const idle = mistakes.length > 0 || own.length > 0;
          const location = `apigee-explorer:${name}`;
          catalog.addEntityProvider(
            new ApigeeEntityProvider({
              organization: name,
              read,
              emitUnassigned: settings.emitUnassigned,
              defaultOwner: settings.defaultOwner,
              maxRemovalPercent: settings.maxRemovalPercent,
              existing: async () => {
                const { items } = await entities.getEntities(
                  {
                    filter: {
                      [`metadata.annotations.${ANNOTATION_LOCATION}`]: location,
                    },
                    fields: ['kind', 'metadata.namespace', 'metadata.name'],
                  },
                  { credentials: await auth.getOwnServiceCredentials() },
                );
                return items.map(e => stringifyEntityRef(e));
              },
              logger,
              schedule: async run => {
                if (idle) return;
                await scheduler.scheduleTask({
                  id: `apigee-explorer-entities:${name}`,
                  frequency: { minutes: settings.frequencyMinutes },
                  timeout: { minutes: 10 },
                  // The backend plugin starts beside the catalog: the first read waits a little for it.
                  initialDelay: { seconds: 30 },
                  fn: run,
                });
              },
            }),
          );
        });
      },
    });
  },
});
