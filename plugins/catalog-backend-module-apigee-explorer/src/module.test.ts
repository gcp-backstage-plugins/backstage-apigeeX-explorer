/** The module in a started backend: off unless wanted, and never unregistered by a typing mistake. */
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  coreServices,
  createBackendPlugin,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import catalogModuleApigeeExplorer from './index';

const catalogStub = createBackendPlugin({
  pluginId: 'catalog',
  register(env) {
    env.registerInit({ deps: {}, async init() {} });
  },
});

async function start(
  catalogProvider?: unknown,
  organizations: unknown = [
    { name: 'org-a', environments: ['env-a'] },
    { name: 'org-b', environments: ['env-a'] },
  ],
  more: {
    features?: any[];
    mutation?: jest.Mock;
    /** Keys beside `catalogProvider`, or the whole section instead. */
    root?: object;
    whole?: object;
  } = {},
) {
  const added: any[] = [];
  const scheduled: any[] = [];
  const logger = mockServices.logger.mock();
  logger.child.mockReturnValue(logger);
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
      createServiceFactory({
        service: coreServices.logger,
        deps: {},
        factory: () => logger,
      }),
      createServiceFactory({
        service: coreServices.scheduler,
        deps: {},
        factory: () =>
          ({
            scheduleTask: async (task: any) => {
              scheduled.push(task);
            },
          } as any),
      }),
      ...(more.features ?? []),
      mockServices.rootConfig.factory({
        data: {
          apigeeExplorer: (more.whole ?? {
            organizations: organizations as any,
            ...more.root,
            ...(catalogProvider === undefined
              ? {}
              : { catalogProvider: catalogProvider as any }),
          }) as any,
        },
      }),
    ],
  });
  for (const provider of added) {
    await provider.connect({
      applyMutation: more.mutation ?? jest.fn(),
      refresh: jest.fn(),
    });
  }
  if (more.mutation) {
    for (const task of scheduled) await task.fn(new AbortController().signal);
  }
  await backend.stop();
  return {
    names: added.map(p => p.getProviderName()),
    scheduled: scheduled.map(task => task.id.split(':')[1]),
    tasks: scheduled,
    errors: logger.error.mock.calls.map(c => c[0]).join('\n'),
  };
}

const BOTH = ['apigee-explorer:org-a', 'apigee-explorer:org-b'];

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

  // The one way to say off: the catalog then removes what the providers added.
  it.each([{ enabled: false }, { enabled: false, frequencyMinutes: 'x' }])(
    'registers nothing with %o',
    async settings => {
      expect((await start(settings)).names).toEqual([]);
    },
  );

  // A key with no value is no key to Backstage.
  it.each([undefined, null])(
    'stays idle, without a word, with a section %s',
    async settings => {
      const t = await start(settings);
      expect([t.names, t.scheduled, t.errors]).toEqual([BOTH, [], '']);
    },
  );

  it.each<[string, unknown]>([
    ['no enabled', { frequencyMinutes: 5 }],
    ['nothing in it', {}],
    ['false for a section', false],
  ])('stays idle and says it with %s', async (_name, settings) => {
    const t = await start(settings);
    expect(t.names).toEqual(BOTH);
    expect(t.scheduled).toEqual([]);
    expect(t.errors).toContain('apigeeExplorer.catalogProvider');
  });

  it.each(['catalogprovider', 'catalogProviders', 'catalog_provider'])(
    'stays idle and names a section written %s',
    async key => {
      const t = await start(undefined, undefined, {
        root: { [key]: { enabled: true } },
      });
      expect(t.names).toEqual(BOTH);
      expect(t.scheduled).toEqual([]);
      expect(t.errors).toContain(`apigeeExplorer.${key}`);
    },
  );

  it('says loudly that a missing apigeeExplorer keeps no entity', async () => {
    const t = await start(undefined, undefined, { whole: { other: 1 } });
    const none = await start(undefined, undefined, { whole: [] });
    for (const { names, errors } of [t, none]) {
      expect(names).toEqual([]);
      expect(errors).toContain('catalog.orphanProviderStrategy: keep');
    }
  });

  it('reads as often as said, each run bounded', async () => {
    const t = await start({ enabled: true, frequencyMinutes: 5 });
    expect(t.tasks[0]).toMatchObject({
      frequency: { minutes: 5 },
      timeout: { minutes: 10 },
      // The backend plugin starts beside the catalog.
      initialDelay: { seconds: 30 },
    });
  });

  it('registers one provider per organisation, with names of their own', async () => {
    const t = await start({ enabled: true });
    expect(t.names).toEqual(BOTH);
    expect(t.scheduled).toEqual(['org-a', 'org-b']);
  });
});

