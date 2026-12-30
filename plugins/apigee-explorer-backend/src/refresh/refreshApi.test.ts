/** "Refresh now" in a started backend (#30): who gets in, what they are told, what is read again. */
import {
  mockCredentials,
  mockServices,
  startTestBackend,
} from '@backstage/backend-test-utils';
import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createApigeeInventoryClient } from '../apigee';
import { fixtureTransport, STUB_BASE_URL, TOKEN } from '../apigee/testSupport';
import { createApigeeExplorerPlugin } from '../plugin';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { platform, served } from './testKeys';

jest.setTimeout(120_000);

const BASE = '/api/apigee-explorer/v1';
const AUDIENCE = 'https://backstage.example.com';
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const spacesDocument = (title: string) =>
  JSON.stringify({
    schemaVersion: '1.1',
    spaces: [{ id: 'orders', title, owner: 'group:default/a', proxies: [] }],
  });

describePostgres('refresh now in the started plugin', () => {
  const database = postgres();
  let gitlab: Awaited<ReturnType<typeof platform>>;
  beforeAll(async () => {
    gitlab = await platform('https://scm.example.com');
  });

  const job = (change: Record<string, unknown> = {}) =>
    gitlab.sign({
      aud: AUDIENCE,
      project_id: '42',
      ref: 'main',
      ref_type: 'branch',
      ref_protected: 'true',
      pipeline_source: 'push',
      ...change,
    });

  async function start(
    refresh: object | null = {},
    decision: AuthorizeResult | 'no answer' = AuthorizeResult.ALLOW,
  ) {
    const knex = await database();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-api-'));
    dirs.push(dir);
    const write = (text: string) =>
      // test: temporary directory, name written in the test
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      fs.writeFileSync(path.join(dir, 'spaces.json'), text);
    write(spacesDocument('Before'));
    const tasks = new Map<string, (signal: AbortSignal) => unknown>();
    const run = async (id: string) => {
      await tasks.get(id)!(new AbortController().signal);
    };
    const logger = mockServices.logger.mock();
    logger.child.mockReturnValue(logger);
    const stub = fixtureTransport();
    const keys = served(gitlab);
    const authorize = jest.fn();
    const { server } = await startTestBackend({
      features: [
        createApigeeExplorerPlugin({
          fetch: keys as unknown as typeof fetch,
          apigeeClient: options =>
            createApigeeInventoryClient({
              ...options,
              baseUrl: STUB_BASE_URL,
              transport: stub.transport,
              tokenProvider: async () => TOKEN,
            }),
        }),
        createServiceFactory({
          service: coreServices.logger,
          deps: {},
          factory: () => logger,
        }),
        createServiceFactory({
          service: coreServices.database,
          deps: {},
          factory: () => ({ getClient: async () => knex }),
        }),
        createServiceFactory({
          service: coreServices.permissions,
          deps: {},
          factory: () =>
            ({
              authorize: async (requests: any[]) => {
                authorize(requests[0].permission.name);
                if (
                  decision === 'no answer' &&
                  requests[0].permission.name === 'apigee-explorer.refresh'
                ) {
                  throw new Error('the permission service does not answer');
                }
                return requests.map(r => ({
                  result:
                    r.permission.name === 'apigee-explorer.refresh'
                      ? decision
                      : AuthorizeResult.ALLOW,
                }));
              },
              authorizeConditional: async () => [],
            } as any),
        }),
        mockServices.httpAuth.factory({
          defaultCredentials: mockCredentials.none(),
        }),
        createServiceFactory({
          service: coreServices.scheduler,
          deps: {},
          factory: () =>
            ({
              scheduleTask: async (task: any) => {
                tasks.set(task.id, task.fn);
                if (task.id === 'spaces-refresh' || task.id === 'inventory') {
                  await run(task.id);
                }
              },
              triggerTask: async () => {},
            } as any),
        }),
        catalogServiceMock.factory({ entities: [] }),
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: {
              organizations: [{ name: 'my-org', environments: ['env-dev'] }],
              sources: { baseDir: dir, spaces: { path: 'spaces.json' } },
              ...(refresh === null
                ? {}
                : {
                    refresh: {
                      enabled: true,
                      callers: [
                        {
                          provider: 'gitlab',
                          issuer: gitlab.issuer,
                          audience: AUDIENCE,
                          projectId: '42',
                          branch: 'main',
                        },
                      ],
                      ...refresh,
                    },
                  }),
            },
          },
        }),
      ],
    });
    const api = request(server);
    const port = () => (server.address() as { port: number }).port;
    const user = { authorization: mockCredentials.user.header() };
    const ci = (token: string | undefined, scope = 'spaces') => {
      const call = api.post(`${BASE}/refresh/ci?scope=${scope}`);
      return token ? call.set('authorization', `Bearer ${token}`) : call;
    };
    const spacesTitle = async () =>
      (await api.get(`${BASE}/spaces`).set(user)).body.spaces[0].title;
    const logged = () =>
      JSON.stringify(
        [logger.info, logger.warn, logger.error, logger.debug].map(
          m => m.mock.calls,
        ),
      );
    return {
      http: api,
      port,
      ci,
      user,
      write,
      run,
      spacesTitle,
      logged,
      keys,
      authorize,
      stub,
    };
  }

  it('reads the file again for a CI job, and says how it went', async () => {
    const t = await start();
    t.write(spacesDocument('After'));
    expect(await t.spacesTitle()).toBe('Before');
    const token = await job();
    const asked = await t.ci(token);
    expect(asked.status).toBe(202);
    expect(asked.body).toEqual({
      runId: expect.any(String),
      coalesced: false,
    });
    await t.run('refresh-spaces');
    await t.run('refresh-spaces');
    expect(await t.spacesTitle()).toBe('After');
    const done = await t.http
      .get(`${BASE}/runs/${asked.body.runId}`)
      .set(t.user);
    expect(done.body).toMatchObject({ scope: 'spaces', state: 'succeeded' });
    // Nothing of the token is written anywhere.
    for (const piece of token.split('.'))
      expect(t.logged()).not.toContain(piece);
  });

  it('answers every refusal the same, and tells the log alone why', async () => {
    const t = await start();
    const answers = [
      await t.ci(undefined),
      await t.ci('hello'),
      await t.ci(await job({ project_id: '43' })),
      await t.ci(await job({ ref_protected: 'false' })),
      await t.ci(await job({ aud: 'elsewhere' })),
      await t.ci(await job()).send({ anything: true }),
      await t.ci(await job({ ref: 'x' }), 'nonsense'),
    ];
    for (const answer of answers) {
      expect([answer.status, answer.body]).toEqual([
        401,
        { error: { code: 'REFUSED', message: 'Refused' } },
      ]);
    }
    for (const reason of [
      'no-token',
      'not-a-token',
      'project',
      'unprotected',
      'audience',
      'a body',
      'branch',
    ]) {
      expect(t.logged()).toContain(`Refresh refused: ${reason}`);
    }
  });

  it('opens nothing else to a CI token', async () => {
    const t = await start();
    const token = await job();
    for (const url of [
      '/spaces',
      '/inventory',
      '/status',
      // The traffic (#177).
      '/spaces/orders/usage',
      '/usage/proxies/billing-api',
      '/usage/candidates',
    ]) {
      const answer = await t.http
        .get(`${BASE}${url}`)
        .set('authorization', `Bearer ${token}`);
      expect(answer.status).toBe(401);
    }
    const asUser = await t.http
      .post(`${BASE}/refresh?scope=spaces`)
      .set('authorization', `Bearer ${token}`);
    expect(asUser.status).toBe(401);
    expect((await t.http.post(`${BASE}/refresh?scope=spaces`)).status).toBe(
      401,
    );
    expect((await t.http.get(`${BASE}/spaces`)).status).toBe(401);
    // Only the CI route is opened: its neighbours keep the default policy.
    for (const url of ['/refresh', '/refresh/other', '/runs/x']) {
      expect((await t.http.get(`${BASE}${url}`)).status).toBe(401);
    }
  });

  it('lets a user in with the refresh permission only', async () => {
    const allowed = await start();
    const asked = await allowed.http
      .post(`${BASE}/refresh?scope=spaces`)
      .set(allowed.user);
    expect(asked.status).toBe(202);
    expect(allowed.authorize).toHaveBeenLastCalledWith(
      'apigee-explorer.refresh',
    );
    const service = await allowed.http
      .post(`${BASE}/refresh?scope=spaces`)
      .set('authorization', mockCredentials.service.header());
    expect(service.status).toBe(403);
    const denied = await start({}, AuthorizeResult.DENY);
    expect(
      (await denied.http.post(`${BASE}/refresh?scope=spaces`).set(denied.user))
        .status,
    ).toBe(403);
    expect(
      (
        await denied.http
          .get(`${BASE}/runs/${asked.body.runId}`)
          .set(denied.user)
      ).status,
    ).toBe(403);
  });

  it('names what it cannot read, and accepts no body from a user either', async () => {
    const t = await start({ allowedScopes: ['inventory'] });
    const post = (query: string) =>
      t.http.post(`${BASE}/refresh${query}`).set(t.user);
    expect((await post('?scope=usage')).status).toBe(400);
    expect((await post('?scope=desired-state')).body.error.message).toContain(
      'it can: spaces, inventory',
    );
    expect((await post('')).status).toBe(400);
    expect((await post('?scope=spaces&environment=x')).status).toBe(400);
    expect((await post('?scope=spaces')).status).toBe(403);
    expect((await post('?scope=inventory').send('x')).status).toBe(400);
    expect((await t.ci(await job())).status).toBe(403);
  });

  it('offers it in the status to a permitted user only, with what it can read', async () => {
    const status = async (t: Awaited<ReturnType<typeof start>>) =>
      (await t.http.get(`${BASE}/status`).set(t.user)).body;
    const on = await start({ allowedScopes: ['spaces', 'usage'] });
    expect((await status(on)).refresh).toEqual({ scopes: ['spaces'] });
    const service = await on.http
      .get(`${BASE}/status`)
      .set('authorization', mockCredentials.service.header());
    expect(service.body.refresh).toBeUndefined();
    const denied = await start({}, AuthorizeResult.DENY);
    expect((await status(denied)).refresh).toBeUndefined();
    const off = await start({ enabled: false });
    expect((await status(off)).refresh).toBeUndefined();
  });

  it('answers the status, without the action, when the permission service does not answer', async () => {
    const t = await start({}, 'no answer');
    const res = await t.http.get(`${BASE}/status`).set(t.user);
    expect(res.status).toBe(200);
    expect(res.body.configured).toBe(true);
    expect(res.body.refresh).toBeUndefined();
  });

  it('collects the inventory again', async () => {
    const t = await start();
    const asked = await t.ci(await job(), 'inventory');
    expect(asked.status).toBe(202);
    await t.run('refresh-inventory');
    await t.run('refresh-inventory');
    const done = await t.http
      .get(`${BASE}/runs/${asked.body.runId}`)
      .set(t.user);
    expect(done.body).toMatchObject({ state: 'succeeded' });
    expect(t.stub.requests.length).toBeGreaterThan(0);
  });

  it('says when to come back', async () => {
    const t = await start();
    await t.ci(await job());
    await t.run('refresh-spaces');
    await t.run('refresh-spaces');
    const soon = await t.ci(await job());
    expect(soon.status).toBe(429);
    expect(Number(soon.headers['retry-after'])).toBeGreaterThan(200);
    // In the body too: a page on another origin cannot read the header.
    expect(soon.body.error.details).toEqual({
      retryAfterSeconds: Number(soon.headers['retry-after']),
    });
  });

  it('limits the refusals of an address, never a valid token', async () => {
    const t = await start({ maxRequestsPerMinute: 2 });
    expect((await t.ci('a')).status).toBe(401);
    expect((await t.ci('b')).status).toBe(401);
    for (let i = 0; i < 5; i++) {
      const more = await t.ci('c');
      expect([more.status, more.headers['retry-after']]).toEqual([429, '60']);
    }
    expect((await t.ci(await job())).status).toBe(202);
  });

  it('limits what one signed-in user asks', async () => {
    const t = await start({ maxRequestsPerMinute: 2 });
    const post = (scope: string) =>
      t.http.post(`${BASE}/refresh?scope=${scope}`).set(t.user);
    // Counted whatever the answer.
    expect((await post('usage')).status).toBe(400);
    expect((await post('usage')).status).toBe(400);
    const third = await post('spaces');
    expect([third.status, third.headers['retry-after']]).toEqual([429, '60']);
    expect((await t.ci(await job())).status).toBe(202);
  });

  it('gives the same run again to a job that lost the answer', async () => {
    const t = await start();
    const token = await job();
    const first = await t.ci(token);
    const again = await t.ci(token);
    expect([again.status, again.body]).toEqual([
      202,
      { runId: first.body.runId, coalesced: true },
    ]);
  });

  it('refuses a body sent in chunks', async () => {
    const t = await start();
    const token = await job();
    // Without a length: what `transfer-encoding: chunked` announces.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const call = http.request(
        {
          port: t.port(),
          method: 'POST',
          path: `${BASE}/refresh/ci?scope=spaces`,
          headers: {
            authorization: `Bearer ${token}`,
            'transfer-encoding': 'chunked',
          },
        },
        res => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      call.on('error', reject);
      call.write('x');
      call.end();
    });
    expect(status).toBe(401);
    expect(t.logged()).toContain('Refresh refused: a body');
  });

  it.each([
    ['unconfigured', null],
    ['switched off', { enabled: false }],
  ])('has no route while %s', async (_name, refresh) => {
    const t = await start(refresh);
    expect((await t.ci(await job())).status).toBe(401);
    expect(
      (await t.http.post(`${BASE}/refresh?scope=spaces`).set(t.user)).status,
    ).toBe(404);
  });

  it('keeps the CI route closed when no caller is configured', async () => {
    const t = await start({ callers: [] });
    expect((await t.ci(await job())).status).toBe(401);
    expect(t.logged()).not.toContain('Refresh refused');
    expect(
      (await t.http.post(`${BASE}/refresh?scope=spaces`).set(t.user)).status,
    ).toBe(202);
  });
});
