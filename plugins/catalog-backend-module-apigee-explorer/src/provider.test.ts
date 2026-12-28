/** The optional EntityProvider (#25, ADR 0005 §3): what it emits, and when it emits nothing. */
import {
  entitySchemaValidator,
  resourceEntityV1alpha1Validator,
  systemEntityV1alpha1Validator,
} from '@backstage/catalog-model';
import { mockServices } from '@backstage/backend-test-utils';
import type { InventoryResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeEntityProvider } from './provider';

type Space = InventoryResponse['spaces'][number];
type Proxy = InventoryResponse['proxies'][number];

const space = (id: string, change: Partial<Space> = {}): Space => ({
  id,
  declared: true,
  title: `Title of ${id}`,
  owner: 'team-a',
  ...change,
});
const proxy = (name: string, spaceId?: string): Proxy => ({
  name,
  listed: true,
  assignment: spaceId
    ? { status: 'assigned', space: spaceId }
    : { status: 'unassigned' },
  deployedEnvironments: ['env-a'],
});

const answer = (
  spaces: Space[],
  proxies: Proxy[],
  change: Partial<InventoryResponse> = {},
): InventoryResponse => ({
  status: 'ok',
  organization: 'org-a',
  revision: 'r1',
  freshness: {
    coverage: 'complete',
    notCheckedEnvironments: [],
    unlistedCount: 0,
    staleEnvironments: [],
    failedEnvironments: [],
    warnings: [],
  } as any,
  sources: {
    spaces: { status: 'ok' },
    annotations: { status: 'ok' },
  },
  spaces,
  proxies,
  page: { limit: 1000, offset: 0, total: proxies.length },
  ...change,
});

const refs = (entities: any[]) =>
  entities.map(e => `${e.kind}:${e.metadata.namespace}/${e.metadata.name}`);

/** Proxies p0, p1, … of one Space. */
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => proxy(`p${i}`, 'payments'));
const fresh = () => answer([space('payments')], many(1)).freshness!;

function setup(
  read: (offset: number) => Promise<InventoryResponse>,
  options: {
    emitUnassigned?: boolean;
    defaultOwner?: string;
    maxRemovalPercent?: number;
    existing?: () => Promise<string[]>;
  } = {},
  organization = 'org-a',
) {
  const logger = mockServices.logger.mock();
  const connection = { applyMutation: jest.fn(), refresh: jest.fn() };
  // What the catalog holds: what was applied last.
  const held = new Set<string>();
  connection.applyMutation.mockImplementation(async (m: any) => {
    if (m.type === 'full') held.clear();
    for (const { entity } of m.entities ?? m.added) {
      held.add(refs([entity])[0].toLowerCase());
    }
  });
  const provider = new ApigeeEntityProvider({
    organization,
    maxRemovalPercent: 20,
    existing: async () => [...held],
    read: (_organization, offset) => read(offset),
    emitUnassigned: false,
    ...options,
    logger,
    schedule: async () => {},
  });
  const run = async () => {
    await provider.connect(connection);
    await provider.run();
  };
  const last = () => connection.applyMutation.mock.calls.at(-1)?.[0];
  const emitted = () =>
    (last().entities ?? last().added).map((e: any) => e.entity);
  const warned = () => logger.warn.mock.calls.map(c => c[0]).join('\n');
  return { provider, connection, run, emitted, warned, last, held };
}

const one = (spaces: Space[], proxies: Proxy[]) => async () =>
  answer(spaces, proxies);
