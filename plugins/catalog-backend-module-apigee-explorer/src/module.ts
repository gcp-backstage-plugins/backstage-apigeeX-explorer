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
 * The catalog deletes the entities of a provider that is no longer registered, and a section can be absent by a slip:
 * misspelt, moved, or an unset variable. So the providers are registered, idle, in every case but the one way to say
 * off, `enabled: false`. An idle provider reads nothing, adds nothing and removes nothing.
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
        const result = isObject(raw)
          ? readApigeeExplorerConfig(raw)
          : undefined;
        if (!isObject(raw) || !result?.configured) {
          // No organisation can be named: nothing can be registered in their place.
          logger.error(
            `apigeeExplorer is missing or is no object: no catalog provider is registered, and the catalog deletes the entities one added before, unless ${ORPHANS} is set`,
          );
          return;
        }
        const section = raw.catalogProvider;
        if (isObject(section) && section.enabled === false) return;

        const settings = result.config.catalogProvider;
        const mistakes = result.issues.filter(
          i => i.section === 'catalogProvider',
        );
        // Without the section, an unknown key beside it may be its name misspelt.
        const said =
          section === undefined
            ? result.issues.filter(i => i.section === 'root')
            : mistakes;
        for (const issue of said) {
          logger.error(
            `${issue.path}: ${issue.message}. The catalog provider is idle, its entities stay.`,
          );
        }
        if (section !== undefined && !mistakes.length && !settings.enabled) {
          logger.error(
            'apigeeExplorer.catalogProvider.enabled is not set: the catalog provider is idle, its entities stay. Write enabled: true, or enabled: false to have them removed.',
          );
        }
        const on = settings.enabled && !mistakes.length;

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
          const idle = !on || own.length > 0;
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
