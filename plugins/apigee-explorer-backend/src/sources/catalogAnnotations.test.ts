import {
  coreServices,
  createServiceFactory,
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
  parseSpaces,
  resolveSpaces,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { apigeeExplorerPlugin } from '../plugin';
import {
  CATALOG_PAGE_SIZE,
  CatalogAnnotationsSource,
  MAX_ENTITIES,
  MAX_NAMES_PER_ENTITY,
  MAX_WARNINGS,
  readAnnotations,
} from './catalogAnnotations';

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
          { name: 'orders', source: 'annotation' },
          { name: 'refunds', source: 'annotation' },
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
      { code: 'unknown-organization', entity: 'component:default/lost' },
      { code: 'missing-organization', entity: 'component:default/member' },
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

  it('reads lifecycle exceptions, and applies none when two entities disagree', () => {
    const exception = (value: string) => ({
      [APIGEE_ANNOTATIONS.lifecycleException]: value,
    });
    const entities = [
      component('a', 'orders', 'x', exception('seasonal')),
      component('b', 'stock', 'x', exception('seasonal')),
      component('c', 'stock', 'x', exception('archive')),
      component('d', 'refunds', 'x', exception('  ')),
    ];
    const out = readAnnotations(entities, ONE);

    expect(out.byOrganization.get('demo-org')!.lifecycleExceptions).toEqual([
      {
        proxy: 'orders',
        exception: 'seasonal',
        origin: 'component:default/a',
      },
    ]);
    expect(out.warnings.map(w => [w.code, w.entity])).toEqual([
      ['conflicting-lifecycle-exception', 'component:default/c'],
      ['invalid-lifecycle-exception', 'component:default/d'],
    ]);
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
