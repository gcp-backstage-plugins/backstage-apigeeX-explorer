import {
  coreServices,
  createServiceFactory,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { Entity } from '@backstage/catalog-model';
import {
  catalogServiceRef,
  CatalogService,
} from '@backstage/plugin-catalog-node';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import {
  APIGEE_ANNOTATIONS,
  ApigeeExplorerConfig,
  parseSpaces,
  SpacesDocument,
  resolveSpaces,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { apigeeExplorerPlugin } from '../plugin';
import {
  CATALOG_PAGE_SIZE,
  CatalogAnnotationsSource,
  createCatalogAnnotationsSource,
  MAX_ENTITIES,
  MAX_NAMES_PER_ENTITY,
  MAX_PROXY_CLAIMS,
  placementFindings,
  MAX_WARNINGS,
  readAnnotations,
} from './catalogAnnotations';
import type { DocumentState } from './documentSource';

const ONE = [{ name: 'demo-org', environments: ['env-a'] }];
const TWO = [...ONE, { name: 'other-org', environments: ['env-a'] }];
const PROXIES = ['orders', 'refunds', 'stock'];
const NO_SPACES = (() => {
  const parsed = parseSpaces({ schemaVersion: '1.0', spaces: [] });
  if (!parsed.ok) throw new Error('invalid fixture');
  return parsed.data;
})();

function entity(
  kind: string,
  name: string,
  annotations: Record<string, string>,
  spec: Record<string, string> = {},
  namespace?: string,
): Entity {
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind,
    metadata: { name, annotations, ...(namespace ? { namespace } : {}) },
    spec,
  };
}
const system = (name: string, space: string, more = {}, namespace?: string) =>
  entity(
    'System',
    name,
    { [APIGEE_ANNOTATIONS.space]: space, ...more },
    {},
    namespace,
  );
const component = (name: string, proxies: string, of = 'shop', more = {}) =>
  entity(
    'Component',
    name,
    { [APIGEE_ANNOTATIONS.proxyName]: proxies, ...more },
    { system: of },
  );

const CATALOG = [
  system('shop', 'commerce'),
  component('orders-service', 'orders'),
  component('refunds-service', ' refunds , orders '),
  entity('Component', 'unrelated', {}, { system: 'shop' }),
];

const claimsOf = (entities: Entity[], orgs = ONE) =>
  readAnnotations(entities, orgs).byOrganization.get('demo-org')!;
const spacesOf = (entities: Entity[], orgs = ONE) =>
  resolveSpaces(NO_SPACES, PROXIES, claimsOf(entities, orgs).spaces);
const warningsOf = (entities: Entity[], orgs = ONE) =>
  readAnnotations(entities, orgs).warnings;

describe('readAnnotations', () => {
  it('turns a System and its members into a Space, and spaces.json still wins', () => {
    const { spaces } = claimsOf(CATALOG);

    const alone = resolveSpaces(NO_SPACES, PROXIES, spaces);
    expect(alone.bySpace).toEqual([
      {
        id: 'commerce',
        declared: false,
        proxies: [
          {
            name: 'orders',
            source: 'annotation',
            entities: [
              'component:default/orders-service',
              'component:default/refunds-service',
            ],
          },
          {
            name: 'refunds',
            source: 'annotation',
            entities: ['component:default/refunds-service'],
          },
        ],
      },
    ]);

    const file = parseSpaces({
      schemaVersion: '1.0',
      spaces: [
        {
          id: 'billing',
          title: 'Billing',
          owner: 'group:default/team-a',
          proxies: [{ name: 'refunds' }],
        },
      ],
    });
    if (!file.ok) throw new Error('invalid fixture');
    const merged = resolveSpaces(file.data, PROXIES, spaces);
    expect(merged.bySpace.map(s => [s.id, s.proxies.map(p => p.name)])).toEqual(
      [
        ['billing', ['refunds']],
        ['commerce', ['orders']],
      ],
    );
  });

  it('counts the proxies named on the System itself', () => {
    const only = [
      system('shop', 'commerce', { [APIGEE_ANNOTATIONS.proxyName]: 'stock' }),
    ];
    expect(spacesOf(only).bySpace[0].proxies.map(p => p.name)).toEqual([
      'stock',
    ]);
  });

  it('resolves spec.system in the namespace of the member, not in another', () => {
    const entities = [
      system('shop', 'commerce', {}, 'team-a'),
      component('stranger', 'orders'),
      component('member', 'stock', 'system:team-a/shop'),
    ];
    expect(spacesOf(entities).bySpace[0].proxies.map(p => p.name)).toEqual([
      'stock',
    ]);
  });

  it('shows as a conflict a proxy two Spaces claim, and never moves it in silence', () => {
    const entities = [
      ...CATALOG,
      system('other', 'logistics'),
      component('intruder', 'orders', 'other'),
    ];

    const resolution = spacesOf(entities);

    expect(resolution.conflicts).toEqual([
      expect.objectContaining({
        proxy: 'orders',
        spaces: ['commerce', 'logistics'],
      }),
    ]);
    expect(resolution.conflicts[0].claims.map(c => c.detail)).toContain(
      'component:default/intruder',
    );
  });

  it('warns when two Systems carry the same Space id', () => {
    const entities = [
      system('shop', 'commerce'),
      system('copy', 'Commerce', {}, 'team-b'),
    ];
    expect(warningsOf(entities)).toEqual([
      {
        code: 'duplicate-space',
        entity: 'system:team-b/copy',
        other: 'system:default/shop',
      },
    ]);
  });

  it.each(['', '  ', '-x', 'a b', '<script>', 'x'.repeat(64)])(
    'refuses the Space id %p with a warning that does not repeat it',
    value => {
      const out = readAnnotations([system('shop', value)], ONE);
      expect(out.byOrganization.get('demo-org')!.spaces).toEqual([]);
      expect(out.warnings).toEqual([
        { code: 'invalid-space', entity: 'system:default/shop' },
      ]);
    },
  );

  it.each(['', ' , ', 'a\u0000b', 'a b', 'x'.repeat(256), 'ok,'.repeat(5000)])(
    'refuses the proxy names %p',
    value => {
      const entities = [
        system('shop', 'commerce'),
        component('member', value, 'shop'),
      ];
      expect(warningsOf(entities)).toContainEqual({
        code: 'invalid-proxy-name',
        entity: 'component:default/member',
      });
    },
  );

  it('keeps at most a bounded number of names of one entity, and says so', () => {
    const names = Array.from({ length: 200 }, (_, i) => `p${i}`).join(',');
    const out = readAnnotations(
      [system('shop', 'commerce'), component('member', names)],
      ONE,
    );
    const claim = out.byOrganization
      .get('demo-org')!
      .spaces.find(c => c.origin === 'component:default/member')!;
    expect(claim.proxies).toHaveLength(MAX_NAMES_PER_ENTITY);
    expect(out.warnings).toContainEqual({
      code: 'too-many-proxy-names',
      entity: 'component:default/member',
    });
  });

  it.each([
    [MAX_NAMES_PER_ENTITY, []],
    [MAX_NAMES_PER_ENTITY + 1, [`p${MAX_NAMES_PER_ENTITY}`]],
  ])(
    'protects by name only what is past the limit: %i names',
    (count, past) => {
      const names = Array.from({ length: count }, (_, i) => `p${i}`).join(',');
      const out = readAnnotations(
        [
          system('shop', 'shop'),
          component('member', names, 'shop', {
            [APIGEE_ANNOTATIONS.lifecycleException]: 'batch',
          }),
        ],
        ONE,
      ).byOrganization.get('demo-org')!;
      expect(out.unreadableExceptions.map(u => u.proxy)).toEqual(past);
      expect(out.lostExceptions).toEqual([]);
    },
  );

  it('bounds the warnings and counts the others', () => {
    const many = Array.from({ length: 300 }, (_, i) => system(`s${i}`, ''));
    const out = readAnnotations(many, ONE);
    expect(out.warnings).toHaveLength(MAX_WARNINGS);
    expect(out.omittedWarnings).toBe(300 - MAX_WARNINGS);
  });

  it('skips an entity naming proxies without an organisation when several are configured', () => {
    const entities = [
      system('shop', 'commerce'),
      component('member', 'orders'),
      component('placed', 'stock', 'shop', {
        [APIGEE_ANNOTATIONS.organization]: 'other-org',
      }),
      component('lost', 'refunds', 'shop', {
        [APIGEE_ANNOTATIONS.organization]: 'nobody',
      }),
    ];
    const out = readAnnotations(entities, TWO);

    expect(out.warnings).toEqual([
      { code: 'missing-organization', entity: 'component:default/member' },
      { code: 'unknown-organization', entity: 'component:default/lost' },
    ]);
    expect(out.byOrganization.get('demo-org')!.spaces).toEqual([
      { space: 'commerce', proxies: [], origin: 'system:default/shop' },
    ]);
    expect(out.byOrganization.get('other-org')!.spaces).toContainEqual({
      space: 'commerce',
      proxies: ['stock'],
      origin: 'component:default/placed',
    });
  });

  it('ignores what the plugin’s own provider emitted', () => {
    const own = {
      'backstage.io/managed-by-location': 'apigee-explorer:demo-org',
    };
    const entities = [
      system('shop', 'commerce', own),
      system('mine', 'logistics'),
      component('member', 'orders', 'mine', own),
    ];
    const out = readAnnotations(entities, ONE);
    expect(out.byOrganization.get('demo-org')!.spaces).toEqual([
      { space: 'logistics', proxies: [], origin: 'system:default/mine' },
    ]);
  });

  it('reads lifecycle exception claims with the Space of their entity', () => {
    const exception = (value: string) => ({
      [APIGEE_ANNOTATIONS.lifecycleException]: value,
    });
    const entities = [
      system('shop', 'commerce'),
      component('a', 'orders', 'shop', exception('seasonal')),
      component('b', 'stock', 'x', exception('archive')),
      component('d', 'refunds', 'x', exception('  ')),
    ];
    const out = readAnnotations(entities, ONE);

    expect(
      out.byOrganization.get('demo-org')!.lifecycleExceptionClaims,
    ).toEqual([
      {
        proxy: 'orders',
        exception: 'seasonal',
        origin: 'component:default/a',
        space: 'commerce',
      },
      { proxy: 'stock', exception: 'archive', origin: 'component:default/b' },
    ]);
    expect(out.warnings).toEqual([
      { code: 'invalid-lifecycle-exception', entity: 'component:default/d' },
    ]);
  });

  it('takes no exception from a System', () => {
    const entities = [
      system('shop', 'commerce', {
        [APIGEE_ANNOTATIONS.proxyName]: 'orders',
        [APIGEE_ANNOTATIONS.lifecycleException]: 'seasonal',
      }),
    ];
    expect(claimsOf(entities).lifecycleExceptionClaims).toEqual([]);
  });

  it('refuses the whole read over the bound of proxy names', () => {
    const names = Array.from({ length: 100 }, (_, i) => `p${i}`).join(',');
    const entities = Array.from(
      { length: MAX_PROXY_CLAIMS / 100 + 1 },
      (_, i) => component(`c${i}`, names),
    );
    expect(() => readAnnotations(entities, ONE)).toThrow(
      expect.objectContaining({ name: 'TooManyClaimsError' }),
    );
  });

  it('warns about a member from another namespace than its System', () => {
    const entities = [
      system('shop', 'commerce', {}, 'team-a'),
      component('visitor', 'stock', 'system:team-a/shop'),
    ];
    expect(warningsOf(entities)).toEqual([
      {
        code: 'member-from-other-namespace',
        entity: 'component:default/visitor',
        other: 'system:team-a/shop',
      },
    ]);
  });

  it('reads a short spec.system in the namespace of the member', () => {
    const member = component('member', 'stock', 'shop');
    member.metadata.namespace = 'team-a';
    const entities = [system('shop', 'commerce', {}, 'team-a'), member];
    expect(spacesOf(entities).bySpace[0].proxies.map(p => p.name)).toEqual([
      'stock',
    ]);
  });

  it('keeps warnings of each kind when one kind is very frequent', () => {
    const entities = [
      ...Array.from({ length: 300 }, (_, i) => system(`a${i}`, '')),
      system('shop', 'commerce'),
      component('z-bad-name', 'a b'),
    ];
    const out = readAnnotations(entities, ONE);

    expect(out.warnings).toHaveLength(MAX_WARNINGS);
    expect(out.warnings.slice(0, 2).map(w => w.code)).toEqual([
      'invalid-proxy-name',
      'invalid-space',
    ]);
    expect(out.omittedWarnings).toBe(301 - MAX_WARNINGS);
  });

  it('does not depend on the order of the entities', () => {
    const entities = [...CATALOG, system('copy', 'commerce', {}, 'team-b')];
    expect(readAnnotations([...entities].reverse(), ONE)).toEqual(
      readAnnotations(entities, ONE),
    );
  });
});

function source(
  queryEntities: CatalogService['queryEntities'],
  extra: { timeoutMs?: number } = {},
) {
  return new CatalogAnnotationsSource({
    catalog: { queryEntities },
    auth: mockServices.auth(),
    organizations: ONE,
    timeoutMs: extra.timeoutMs ?? 5_000,
    now: () => new Date('2026-12-25T10:00:00.000Z'),
  });
}

describe('CatalogAnnotationsSource', () => {
  it('asks only for annotated entities, page by page, with its own credentials', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        items: [CATALOG[0]],
        pageInfo: { nextCursor: 'c1' },
        totalItems: 0,
      })
      .mockResolvedValueOnce({
        items: [CATALOG[1]],
        pageInfo: {},
        totalItems: 0,
      });

    const state = await source(query).refresh();

    const [first, options] = query.mock.calls[0];
    expect(first.limit).toBe(CATALOG_PAGE_SIZE);
    const keys = first.filter.flatMap((f: object) => Object.keys(f));
    for (const annotation of [
      APIGEE_ANNOTATIONS.space,
      APIGEE_ANNOTATIONS.proxyName,
      APIGEE_ANNOTATIONS.lifecycleException,
    ]) {
      expect(keys).toContain(`metadata.annotations.${annotation}`);
    }
    expect(
      first.filter.every((f: object) =>
        Object.keys(f).some(k => k.startsWith('metadata.annotations.')),
      ),
    ).toBe(true);
    expect(options.credentials.principal).toMatchObject({ type: 'service' });
    expect(query.mock.calls[1][0]).toEqual({
      cursor: 'c1',
      limit: CATALOG_PAGE_SIZE,
      fields: first.fields,
    });
    expect(state.stale).toBe(false);
    expect(state.fetchedAt).toBe('2026-12-25T10:00:00.000Z');
    expect(
      state.annotations!.byOrganization.get('demo-org')!.spaces,
    ).toHaveLength(2);
  });

  it('keeps the previous result, marked stale with its date, when the catalog fails', async () => {
    let down = false;
    const s = source(async () => {
      if (down) throw new TypeError('connect ECONNREFUSED');
      return { items: CATALOG, pageInfo: {}, totalItems: 0 };
    });
    const before = await s.refresh();
    down = true;

    const state = await s.refresh();

    expect(state.stale).toBe(true);
    expect(state.errorClass).toBe('TypeError');
    expect(state.annotations).toBe(before.annotations);
    expect(state.fetchedAt).toBe(before.fetchedAt);
  });

  it('says so when a read that had annotations now finds none', async () => {
    let items = CATALOG;
    const s = source(async () => ({ items, pageInfo: {}, totalItems: 0 }));
    expect((await s.refresh()).emptied).toBe(false);
    items = [];

    expect((await s.refresh()).emptied).toBe(true);
    expect((await s.refresh()).emptied).toBe(false);
  });

  it('counts an exception whose proxies cannot be told as something read', async () => {
    let items: Entity[] = [
      entity('Component', 'garbled', {
        [APIGEE_ANNOTATIONS.proxyName]: 'a b',
        [APIGEE_ANNOTATIONS.lifecycleException]: 'batch',
      }),
    ];
    const s = source(async () => ({ items, pageInfo: {}, totalItems: 0 }));
    await s.refresh();
    items = [];
    expect((await s.refresh()).emptied).toBe(true);
  });

  it('gives up on a catalog that does not answer', async () => {
    const state = await source(() => new Promise(() => {}), {
      timeoutMs: 20,
    }).refresh();

    expect(state).toMatchObject({ stale: true, errorClass: 'TimeoutError' });
    expect(state.annotations).toBeUndefined();
  });

  it('gives up rather than serve a part of a catalog over the bound', async () => {
    const page = Array.from({ length: CATALOG_PAGE_SIZE }, () => CATALOG[1]);
    let calls = 0;
    const s = source(async () => {
      calls++;
      return { items: page, pageInfo: { nextCursor: 'n' }, totalItems: 0 };
    });

    const state = await s.refresh();

    expect(state).toMatchObject({
      stale: true,
      errorClass: 'TooManyEntitiesError',
    });
    expect(calls).toBe(MAX_ENTITIES / CATALOG_PAGE_SIZE + 1);
  });
});