describe('what is emitted', () => {
  it('one System per Space and one Resource per proxy of it, in the namespace of the organisation', async () => {
    const t = setup(
      one(
        [space('payments', { domain: 'money', description: 'Pays' })],
        [proxy('billing-api', 'payments'), proxy('lost-api')],
      ),
    );
    await t.run();
    const marks = {
      'backstage.io/managed-by-location': 'apigee-explorer:org-a',
      'backstage.io/managed-by-origin-location': 'apigee-explorer:org-a',
      'apigee.googleapis.com/organization': 'org-a',
    };
    expect(t.emitted()).toEqual([
      {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'System',
        metadata: {
          namespace: 'org-a',
          name: 'payments',
          title: 'Title of payments',
          description: 'Pays',
          annotations: {
            ...marks,
            'apigee.googleapis.com/space': 'payments',
          },
        },
        spec: {
          owner: 'group:default/team-a',
          domain: 'domain:default/money',
        },
      },
      {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Resource',
        metadata: {
          namespace: 'org-a',
          name: 'billing-api',
          annotations: {
            ...marks,
            'apigee.googleapis.com/proxy-name': 'billing-api',
          },
        },
        spec: {
          type: 'apigee-api-proxy',
          owner: 'group:default/team-a',
          system: 'system:org-a/payments',
        },
      },
    ]);
    const mutation = t.connection.applyMutation.mock.calls[0][0];
    expect(mutation.type).toBe('full');
    expect(mutation.entities.map((e: any) => e.locationKey)).toEqual([
      'apigee-explorer:org-a',
      'apigee-explorer:org-a',
    ]);
    expect(t.provider.getProviderName()).toBe('apigee-explorer:org-a');
  });

  it('entities the catalog accepts', async () => {
    const t = setup(
      one([space('payments', { domain: 'money' })], [proxy('a', 'payments')]),
    );
    await t.run();
    const [system, resource] = t.emitted();
    const validate = entitySchemaValidator();
    expect(() => [validate(system), validate(resource)]).not.toThrow();
    expect(await systemEntityV1alpha1Validator.check(system)).toBe(true);
    expect(await resourceEntityV1alpha1Validator.check(resource)).toBe(true);
  });

  it('keeps an owner given in full', async () => {
    const t = setup(
      one(
        [space('payments', { owner: 'group:platform/team-a' })],
        [proxy('a', 'payments')],
      ),
    );
    await t.run();
    expect(t.emitted().map((e: any) => e.spec.owner)).toEqual([
      'group:platform/team-a',
      'group:platform/team-a',
    ]);
  });

  it('the proxies in no Space only when asked, with the default owner', async () => {
    const t = setup(one([], [proxy('lost-api')]), {
      emitUnassigned: true,
      defaultOwner: 'platform',
    });
    await t.run();
    expect(refs(t.emitted())).toEqual(['Resource:org-a/lost-api']);
    expect(t.emitted()[0].spec).toEqual({
      type: 'apigee-api-proxy',
      owner: 'group:default/platform',
    });
  });

  it('no proxy in no Space unless asked', async () => {
    const t = setup(one([], [proxy('lost-api')]), {
      defaultOwner: 'platform',
    });
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
  });

  it('no longer a proxy that is gone', async () => {
    let proxies = [proxy('a', 'payments'), proxy('b', 'payments')];
    const t = setup(async () => answer([space('payments')], proxies));
    await t.run();
    proxies = [proxy('a', 'payments')];
    await t.provider.run();
    expect(refs(t.emitted())).toEqual([
      'System:org-a/payments',
      'Resource:org-a/a',
    ]);
  });

  it('every page, each Space once', async () => {
    const pages = [proxy('a', 'payments'), proxy('b', 'payments')];
    const t = setup(async offset =>
      answer([space('payments')], [pages[offset]], {
        page: { limit: 1, offset, total: 2 },
      }),
    );
    await t.run();
    expect(refs(t.emitted())).toEqual([
      'System:org-a/payments',
      'Resource:org-a/a',
      'Resource:org-a/b',
    ]);
  });
});

describe('what is left out, and said', () => {
  it('names that are no entity name, never renamed', async () => {
    const t = setup(
      one(
        [space('payments'), space('bad space')],
        [
          proxy('ok', 'payments'),
          proxy('has space', 'payments'),
          proxy('x'.repeat(64), 'payments'),
          proxy('OK', 'payments'),
          proxy('under-bad', 'bad space'),
        ],
      ),
    );
    await t.run();
    expect(refs(t.emitted())).toEqual([
      'System:org-a/payments',
      'Resource:org-a/ok',
    ]);
    expect(t.warned()).toContain('"has space"');
    expect(t.warned()).toContain('"bad space"');
    expect(t.warned()).toContain('"OK"');
  });

  it('a Space with no owner or one that is no reference, and its proxies', async () => {
    const t = setup(
      one(
        [space('a', { owner: undefined }), space('b', { owner: 'x:/' })],
        [proxy('p', 'a'), proxy('q', 'b')],
      ),
    );
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
    expect(t.warned()).toMatch(/owner/);
  });

  it('a Space the catalog declares, which has its own System', async () => {
    const t = setup(
      one([space('mine', { declared: false })], [proxy('p', 'mine')]),
    );
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
  });

  it('an organisation whose name is no namespace', async () => {
    const t = setup(
      one([space('payments')], [proxy('a', 'payments')]),
      {},
      'bad_org',
    );
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
    expect(t.warned()).toContain('bad_org');
  });
});

