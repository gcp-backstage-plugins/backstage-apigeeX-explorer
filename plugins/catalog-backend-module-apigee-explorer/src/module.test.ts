/** The module in a started backend: off unless enabled, one provider per organisation, read as a service. */
import { createBackendPlugin } from '@backstage/backend-plugin-api';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import catalogModuleApigeeExplorer from './index';

const catalogStub = createBackendPlugin({
  pluginId: 'catalog',
  register(env) {
    env.registerInit({ deps: {}, async init() {} });
  },
});

async function start(catalogProvider?: object) {
  const added: any[] = [];
  const backend = await startTestBackend({
    extensionPoints: [
      [
        catalogProcessingExtensionPoint,
        { addEntityProvider: (...p: any[]) => added.push(...p) },
      ],
    ],
    features: [
      catalogStub,
      catalogModuleApigeeExplorer,
      mockServices.logger.factory(),
      mockServices.rootConfig.factory({
        data: {
          apigeeExplorer: {
            organizations: [
              { name: 'org-a', environments: ['env-a'] },
              { name: 'org-b', environments: ['env-a'] },
            ],
            ...(catalogProvider ? { catalogProvider } : {}),
          },
        },
      }),
    ],
  });
  await backend.stop();
  return added;
}

// What the backend reads to wire a module; not in the public typings.
type Registered = {
  getRegistrations(): { pluginId: string; moduleId: string }[];
};

describe('catalogModuleApigeeExplorer', () => {
  it('attaches to the catalog plugin as the apigee-explorer module', () => {
    const feature = catalogModuleApigeeExplorer as unknown as Registered;
    expect(feature.getRegistrations()).toEqual([
      expect.objectContaining({
        pluginId: 'catalog',
        moduleId: 'apigee-explorer',
      }),
    ]);
  });

  it.each([undefined, { enabled: false }, { enabled: 'yes' }])(
    'registers nothing with %o',
    async settings => {
      expect(await start(settings)).toEqual([]);
    },
  );

  it('registers one provider per organisation, with names of their own', async () => {
    const added = await start({ enabled: true });
    expect(added.map(p => p.getProviderName())).toEqual([
      'apigee-explorer:org-a',
      'apigee-explorer:org-b',
    ]);
  });
});