async function until(assertion: () => void) {
  const end = Date.now() + 5_000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
}
const lines = (mock: unknown) =>
  (mock as jest.Mock).mock.calls.map(c => String(c[0]));

describe('the annotation source in the started plugin', () => {
  async function start(catalog: any, organizations: object[] = ONE) {
    const logger = mockServices.logger.mock();
    await startTestBackend({
      features: [
        apigeeExplorerPlugin,
        logger.factory,
        catalog,
        mockServices.rootConfig.factory({
          data: { apigeeExplorer: { organizations } },
        }),
      ],
    });
    return logger;
  }

  it('reads the annotated entities of the catalog on the scheduler', async () => {
    const logger = await start(
      catalogServiceMock.factory({ entities: CATALOG }),
    );

    await until(() =>
      expect(lines(logger.info)).toContainEqual(
        'Annotation source: 1 Space(s) and 2 proxy name(s) read from the catalog',
      ),
    );
  });

  it('logs a catalog that fails, with no detail, and starts', async () => {
    const queryEntities = jest.fn(async () => {
      throw new Error('token=s3cr3t');
    });
    const logger = await start(
      createServiceFactory({
        service: catalogServiceRef,
        deps: { auth: coreServices.auth },
        factory: () => ({ queryEntities } as unknown as CatalogService),
      }),
    );

    await until(() =>
      expect(lines(logger.warn)).toContainEqual(
        expect.stringContaining('Annotation source: catalog not read (Error)'),
      ),
    );
    expect(lines(logger.warn).join('\n')).not.toContain('s3cr3t');
  });
});