describe('the finer points', () => {
  it.each([
    [{ owner: 'group:default/team a' }],
    [{ owner: 'group:not a namespace/team' }],
    [{ domain: 'not a domain' }],
  ])('leaves out a Space with %o', async change => {
    const t = setup(one([space('payments', change)], [proxy('a', 'payments')]));
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
  });

  it('emits a deployed proxy Apigee does not list, and none in a conflict', async () => {
    const t = setup(
      one(
        [space('payments')],
        [
          { ...proxy('hidden', 'payments'), listed: false },
          {
            ...proxy('torn'),
            assignment: { status: 'conflict', spaces: ['a', 'b'] },
          },
        ],
      ),
      { emitUnassigned: true, defaultOwner: 'platform' },
    );
    await t.run();
    expect(refs(t.emitted())).toEqual([
      'System:org-a/payments',
      'Resource:org-a/hidden',
    ]);
  });

  it('keeps what the first page says of the whole reading, and each Space once without a word', async () => {
    const pages = [proxy('a', 'payments'), proxy('b', 'payments')];
    const complete = answer([], []).freshness!;
    const t = setup(async offset =>
      answer([space('payments')], [pages[offset]], {
        page: { limit: 1, offset, total: 2 },
        freshness: offset ? complete : { ...complete, warnings: ['outdated'] },
      }),
    );
    await t.run();
    expect(t.last().type).toBe('delta');
    expect(t.warned()).not.toContain('not emitted');
  });

  it.each([
    // A small set loses up to 5, and no more than half: of 13 entities, 5.
    [12, 7, 'full'],
    [12, 6, 'delta'],
  ])('from %i proxies to %i: %s', async (before, then, type) => {
    let proxies = many(before);
    const t = setup(async () => answer([space('payments')], proxies));
    await t.run();
    proxies = many(then);
    await t.provider.run();
    expect(t.last().type).toBe(type);
  });

  it('asks the catalog nothing with a ceiling of 100', async () => {
    const existing = jest.fn(async () => {
      throw new Error('down');
    });
    const t = setup(one([space('payments')], many(1)), {
      maxRemovalPercent: 100,
      existing,
    });
    await t.run();
    expect(t.last().type).toBe('full');
    expect(existing).not.toHaveBeenCalled();
  });

  it('lists twenty names and counts the others', async () => {
    const t = setup(
      one(
        [space('payments')],
        Array.from({ length: 23 }, (_, i) => proxy(`bad ${i}`, 'payments')),
      ),
    );
    await t.run();
    expect(t.warned()).toContain('"bad 19"');
    expect(t.warned()).not.toContain('"bad 20"');
    expect(t.warned()).toContain('and 3 more');
  });

  it('compares references without regard to case', async () => {
    const t = setup(async () => answer([space('payments')], many(2)), {
      existing: async () =>
        ['SYSTEM:ORG-A/PAYMENTS'].concat(
          Array.from({ length: 8 }, () => 'Resource:Org-A/P0'),
        ),
    });
    await t.run();
    expect(t.last().type).toBe('full');
  });
});

describe('nothing is applied, the previous entities stay', () => {
  const full = () => answer([space('payments')], [proxy('a', 'payments')]);
  it.each<[string, (offset: number) => Promise<InventoryResponse>]>([
    [
      'the backend does not answer',
      async () => {
        throw new Error('down');
      },
    ],
    ['still collecting', async () => ({ ...full(), status: 'collecting' })],
    ['unavailable', async () => ({ ...full(), status: 'unavailable' })],
    [
      'data that changed between two pages',
      async offset => ({
        ...full(),
        revision: `r${offset}`,
        page: { limit: 1, offset, total: 2 },
      }),
    ],
    [
      'a page that is empty before the end',
      async offset => ({
        ...full(),
        proxies: offset ? [] : full().proxies,
        page: { limit: 1, offset, total: 3 },
      }),
    ],
  ])('when %s', async (_name, read) => {
    const t = setup(read);
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
    expect(t.warned()).toContain('org-a');
  });
});

