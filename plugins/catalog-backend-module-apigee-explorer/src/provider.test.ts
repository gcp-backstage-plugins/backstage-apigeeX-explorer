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

function setup(
  read: (offset: number) => Promise<InventoryResponse>,
  options: { emitUnassigned?: boolean; defaultOwner?: string } = {},
  organization = 'org-a',
) {
  const logger = mockServices.logger.mock();
  const connection = { applyMutation: jest.fn(), refresh: jest.fn() };
  const provider = new ApigeeEntityProvider({
    organization,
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
  const emitted = () =>
    connection.applyMutation.mock.calls
      .at(-1)![0]
      .entities.map((e: any) => e.entity);
  const warned = () => logger.warn.mock.calls.map(c => c[0]).join('\n');
  return { provider, connection, run, emitted, warned };
}

const one = (spaces: Space[], proxies: Proxy[]) => async () =>
  answer(spaces, proxies);
const refs = (entities: any[]) =>
  entities.map(e => `${e.kind}:${e.metadata.namespace}/${e.metadata.name}`);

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
    expect(t.emitted()).toEqual([]);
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
    expect(t.emitted()).toEqual([]);
    expect(t.warned()).toMatch(/owner/);
  });

  it('a Space the catalog declares, which has its own System', async () => {
    const t = setup(
      one([space('mine', { declared: false })], [proxy('p', 'mine')]),
    );
    await t.run();
    expect(t.emitted()).toEqual([]);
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
      'a partial inventory',
      async () => ({
        ...full(),
        freshness: { ...full().freshness!, coverage: 'partial' },
      }),
    ],
    ['no freshness at all', async () => ({ ...full(), freshness: undefined })],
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
