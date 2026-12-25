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
    expect(productRequests(stub).map(r => r.method)).toEqual(['GET']);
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
    expect(productRequests(stub)).toHaveLength(2);
    expect(
      new URL(productRequests(stub)[1].url).searchParams.get('startKey'),
    ).toBe('p999');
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
    expect(productRequests(stub).length).toBeLessThanOrEqual(20);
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
});