const EXCEPTION = {
  [APIGEE_ANNOTATIONS.lifecycleException]: 'seasonal',
};

function scheduled(queryEntities: CatalogService['queryEntities']) {
  const scheduler = {
    scheduleTask: jest.fn(),
    triggerTask: jest.fn(async () => undefined),
  };
  const config = {
    organizations: ONE,
    annotations: { lifecycleExceptions: false },
    schedules: { spaces: { frequencyMinutes: 30, timeoutMinutes: 1 } },
  } as unknown as ApigeeExplorerConfig;
  const created = createCatalogAnnotationsSource({
    config,
    catalog: { queryEntities } as unknown as CatalogService,
    auth: mockServices.auth(),
    logger: mockServices.logger.mock(),
    scheduler: scheduler as unknown as SchedulerService,
  });
  return { scheduler, created };
}
const down = async () => {
  throw new Error('down');
};

describe('the annotation task', () => {
  afterEach(() => jest.useRealTimers());

  it('runs on every instance, at the period of the Spaces', async () => {
    const { scheduler, created } = scheduled(down);
    await created;

    expect(scheduler.scheduleTask).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'local',
        frequency: { minutes: 30 },
        timeout: { minutes: 1 },
      }),
    );
  });

  it('retries sooner, four times at most, until a first read succeeds', async () => {
    jest.useFakeTimers();
    const { scheduler, created } = scheduled(down);
    await created;
    const { fn } = scheduler.scheduleTask.mock.calls[0][0];

    for (const delay of [10_000, 30_000, 60_000, 120_000]) {
      scheduler.triggerTask.mockClear();
      await fn(new AbortController().signal);
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(scheduler.triggerTask).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(scheduler.triggerTask).toHaveBeenCalledTimes(1);
    }
    scheduler.triggerTask.mockClear();
    await fn(new AbortController().signal);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(scheduler.triggerTask).not.toHaveBeenCalled();
  });

  it('does not retry sooner once a read succeeded', async () => {
    jest.useFakeTimers();
    let fail = false;
    const { scheduler, created } = scheduled(async () => {
      if (fail) throw new Error('down');
      return { items: [], pageInfo: {}, totalItems: 0 };
    });
    await created;
    const { fn } = scheduler.scheduleTask.mock.calls[0][0];
    await fn(new AbortController().signal);
    fail = true;

    await fn(new AbortController().signal);
    await jest.advanceTimersByTimeAsync(3_600_000);

    expect(scheduler.triggerTask).not.toHaveBeenCalled();
  });

  it('stops with the signal of the scheduler', async () => {
    const { scheduler, created } = scheduled(() => new Promise(() => {}));
    const annotations = await created;
    const { fn } = scheduler.scheduleTask.mock.calls[0][0];
    const abort = new AbortController();

    const run = fn(abort.signal);
    abort.abort();
    await run;

    expect(annotations.getState()).toMatchObject({
      stale: true,
      errorClass: 'AbortError',
    });
  });
});