describe('only a complete and recent reading removes', () => {
  it.each<[string, Partial<InventoryResponse>, string]>([
    [
      'an environment could not be read',
      {
        freshness: {
          ...fresh(),
          coverage: 'partial',
          failedEnvironments: [
            { environment: 'env-b', errorClass: 'ApigeeAuthError' },
          ],
        },
      },
      'env-b',
    ],
    [
      'an environment was not read',
      {
        freshness: {
          ...fresh(),
          coverage: 'partial',
          notCheckedEnvironments: ['env-c'],
        },
      },
      'env-c',
    ],
    [
      'the inventory is old',
      { freshness: { ...fresh(), warnings: ['outdated'] } },
      'outdated',
    ],
    [
      'an environment holds old data',
      { freshness: { ...fresh(), warnings: ['environments-stale'] } },
      'environments-stale',
    ],
    [
      'the collector is off',
      { freshness: { ...fresh(), warnings: ['collector-off'] } },
      'collector-off',
    ],
    [
      'the last collection failed',
      { freshness: { ...fresh(), warnings: ['last-run-failed'] } },
      'last-run-failed',
    ],
    ['nothing says how complete it is', { freshness: undefined }, 'complete'],
    [
      'spaces.json was not read again',
      {
        sources: {
          spaces: { status: 'invalid-update' },
          annotations: { status: 'ok' },
        },
      },
      'invalid-update',
    ],
    [
      'the annotations could not be read',
      {
        sources: {
          spaces: { status: 'ok' },
          annotations: { status: 'stale' },
        },
      },
      'annotations',
    ],
  ])('when %s: additions only', async (_name, change, said) => {
    let state: Partial<InventoryResponse> = {};
    let proxies = many(2);
    const t = setup(async () => answer([space('payments')], proxies, state));
    await t.run();
    state = change;
    proxies = [...many(1), proxy('new', 'payments')];
    await t.provider.run();
    expect(t.last().type).toBe('delta');
    expect(t.last().removed).toEqual([]);
    expect(refs(t.emitted())).toContain('Resource:org-a/new');
    expect(t.held).toContain('resource:org-a/p1');
    expect(t.warned()).toContain(said);
  });

  it('a name of spaces.json that Apigee does not list is named, is no entity, and the others go on', async () => {
    const stale: Proxy = {
      ...proxy('gone-api', 'payments'),
      listed: false,
      deployedEnvironments: [],
    };
    const t = setup(async () =>
      answer([space('payments')], [proxy('a', 'payments'), stale], {
        freshness: { ...fresh(), coverage: 'partial', unlistedCount: 1 },
      }),
    );
    await t.run();
    expect(refs(t.emitted())).toEqual([
      'System:org-a/payments',
      'Resource:org-a/a',
    ]);
    expect(t.warned()).toContain('"gone-api"');
  });
});

describe('a reading never removes everything', () => {
  const after = async (
    before: number,
    then: number,
    options: Parameters<typeof setup>[1] = {},
  ) => {
    let proxies = many(before);
    let spaces = [space('payments')];
    const t = setup(async () => answer(spaces, proxies), options);
    await t.run();
    proxies = many(then);
    if (!then) spaces = [];
    await t.provider.run();
    return t;
  };

  // The System is one of the entities.
  it.each([
    [3, 1, 'full'],
    [99, 79, 'full'],
    [99, 78, 'delta'],
    [4, 1, 'delta'],
  ])('from %i proxies to %i: %s', async (before, then, type) => {
    const t = await after(before, then);
    expect(t.last().type).toBe(type);
  });

  it('keeps everything when the reading is empty, and says how much it kept', async () => {
    const t = await after(3, 0);
    expect(t.connection.applyMutation).toHaveBeenCalledTimes(1);
    expect(t.held.size).toBe(4);
    expect(t.warned()).toMatch(/4 of 4.*maxRemovalPercent/s);
  });

  it('keeps everything when the first reading ever is empty', async () => {
    const t = setup(one([], []));
    await t.run();
    expect(t.connection.applyMutation).not.toHaveBeenCalled();
  });

  it('removes on purpose with a ceiling of 100', async () => {
    const t = await after(3, 0, { maxRemovalPercent: 100 });
    expect(t.last()).toEqual({ type: 'full', entities: [] });
  });

  it('removes nothing when what the catalog holds cannot be read', async () => {
    const t = setup(async () => answer([space('payments')], many(2)), {
      existing: async () => {
        throw new Error('down');
      },
    });
    await t.run();
    expect(t.last().type).toBe('delta');
  });
});
