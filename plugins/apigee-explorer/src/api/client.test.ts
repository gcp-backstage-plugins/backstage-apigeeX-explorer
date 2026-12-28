import { ApigeeApiError, ApigeeExplorerClient } from '.';
import {
  driftAnswer,
  matrixAnswer,
  spacesAnswer,
  statusAnswer,
  unplacedAnswer,
} from '../testData';

const BASE = 'http://backend.example.com/api/apigee-explorer';

function client(answer: () => Promise<Response> | Response) {
  const fetch = jest.fn(async (_url: any) => answer());
  const api = new ApigeeExplorerClient({
    discoveryApi: { getBaseUrl: async () => BASE },
    fetchApi: { fetch: fetch as any },
  });
  return { api, fetch };
}

const json = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    json: async () => body,
  } as Response);

describe('the API client', () => {
  it.each([
    ['getStatus', (api: any) => api.getStatus(), '/v1/status', statusAnswer()],
    [
      'listSpaces',
      (api: any) => api.listSpaces({ organization: 'a b', limit: 1 }),
      '/v1/spaces?organization=a+b&limit=1',
      spacesAnswer(),
    ],
    [
      'getSpaceMatrix',
      (api: any) => api.getSpaceMatrix('a/b', { limit: 1000, offset: 1000 }),
      '/v1/spaces/a%2Fb/matrix?limit=1000&offset=1000',
      matrixAnswer(),
    ],
    [
      'getSpaceDrift',
      (api: any) => api.getSpaceDrift('a/b', { limit: 1000 }),
      '/v1/spaces/a%2Fb/drift?limit=1000',
      driftAnswer(),
    ],
    [
      'getUnplacedDrift',
      (api: any) => api.getUnplacedDrift({ organization: 'o', offset: 50 }),
      '/v1/drift/unplaced?organization=o&offset=50',
      unplacedAnswer(),
    ],
    [
      'getProxy',
      (api: any) => api.getProxy('a/b', {}),
      '/v1/proxies/a%2Fb',
      statusAnswer(),
    ],
  ])(
    '%s calls the documented route and returns the answer',
    async (_name, call, path, answer) => {
      const { api, fetch } = client(() => json(answer));
      await expect(call(api)).resolves.toEqual(answer);
      expect(fetch).toHaveBeenCalledWith(`${BASE}${path}`);
    },
  );

  it('keeps the code, the status and the details of an error', async () => {
    const { api } = client(() =>
      json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Several organisations',
            details: { organizations: ['a', 'b'] },
          },
        },
        400,
      ),
    );
    const error = await api.listSpaces({}).catch(e => e);
    expect(error).toBeInstanceOf(ApigeeApiError);
    expect(error).toMatchObject({
      code: 'INVALID_REQUEST',
      status: 400,
      details: { organizations: ['a', 'b'] },
    });
  });

  it.each([
    [
      'no answer',
      () => Promise.reject(new TypeError('failed to fetch')),
      { code: 'NETWORK' },
    ],
    [
      'an error without the envelope',
      () => json({}, 401),
      { code: 'HTTP_401', status: 401 },
    ],
    [
      'a success that is not JSON',
      () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('x');
          },
        } as any),
      { code: 'INVALID_ANSWER' },
    ],
  ])('tells %s apart', async (_name, answer, expected) => {
    const { api } = client(answer as any);
    await expect(api.getStatus()).rejects.toMatchObject(expected);
  });
});