describe('the placement findings', () => {
  it('wait for the configured spaces.json, and are said once', async () => {
    let file: DocumentState<SpacesDocument> = {
      status: 'loading',
      errors: [],
      warnings: [],
    };
    const scheduler = { scheduleTask: jest.fn(), triggerTask: jest.fn() };
    const logger = mockServices.logger.mock();
    const annotations = await createCatalogAnnotationsSource({
      config: {
        organizations: ONE,
        annotations: { lifecycleExceptions: true },
        schedules: { spaces: { frequencyMinutes: 30, timeoutMinutes: 1 } },
      } as unknown as ApigeeExplorerConfig,
      catalog: {
        queryEntities: async () => ({
          items: [component('outsider', 'orders', 'nowhere', EXCEPTION)],
          pageInfo: {},
          totalItems: 0,
        }),
      } as unknown as CatalogService,
      auth: mockServices.auth(),
      logger,
      scheduler: scheduler as unknown as SchedulerService,
      spaces: () => file,
    });
    const ignored = () =>
      lines(logger.warn).filter(l => l.includes('is ignored')).length;

    await scheduler.scheduleTask.mock.calls[0][0].fn(
      new AbortController().signal,
    );
    expect(ignored()).toBe(0);

    file = { status: 'ok', document: NO_SPACES, errors: [], warnings: [] };
    annotations.reportPlacements();
    annotations.reportPlacements();
    expect(ignored()).toBe(1);
  });
});

