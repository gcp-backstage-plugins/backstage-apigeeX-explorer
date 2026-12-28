import { mockServices } from '@backstage/backend-test-utils';
import { inventoryReader } from './read';

const body = {
  status: 'ok',
  sources: { spaces: { status: 'ok' }, annotations: { status: 'ok' } },
  spaces: [],
  proxies: [],
  page: { limit: 1000, offset: 0, total: 0 },
};

function setup(response: Response) {
  const fetch = jest.fn(async () => response);
  const auth = mockServices.auth();
  const token = jest.spyOn(auth, 'getPluginRequestToken');
  const read = inventoryReader({
    auth,
    discovery: mockServices.discovery(),
    fetch: fetch as any,
  });
  return { read, fetch, token };
}

it('reads the inventory of the backend plugin with a token for it', async () => {
  const t = setup(new Response(JSON.stringify(body)));
  await expect(t.read('org a', 1000)).resolves.toEqual(body);
  const [url, init] = t.fetch.mock.calls[0] as any[];
  expect(url).toMatch(
    /\/api\/apigee-explorer\/v1\/inventory\?organization=org\+a&limit=1000&offset=1000$/,
  );
  expect(init.headers.authorization).toMatch(/^Bearer .+/);
  expect(init.redirect).toBe('error');
  // A backend that never answers does not hold the task.
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(t.token).toHaveBeenCalledWith(
    expect.objectContaining({ targetPluginId: 'apigee-explorer' }),
  );
});

it.each([
  ['refused', new Response(JSON.stringify(body), { status: 403 })],
  ['of another shape', new Response('{"status":"ok"}')],
  ['not JSON', new Response('<html>')],
])('fails on an answer %s', async (_name, response) => {
  await expect(setup(response).read('org-a', 0)).rejects.toThrow();
});
