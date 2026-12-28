/** The API products of a collection (#154): read only when asked, bounded, and a partial read said. */
import { createApigeeInventoryClient } from './client';
import {
  fixtureTransport,
  json,
  readFixture,
  STUB_BASE_URL,
  TOKEN,
} from './testSupport';

const PATH = '/v1/organizations/my-org/apiproducts';
const expected = JSON.parse(readFixture('expected/api-products.json'));

function client(options: Parameters<typeof fixtureTransport>[0] = {}) {
  const stub = fixtureTransport(options);
  return {
    stub,
    api: createApigeeInventoryClient({
      baseUrl: STUB_BASE_URL,
      transport: stub.transport,
      tokenProvider: async () => TOKEN,
      backoffBaseMs: 1,
      backoffMaxMs: 2,
    }),
  };
}
const productRequests = (stub: ReturnType<typeof fixtureTransport>) =>
  stub.requests.filter(r => new URL(r.url).pathname === PATH);

const collect = (
  api: ReturnType<typeof client>['api'],
  apiProducts?: boolean,
) => api.collectInventory('my-org', ['env-dev'], { apiProducts });

describe('the API products of a collection', () => {
  it('are not asked for unless the switch is on', async () => {
    const { api, stub } = client();
    const { snapshot } = await collect(api);
    expect(productRequests(stub)).toHaveLength(0);
    expect(snapshot).not.toHaveProperty('apiProducts');
  });

  it('are read with a GET, expanded, and normalised', async () => {
    const { api, stub } = client();
    const { snapshot } = await collect(api, true);
    expect(snapshot.apiProducts).toEqual(expected);
    // The second call confirms that the short page was the last.
    expect(productRequests(stub).map(r => r.method)).toEqual(['GET', 'GET']);
  });

  const page = (from: number, count: number) =>
    json(200, {
      apiProduct: Array.from({ length: count }, (_, i) => ({
        name: `p${from + i}`,
      })),
    });

  it('are read page by page from the last name, each once', async () => {
    const { api, stub } = client({
      respond: (request, key) => {
        if (!key.startsWith(PATH)) return undefined;
        const start = new URL(request.url).searchParams.get('startKey');
        // `startKey` names the first product of the next answer.
        return start === null ? page(0, 1000) : page(999, 3);
      },
    });
    const { snapshot } = await collect(api, true);
    expect(snapshot.apiProducts).toMatchObject({ coverage: 'complete' });
    expect(snapshot.apiProducts!.items).toHaveLength(1002);
    expect(
      productRequests(stub).map(r =>
        new URL(r.url).searchParams.get('startKey'),
      ),
    ).toEqual([null, 'p999', 'p1001']);
  });

  it('are partial, and said so, past the bound of pages', async () => {
    const { api, stub } = client({
      respond: (request, key) => {
        if (!key.startsWith(PATH)) return undefined;
        const start = new URL(request.url).searchParams.get('startKey');
        return page(start === null ? 0 : Number(start.slice(1)), 1000);
      },
    });
    const { snapshot, warnings } = await collect(api, true);
    expect(snapshot.apiProducts!.coverage).toBe('partial');
    expect(productRequests(stub)).toHaveLength(21);
    expect(warnings.map(w => w.code)).toContain('api-products-partial');
  });

  it.each([
    [403, 'apigee.apiproducts.list'],
    [500, 'ApigeeRequestError'],
  ])(
    'are partial when the read answers %i, and the rest is kept',
    async (status, said) => {
      const { api } = client({
        respond: (_request, key) =>
          key.startsWith(PATH) ? json(status, {}) : undefined,
      });
      const { snapshot, warnings } = await collect(api, true);
      expect(snapshot.apiProducts).toEqual({ coverage: 'partial', items: [] });
      expect(snapshot.deployments.length).toBeGreaterThan(0);
      const warning = warnings.find(w => w.code === 'api-products-partial')!;
      expect(warning.message).toContain(said);
    },
  );

  const answer = (body: unknown, status = 200) => ({
    respond: (_request: unknown, key: string) =>
      key.startsWith(PATH) ? json(status, body) : undefined,
  });

  it('go on past a short page that was not the last one', async () => {
    const { api } = client({
      respond: (request, key) => {
        if (!key.startsWith(PATH)) return undefined;
        const start = new URL(request.url).searchParams.get('startKey');
        if (start === null) return page(0, 2);
        return start === 'p1' ? page(1, 3) : page(3, 1);
      },
    });
    const { snapshot } = await collect(api, true);
    expect(snapshot.apiProducts!.coverage).toBe('complete');
    expect(snapshot.apiProducts!.items.map(p => p.name)).toEqual([
      'p0',
      'p1',
      'p2',
      'p3',
    ]);
  });

  it('stop at a full page that repeats, partial', async () => {
    const { api, stub } = client(
      answer({
        apiProduct: Array.from({ length: 1000 }, (_, i) => ({ name: `p${i}` })),
      }),
    );
    const { snapshot } = await collect(api, true);
    expect(snapshot.apiProducts!.coverage).toBe('partial');
    expect(snapshot.apiProducts!.items).toHaveLength(1000);
    expect(productRequests(stub)).toHaveLength(2);
  });

  it.each([
    ['environments', 'prod'],
    ['quota', 5],
    ['displayName', ['x']],
    ['name', 7],
  ])(
    'leave out a product whose %s has another type, partial, and say which',
    async (field, value) => {
      const { api } = client(
        answer({
          apiProduct: [{ name: 'good' }, { name: 'bad', [field]: value }],
        }),
      );
      const { snapshot, warnings } = await collect(api, true);
      expect(snapshot.apiProducts).toMatchObject({
        coverage: 'partial',
        items: [{ name: 'good' }],
      });
      expect(snapshot.apiProducts!.items).toHaveLength(1);
      expect(warnings.map(w => w.message).join()).toContain(`.${field}`);
      expect(snapshot.deployments.length).toBeGreaterThan(0);
    },
  );

  it('never refuse a product for a field the plugin does not use', async () => {
    const { api } = client(
      answer({
        apiProduct: [
          {
            name: 'a',
            scopes: 'not a list',
            createdAt: 12,
            quotaCounterScope: 3,
            apiResources: {},
            aFieldOfTomorrow: true,
          },
        ],
      }),
    );
    const { snapshot } = await collect(api, true);
    expect(snapshot.apiProducts).toMatchObject({
      coverage: 'complete',
      items: [{ name: 'a' }],
    });
  });

  it.each([
    ['is not JSON', '<html>'],
    ['is not an object', []],
    ['holds no list', { apiProduct: {} }],
  ])('are partial when the answer %s', async (_what, body) => {
    const { api } = client(answer(body));
    const { snapshot, warnings } = await collect(api, true);
    expect(snapshot.apiProducts).toEqual({ coverage: 'partial', items: [] });
    expect(snapshot.deployments.length).toBeGreaterThan(0);
    expect(warnings.map(w => w.code)).toContain('api-products-partial');
  });

  function hanging() {
    const stub = fixtureTransport();
    let asked!: () => void;
    const reached = new Promise<void>(resolve => {
      asked = resolve;
    });
    const api = createApigeeInventoryClient({
      baseUrl: STUB_BASE_URL,
      tokenProvider: async () => TOKEN,
      transport: async request => {
        if (!new URL(request.url).pathname.endsWith('/apiproducts')) {
          return stub.transport(request);
        }
        asked();
        return new Promise(() => {});
      },
    });
    return { api, reached };
  }

  it('end a listing that hangs at its own limit, a part of the run', async () => {
    const { api } = hanging();
    const { snapshot, warnings } = await api.collectInventory(
      'my-org',
      ['env-dev'],
      { apiProducts: true, timeoutMs: 4_000 },
    );
    expect(snapshot.apiProducts).toEqual({ coverage: 'partial', items: [] });
    expect(snapshot.deployments.length).toBeGreaterThan(0);
    expect(warnings.map(w => w.message).join()).toContain('ApigeeTimeoutError');
  }, 3_500);

  it('end with the run when the caller aborts, never as partial', async () => {
    const { api, reached } = hanging();
    const caller = new AbortController();
    const unheard: unknown[] = [];
    const listen = (reason: unknown) => unheard.push(reason);
    process.on('unhandledRejection', listen);
    const run = api.collectInventory('my-org', ['env-dev'], {
      apiProducts: true,
      signal: caller.signal,
    });
    const outcome = run.then(
      () => 'stored',
      (error: Error) => error.message,
    );
    await reached;
    caller.abort(new Error('stopped'));
    expect(await outcome).toBe('stopped');
    await new Promise(resolve => setTimeout(resolve, 50));
    process.off('unhandledRejection', listen);
    expect(unheard).toEqual([]);
  });
});