describe('the lines of the placement findings', () => {
  const read = (entities: Entity[]) => readAnnotations(entities, ONE);
  const many = (space: string, count: number) => [
    system(space, space),
    ...Array.from({ length: count }, (_, i) =>
      component(`${space}-${String(i).padStart(5, '0')}`, 'orders', space),
    ),
  ];

  it('name a few entities, then count the others', () => {
    const [line] = placementFindings(
      read([...many('one', 300), ...many('two', 300)]),
      NO_SPACES,
      false,
    );
    expect(line).toContain(
      '(component:default/one-00000, component:default/one-00001, component:default/one-00002, component:default/one-00003, component:default/one-00004 and 595 more)',
    );
    expect(line.length).toBeLessThan(600);
  });

  it('name a few Spaces, then count the others', () => {
    const entities = Array.from({ length: 30 }, (_, i) =>
      many(`s${String(i).padStart(2, '0')}`, 1),
    ).flat();
    const [line] = placementFindings(read(entities), NO_SPACES, false);
    expect(line).toContain('"s04" and 25 more');
  });

  it('share the first lines between the kinds', () => {
    const entities = [
      // forty conflicts, one exception outside a Space
      system('one', 'one'),
      system('two', 'two'),
      ...Array.from({ length: 40 }, (_, i) => [
        component(`a${i}`, `p${i}`, 'one'),
        component(`b${i}`, `p${i}`, 'two'),
      ]).flat(),
      component('outsider', 'stock', 'nowhere', EXCEPTION),
    ];
    const found = placementFindings(read(entities), NO_SPACES, true);

    expect(found.slice(0, 2).join('\n')).toContain('is ignored');
  });

  it('walk the claims a number of times that does not grow with them', () => {
    const count = 4_000;
    const annotations = read([
      system('shop', 'commerce'),
      ...Array.from({ length: count }, (_, i) =>
        component(`c${i}`, 'orders', 'shop', EXCEPTION),
      ),
    ]);
    const original = Array.prototype[Symbol.iterator];
    let elements = 0;
    // Counting what is walked means wrapping the iterator, for the length of one call.
    // eslint-disable-next-line no-extend-native
    Array.prototype[Symbol.iterator] = function counted(this: unknown[]) {
      elements += this.length;
      return original.call(this) as ReturnType<typeof original>;
    };
    try {
      placementFindings(annotations, NO_SPACES, true);
    } finally {
      // Counting what is walked means wrapping the iterator, for the length of one call.
      // eslint-disable-next-line no-extend-native
      Array.prototype[Symbol.iterator] = original;
    }
    expect(elements).toBeLessThan(40 * count);
  });
});