describe('a typing mistake never unregisters a provider', () => {
  it.each<[string, unknown, string]>([
    [
      'frequencyMinutes',
      { enabled: true, frequencyMinutes: 'x' },
      'catalogProvider.frequencyMinutes',
    ],
    ['enabled', { enabled: 'yes' }, 'catalogProvider.enabled'],
    ['a key', { enable: true }, 'catalogProvider.enable'],
    ['the section', true, 'catalogProvider'],
  ])('in %s: registered, idle, and said', async (_name, settings, key) => {
    const t = await start(settings);
    expect(t.names).toEqual(BOTH);
    expect(t.scheduled).toEqual([]);
    expect(t.errors).toContain(`apigeeExplorer.${key}`);
  });

  it('in one organisation: that one is idle, the other goes on', async () => {
    const t = await start({ enabled: true }, [
      { name: 'org-a', environments: ['env-a'] },
      { name: 'org-b', environments: 'every' },
    ]);
    expect(t.names).toEqual(BOTH);
    expect(t.scheduled).toEqual(['org-a']);
    expect(t.errors).toContain('apigeeExplorer.organizations[1].environments');
  });

  it.each<[string, unknown]>([
    ['is no list', 'org-a'],
    ['is empty', []],
    ['has an entry without a name', [{ environments: ['env-a'] }]],
  ])('when the list of organisations %s: said loudly', async (_name, list) => {
    const t = await start({ enabled: true }, list);
    expect(t.errors).toContain('catalog.orphanProviderStrategy: keep');
    expect(t.errors).toContain(
      'https://backstage.io/docs/features/software-catalog/configuration/',
    );
  });

  it('registers a name once', async () => {
    const t = await start({ enabled: true }, [
      { name: 'org-a', environments: ['env-a'] },
      { name: 'org-a', environments: ['env-a'] },
    ]);
    expect(t.names).toEqual(['apigee-explorer:org-a']);
  });
});

describe('a reading, through the module', () => {
  const inventory = {
    status: 'ok',
    revision: 'r',
    freshness: {
      coverage: 'complete',
      notCheckedEnvironments: [],
      unlistedCount: 0,
      staleEnvironments: [],
      failedEnvironments: [],
      warnings: [],
    },
    sources: { spaces: { status: 'ok' }, annotations: { status: 'off' } },
    spaces: [{ id: 'payments', declared: true, owner: 'group:default/a' }],
    proxies: ['kept', 'lost-api'].map(name => ({
      name,
      listed: true,
      assignment:
        name === 'kept'
          ? { status: 'assigned', space: 'payments' }
          : { status: 'unassigned' },
      deployedEnvironments: ['env-a'],
    })),
    page: { limit: 1000, offset: 0, total: 2 },
  };
  const entity = (name: string, location: string) => ({
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Resource',
    metadata: {
      name,
      namespace: 'org-a',
      annotations: { 'backstage.io/managed-by-location': location },
    },
  });
  const read = async (gone: number, settings: object = {}) => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(inventory)));
    const mutation = jest.fn();
    await start(
      {
        enabled: true,
        emitUnassigned: true,
        defaultOwner: 'group:default/platform',
        ...settings,
      },
      [{ name: 'org-a', environments: ['env-a'] }],
      {
        mutation,
        features: [
          catalogServiceMock.factory({
            entities: [
              ...['kept', 'lost-api'].map(n =>
                entity(n, 'apigee-explorer:org-a'),
              ),
              ...Array.from({ length: gone }, (_, i) =>
                entity(`old-${i}`, 'apigee-explorer:org-a'),
              ),
              // The adopter's own: not this provider's to count.
              ...Array.from({ length: 20 }, (_, i) =>
                entity(`theirs-${i}`, 'url:https://example.com/x'),
              ),
            ],
          }),
        ],
      },
    );
    jest.restoreAllMocks();
    return mutation.mock.calls[0][0];
  };

  it('counts its own entities only, and passes its settings on', async () => {
    const applied = await read(1);
    expect(applied.type).toBe('full');
    expect(applied.entities.map((e: any) => e.entity.metadata.name)).toEqual([
      'payments',
      'kept',
      'lost-api',
    ]);
    expect(applied.entities[2].entity.spec.owner).toBe(
      'group:default/platform',
    );
  });

  it('takes the ceiling of the settings', async () => {
    expect((await read(8, { maxRemovalPercent: 90 })).type).toBe('full');
  });

  it('keeps what a reading would remove past the ceiling', async () => {
    expect((await read(8)).type).toBe('delta');
  });
});