describe('what the started plugin logs about the claims', () => {
  async function start(
    entities: Entity[],
    file?: object,
    settings: object = { annotations: { lifecycleExceptions: true } },
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apigee-annotations-'));
    const sources = file
      ? { baseDir: dir, spaces: { path: 'spaces.json' } }
      : {};
    if (file) {
      fs.writeFileSync(path.join(dir, 'spaces.json'), JSON.stringify(file));
    }
    const logger = mockServices.logger.mock();
    await startTestBackend({
      features: [
        apigeeExplorerPlugin,
        logger.factory,
        catalogServiceMock.factory({ entities }),
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: { organizations: ONE, sources, ...settings },
          },
        }),
      ],
    });
    return logger;
  }

  it('logs a conflict between Spaces and an exception that does not count, by entity', async () => {
    const logger = await start([
      system('shop', 'commerce'),
      component('orders-service', 'orders'),
      system('other', 'logistics'),
      component('claimant', 'orders', 'other'),
      component('outsider', 'stock', 'nowhere', EXCEPTION),
    ]);

    await until(() => {
      const warnings = lines(logger.warn).join('\n');
      expect(warnings).toMatch(
        /Spaces "commerce" and "logistics" claim one proxy \(component:default\/claimant, component:default\/orders-service\)/,
      );
      expect(warnings).toMatch(
        /lifecycle exception of component:default\/outsider is ignored/,
      );
    });
  });

  it('ignores the exceptions of annotations by default, in one line', async () => {
    const logger = await start(
      [
        system('shop', 'commerce'),
        component('one', 'orders', 'shop', EXCEPTION),
        component('two', 'stock', 'shop', EXCEPTION),
      ],
      undefined,
      {},
    );

    await until(() =>
      expect(lines(logger.warn)).toContain(
        'Annotation source: lifecycle exceptions set by annotation are ignored (2 claim(s)): apigeeExplorer.annotations.lifecycleExceptions is off',
      ),
    );
    expect(
      lines(logger.warn).filter(l => l.includes('lifecycle')),
    ).toHaveLength(1);
  });

  it('knows the placements of spaces.json: the exception of its Space counts, a joiner is told', async () => {
    const logger = await start(
      [
        system('shop', 'commerce'),
        component('owner', 'orders', 'shop', EXCEPTION),
        component('joiner', 'stock', 'shop'),
      ],
      {
        schemaVersion: '1.0',
        spaces: [
          {
            id: 'commerce',
            title: 'Commerce',
            owner: 'group:default/team-a',
            proxies: [{ name: 'orders' }],
          },
        ],
      },
    );

    await until(() =>
      expect(lines(logger.warn).join('\n')).toContain(
        'component:default/joiner puts a proxy in Space "commerce", which spaces.json declares',
      ),
    );
    expect(lines(logger.warn).join('\n')).not.toContain('is ignored');
  });
});
