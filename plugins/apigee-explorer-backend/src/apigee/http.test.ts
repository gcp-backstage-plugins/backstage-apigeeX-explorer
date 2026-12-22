import {
  ApigeeAuthError,
  ApigeeCredentialsError,
  ApigeeNotFoundError,
  ApigeeReadOnlyViolation,
  ApigeeRequestError,
  ApigeeResponseError,
  ApigeeTimeoutError,
} from './errors';
import { ApigeeHttp, ApigeeHttpOptions } from './http';
import { Clock, RateLimiter } from './rateLimiter';
import { apigeeRequest } from './requests';
import { json, STUB_BASE_URL, TOKEN } from './testSupport';
import {
  TransportRefusedError,
  type ApigeeTransport,
  type ApigeeTransportRequest,
} from './transport';

/** A clock that never waits: `sleeps` records what the code asked for. */
function instantClock(): Clock & { sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => Date.now(),
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
    },
  };
}

function makeHttp(
  transport: ApigeeTransport,
  overrides: Partial<ApigeeHttpOptions> = {},
) {
  const clock = instantClock();
  const logs: string[] = [];
  const http = new ApigeeHttp({
    baseUrl: STUB_BASE_URL,
    transport,
    tokenProvider: async () => TOKEN,
    limiter: new RateLimiter(100_000, clock),
    clock,
    random: () => 0.5,
    logger: { debug: m => logs.push(m), warn: m => logs.push(m) },
    requestTimeoutMs: 30_000,
    maxAttempts: 3,
    backoffBaseMs: 500,
    backoffMaxMs: 8_000,
    ...overrides,
  });
  return { http, clock, logs };
}

const apis = apigeeRequest.apisList('my-org');

/** An organization named like a scope word of the path: an ordinary name, not a reason to refuse. */
const SCOPE_WORD = 'organizations';

/** A transport that answers with the given responses in turn, the last one for every later call. */
function scripted(...responses: Array<ReturnType<typeof json> | Error>) {
  const calls: ApigeeTransportRequest[] = [];
  const transport: ApigeeTransport = async request => {
    calls.push(request);
    const next = responses[Math.min(calls.length, responses.length) - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  return { transport, calls };
}

describe('ApigeeHttp', () => {
  describe('the request', () => {
    it('is a GET to the base URL, with the path and the query, a bearer token and no body', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const { http } = makeHttp(transport);
      await http.getJson(apis);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('GET');
      expect(calls[0].url).toBe(
        `${STUB_BASE_URL}/v1/organizations/my-org/apis?includeRevisions=true&includeMetaData=true`,
      );
      expect(calls[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(calls[0].headers.Accept).toBe('application/json');
      expect(Object.keys(calls[0]).sort()).toEqual([
        'headers',
        'method',
        'signal',
        'url',
      ]);
    });

    it('uses the documented endpoint when no base URL is given, and drops a trailing slash', async () => {
      const first = scripted(json(200, {}));
      await makeHttp(first.transport, {
        baseUrl: 'https://apigee.googleapis.com',
      }).http.getJson(apis);
      expect(first.calls[0].url).toMatch(
        /^https:\/\/apigee\.googleapis\.com\/v1\/organizations\/my-org\/apis\?/,
      );
      const second = scripted(json(200, {}));
      await makeHttp(second.transport, {
        baseUrl: `${STUB_BASE_URL}/`,
      }).http.getJson(apis);
      expect(second.calls[0].url.startsWith(`${STUB_BASE_URL}/v1/`)).toBe(true);
    });

    it('asks for a fresh token on every attempt, and sends the one it reads after the slot', async () => {
      // Two reads per attempt: before the slot (credentials), then the one that is sent.
      const tokens = ['t1', 't2', 't3', 't4', 't5', 't6'];
      const { transport, calls } = scripted(
        json(503, {}),
        json(503, {}),
        json(200, {}),
      );
      const { http } = makeHttp(transport, {
        tokenProvider: async () => tokens.shift() as string,
      });
      await http.getJson(apis);
      expect(calls.map(c => c.headers.Authorization)).toEqual([
        'Bearer t2',
        'Bearer t4',
        'Bearer t6',
      ]);
    });

    it('is refused when it is not an allow-listed read, before anything is sent', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const { http } = makeHttp(transport);
      await expect(
        http.getJson({
          ...apis,
          path: '/v1/organizations/my-org/keyvaluemaps/m/entries',
        }),
      ).rejects.toThrow(/entries|allow/);
      expect(calls).toHaveLength(0);
    });
  });

  describe('retries', () => {
    it('succeeds after two 429 answers: three requests, two waits (429, 429, 200)', async () => {
      const { transport, calls } = scripted(
        json(429, {}),
        json(429, {}),
        json(200, { proxies: [] }),
      );
      const { http, clock } = makeHttp(transport);
      await expect(http.getJson(apis)).resolves.toEqual({ proxies: [] });
      expect(calls).toHaveLength(3);
      expect(clock.sleeps).toHaveLength(2);
    });

    it('fails with the typed error after three 429 answers, and says how many attempts it made', async () => {
      const { transport, calls } = scripted(
        json(429, { error: { status: 'RESOURCE_EXHAUSTED' } }),
      );
      const { http } = makeHttp(transport);
      const error: any = await http.getJson(apis).catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeRequestError);
      expect(error).toMatchObject({
        method: 'organizations.apis.list',
        status: 429,
        attempts: 3,
        apiStatus: 'RESOURCE_EXHAUSTED',
      });
      expect(calls).toHaveLength(3);
    });

    it.each([500, 502, 503, 504])('retries an HTTP %i answer', async status => {
      const { transport, calls } = scripted(json(status, {}), json(200, {}));
      await makeHttp(transport).http.getJson(apis);
      expect(calls).toHaveLength(2);
    });

    it('retries a network error, then fails with a typed error that holds no credential', async () => {
      const { transport, calls } = scripted(
        new Error(`connect ECONNREFUSED while sending Bearer ${TOKEN}`),
      );
      const error: any = await makeHttp(transport)
        .http.getJson(apis)
        .catch((e): any => e);
      expect(calls).toHaveLength(3);
      expect(error).toBeInstanceOf(ApigeeRequestError);
      expect(error.status).toBeUndefined();
      expect(error.attempts).toBe(3);
      expect(JSON.stringify(error) + error.message + error.stack).not.toContain(
        TOKEN,
      );
    });

    it('removes a bare token (no Bearer prefix) from a network error and from the logs', async () => {
      const { transport } = scripted(
        new Error(`socket closed, request echoed ${TOKEN} back`),
      );
      const { http, logs } = makeHttp(transport);
      const error: any = await http.getJson(apis).catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeRequestError);
      expect(error.networkMessage).toContain('[redacted]');
      const everything = [
        error.message,
        error.stack,
        JSON.stringify(error),
        ...logs,
      ].join('\n');
      expect(everything).not.toContain(TOKEN);
    });

    it.each([400, 409, 412])(
      'does not retry an HTTP %i answer',
      async status => {
        const { transport, calls } = scripted(json(status, {}));
        const error: any = await makeHttp(transport)
          .http.getJson(apis)
          .catch((e): any => e);
        expect(calls).toHaveLength(1);
        expect(error).toBeInstanceOf(ApigeeRequestError);
        expect(error).toMatchObject({ status, attempts: 1 });
      },
    );

    it('does not follow or retry a redirect', async () => {
      const { transport, calls } = scripted({ status: 302, body: '' });
      const error: any = await makeHttp(transport)
        .http.getJson(apis)
        .catch((e): any => e);
      expect(calls).toHaveLength(1);
      expect(error).toMatchObject({ status: 302, attempts: 1 });
    });

    it('waits an exponential, jittered delay: random times min(cap, base times 2^(attempt-1))', async () => {
      const { transport } = scripted(
        json(503, {}),
        json(503, {}),
        json(503, {}),
      );
      const { http, clock } = makeHttp(transport, { random: () => 0.5 });
      await http.getJson(apis).catch(() => undefined);
      // after attempt 1 and 2 only: nothing is waited after the last attempt
      expect(clock.sleeps).toEqual([250, 500]);

      const capped = makeHttp(scripted(json(503, {})).transport, {
        random: () => 0.999,
        backoffBaseMs: 10_000,
        backoffMaxMs: 8_000,
        maxAttempts: 3,
      });
      await capped.http.getJson(apis).catch(() => undefined);
      expect(Math.max(...capped.clock.sleeps)).toBeLessThanOrEqual(8_000);
      expect(Math.min(...capped.clock.sleeps)).toBeGreaterThan(0);
    });

    it('draws a different delay for a different random value (it is jitter, not a fixed schedule)', async () => {
      const low = makeHttp(scripted(json(503, {})).transport, {
        random: () => 0,
      });
      await low.http.getJson(apis).catch(() => undefined);
      const high = makeHttp(scripted(json(503, {})).transport, {
        random: () => 0.99,
      });
      await high.http.getJson(apis).catch(() => undefined);
      expect(low.clock.sleeps).toEqual([0, 0]);
      expect(high.clock.sleeps[0]).toBeGreaterThan(400);
    });

    it('counts each attempt through the context, retries included', async () => {
      const { transport } = scripted(json(503, {}), json(200, {}));
      const { http } = makeHttp(transport);
      let attempts = 0;
      await http.getJson(apis, { onAttempt: () => attempts++ });
      expect(attempts).toBe(2);
    });
  });

  describe('authorisation failures', () => {
    it.each([401, 403])(
      'HTTP %i raises ApigeeAuthError with the method and the permission, and is not retried',
      async status => {
        const { transport, calls } = scripted(
          json(status, { error: { status: 'PERMISSION_DENIED' } }),
        );
        const error: any = await makeHttp(transport)
          .http.getJson(apis)
          .catch((e): any => e);
        expect(error).toBeInstanceOf(ApigeeAuthError);
        expect(error).toMatchObject({
          method: 'organizations.apis.list',
          status,
          permission: 'apigee.proxies.list',
        });
        expect(error.message).toContain('apigee.proxies.list');
        expect(calls).toHaveLength(1);
      },
    );

    it('leaves no header or token value in the error, its serialisation, its stack or any log line', async () => {
      const { transport } = scripted(json(403, { echo: TOKEN }));
      const { http, logs } = makeHttp(transport);
      const error: any = await http.getJson(apis).catch((e): any => e);
      const everything = [
        error.message,
        error.stack,
        JSON.stringify(error),
        JSON.stringify(
          Object.getOwnPropertyNames(error).map(k => (error as any)[k]),
        ),
        ...logs,
      ].join('\n');
      expect(everything).not.toContain(TOKEN);
      expect(everything.toLowerCase()).not.toContain('bearer');
      expect(everything.toLowerCase()).not.toContain('authorization');
    });

    it('leaves nothing sensitive in the logs of a retried request either', async () => {
      const { transport } = scripted(json(429, {}), json(200, {}));
      const { http, logs } = makeHttp(transport);
      await http.getJson(apis);
      const text = logs.join('\n').toLowerCase();
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('bearer');
      expect(logs.length).toBeGreaterThan(0);
    });

    it('lets a credentials error through untouched and does not retry or send anything', async () => {
      const { transport, calls } = scripted(json(200, {}));
      let asked = 0;
      const { http } = makeHttp(transport, {
        tokenProvider: async () => {
          asked++;
          throw new ApigeeCredentialsError();
        },
      });
      await expect(http.getJson(apis)).rejects.toBeInstanceOf(
        ApigeeCredentialsError,
      );
      expect(asked).toBe(1);
      expect(calls).toHaveLength(0);
    });
  });

  describe('credentials', () => {
    it('asks for the token before it takes a slot of the limiter (a slot reserved during a slow lookup would not cover the send), and again after it (#92)', async () => {
      const events: string[] = [];
      const { transport } = scripted(json(200, {}));
      const { http } = makeHttp(transport, {
        tokenProvider: async () => {
          events.push('token');
          return TOKEN;
        },
        limiter: {
          acquire: async () => {
            events.push('slot');
            return 0;
          },
          release: () => undefined,
        } as unknown as RateLimiter,
      });
      await http.getJson(apis);
      expect(events).toEqual(['token', 'slot', 'token']);
    });

    it('sends the token read after the slot was granted: a token that expires during the limiter wait is not sent (#92)', async () => {
      let current = 'expiring-token';
      const calls: ApigeeTransportRequest[] = [];
      const transport: ApigeeTransport = async request => {
        calls.push(request);
        return request.headers.Authorization === 'Bearer fresh-token'
          ? json(200, { apis: [] })
          : json(401, {});
      };
      const { http } = makeHttp(transport, {
        tokenProvider: async () => current,
        limiter: {
          // The wait for the slot outlives the first token: the identity now gives another one.
          acquire: async () => {
            current = 'fresh-token';
          },
          release: () => undefined,
        } as unknown as RateLimiter,
      });
      await expect(http.getJson(apis)).resolves.toEqual({ apis: [] });
      expect(calls).toHaveLength(1);
      expect(calls[0].headers.Authorization).toBe('Bearer fresh-token');
    });

    it('stops with the reason of its signal when it aborts while the token is read again after the slot (#92)', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const controller = new AbortController();
      const attempts = jest.fn();
      let reads = 0;
      const { http } = makeHttp(transport, {
        tokenProvider: async () => {
          if (++reads === 2) controller.abort(new Error('caller left'));
          return TOKEN;
        },
      });
      const error: any = await http
        .getJson(apis, { signal: controller.signal, onAttempt: attempts })
        .catch((e): any => e);
      expect(error.message).toBe('caller left');
      expect(calls).toHaveLength(0);
      expect(attempts).not.toHaveBeenCalled();
    });

    it('hands the slot back when the credentials fail on the read after it: nothing was sent, no quota is spent (#106)', async () => {
      const clock = instantClock();
      const { transport, calls } = scripted(json(200, { apis: [] }));
      let reads = 0;
      const { http } = makeHttp(transport, {
        clock,
        // one request a minute: a slot kept would make the next call wait
        limiter: new RateLimiter(1, clock),
        tokenProvider: async () => {
          if (++reads === 2) throw new ApigeeCredentialsError();
          return TOKEN;
        },
      });
      await expect(http.getJson(apis)).rejects.toBeInstanceOf(
        ApigeeCredentialsError,
      );
      expect(calls).toHaveLength(0);
      await expect(http.getJson(apis)).resolves.toEqual({ apis: [] });
      expect(clock.sleeps).toEqual([]);
      expect(calls).toHaveLength(1);
    });

    it('hands the slot back when the signal aborts after the slot was granted: nothing was sent (#106)', async () => {
      const clock = instantClock();
      const controller = new AbortController();
      const { transport, calls } = scripted(json(200, { apis: [] }));
      let reads = 0;
      const { http } = makeHttp(transport, {
        clock,
        limiter: new RateLimiter(1, clock),
        tokenProvider: async () => {
          if (++reads === 2) controller.abort(new Error('caller left'));
          return TOKEN;
        },
      });
      await expect(
        http.getJson(apis, { signal: controller.signal }),
      ).rejects.toThrow('caller left');
      await expect(http.getJson(apis)).resolves.toEqual({ apis: [] });
      expect(clock.sleeps).toEqual([]);
      expect(calls).toHaveLength(1);
    });

    it('does not send when the signal aborts between the end of the second token read and the send (#106)', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const controller = new AbortController();
      const attempts = jest.fn();
      let reads = 0;
      const { http } = makeHttp(transport, {
        tokenProvider: () => {
          if (++reads !== 2) return Promise.resolve(TOKEN);
          // The abort is queued right behind the answer to the race of the second read: the race has then settled,
          // and nothing but the check after it can see the abort.
          const late = {
            then: (
              resolve: (t: string) => void,
              reject: (e: unknown) => void,
            ) => {
              Promise.resolve(TOKEN).then(resolve, reject);
              Promise.resolve().then(() =>
                controller.abort(new Error('caller left')),
              );
            },
          };
          return late as unknown as Promise<string>;
        },
      });
      const error: any = await http
        .getJson(apis, { signal: controller.signal, onAttempt: attempts })
        .catch((e): any => e);
      expect(error.message).toBe('caller left');
      expect(calls).toHaveLength(0);
      expect(attempts).not.toHaveBeenCalled();
    });

    it('takes no slot when the credentials fail', async () => {
      const acquire = jest.fn(async () => undefined);
      const { http } = makeHttp(scripted(json(200, {})).transport, {
        tokenProvider: async () => {
          throw new ApigeeCredentialsError();
        },
        limiter: { acquire } as unknown as RateLimiter,
      });
      await expect(http.getJson(apis)).rejects.toBeInstanceOf(
        ApigeeCredentialsError,
      );
      expect(acquire).not.toHaveBeenCalled();
    });

    it('stops waiting for a slow token lookup when its own signal aborts, with the reason', async () => {
      const { transport, calls } = scripted(json(200, {}));
      let release!: (token: string) => void;
      const lookup = new Promise<string>(resolve => (release = resolve));
      const attempts = jest.fn();
      const { http } = makeHttp(transport, { tokenProvider: () => lookup });
      const controller = new AbortController();
      const result = http
        .getJson(apis, { signal: controller.signal, onAttempt: attempts })
        .catch((e): any => e);
      await new Promise(resolve => setImmediate(resolve));
      controller.abort(new Error('caller left'));
      // the lookup is still pending: the read has already ended
      await expect(result).resolves.toEqual(new Error('caller left'));
      // a lookup that ends later sends nothing and counts nothing
      release(TOKEN);
      await new Promise(resolve => setImmediate(resolve));
      expect(calls).toHaveLength(0);
      expect(attempts).not.toHaveBeenCalled();
    });

    it('does not send a request whose signal aborted while the slot was being taken, even if the slot was granted', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const controller = new AbortController();
      const attempts = jest.fn();
      const { http } = makeHttp(transport, {
        limiter: {
          acquire: async () => {
            controller.abort(new Error('aborted during the wait'));
          },
          release: () => undefined,
        } as unknown as RateLimiter,
      });
      const error: any = await http
        .getJson(apis, { signal: controller.signal, onAttempt: attempts })
        .catch((e): any => e);
      expect(error.message).toBe('aborted during the wait');
      expect(calls).toHaveLength(0);
      expect(attempts).not.toHaveBeenCalled();
    });

    it('does not send a request whose signal aborted while the token was being found', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const controller = new AbortController();
      const attempts = jest.fn();
      const { http } = makeHttp(transport, {
        tokenProvider: async () => {
          controller.abort(new Error('aborted during the lookup'));
          return TOKEN;
        },
      });
      const error: any = await http
        .getJson(apis, { signal: controller.signal, onAttempt: attempts })
        .catch((e): any => e);
      expect(error.message).toBe('aborted during the lookup');
      expect(calls).toHaveLength(0);
      expect(attempts).not.toHaveBeenCalled();
    });
  });

  describe('the base URL', () => {
    it.each([
      'http://apigee.example.com',
      'http://apigee.stub.example:8080',
      'http://localhost.example.com',
      'http://127.0.0.1.example.com',
      'ftp://apigee.example.com',
      'https://apigee.example.com?x=1',
      'https://apigee.example.com/keyvaluemaps/m/entries?x=',
      'https://apigee.example.com/keyvaluemaps/m/entries#',
      'https://apigee.example.com#fragment',
      'https://user:secret@apigee.example.com',
      'https://user@apigee.example.com',
      'https://:secret@apigee.example.com',
      'https://apigee.example.com/organizations/x/keyvaluemaps/m/%65ntries',
      'https://apigee.example.com/organizations/x/keyvaluemaps/m%2Fentries',
      'https://apigee.example.com/organizations/x/keyvaluemaps/m/entries%3F',
      'not a url',
    ])('is refused: %s', baseUrl => {
      expect(() =>
        makeHttp(scripted(json(200, {})).transport, { baseUrl }),
      ).toThrow(/base URL/);
    });

    it.each([
      'https://apigee.example.com',
      'https://apigee.example.com/',
      'https://gateway.example.com/a/b',
      'https://gateway.example.com/a/b/',
      'https://GATEWAY.example.com:8443/apigee/v2',
      'http://127.0.0.1:8123',
      'http://localhost:9999',
      'http://[::1]:9999',
    ])('is accepted: %s', baseUrl => {
      expect(() =>
        makeHttp(scripted(json(200, {})).transport, { baseUrl }),
      ).not.toThrow();
    });

    // BREAKING CHANGE (operator decision `base-url.plain-path`, 2026-12-17): only plain segments, so every server
    // reads the prefix the same way. A base URL master accepted with one of these forms is refused when the client is
    // created, with nothing sent.
    it.each([
      'https://apigee.example.com//v1',
      'https://apigee.example.com//',
      'https://gateway.example.com/a//b',
      'https://gateway.example.com/a;x/b',
      'https://gateway.example.com/a/b;',
      'https://gateway.example.com/a/b/ ',
      'https://gateway.example.com/a/./b',
      'https://gateway.example.com/a/../b',
      'https://gateway.example.com/a\\b',
    ])('master accepted it, a plain path is now required: %j', baseUrl => {
      const { transport, calls } = scripted(json(200, {}));
      expect(() => makeHttp(transport, { baseUrl })).toThrow(/base URL/);
      expect(calls).toHaveLength(0);
    });

    it('is refused when its path leads to the entries of a key value map: the guard looks at the URL that is sent', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const { http } = makeHttp(transport, {
        baseUrl:
          'https://apigee.example.com/organizations/x/keyvaluemaps/m/entries',
      });
      const error: any = await http.getJson(apis).catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeReadOnlyViolation);
      expect(calls).toHaveLength(0);
    });

    // Every probe of the review rounds 1 to 4 (details stay in the review files): refused when the client is created.
    it.each([
      '/organizations/x/keyvaluemaps/m//entries',
      '/organizations/x//keyvaluemaps/m/entries',
      '/organizations/x/keyvaluemaps/m/entries;x',
      '/organizations/x/keyvaluemaps;a=b/m/entries',
      '/organizations/x/keyvaluemaps/m/entries//',
      '/organizations/x/keyvaluemaps/m/entries/;',
      '/organizations/x/keyvaluemaps/m/y/..;/entries',
      '/organizations/x/keyvaluemaps/m/y/../entries',
      '/organizations/x/keyvaluemaps/m/entries\u0000',
      '/organizations/x/keyvaluemaps/m/entries ',
      '/organizations/x/keyvaluemaps/m/junk//..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/j//..;/..;/ENTRIES/k',
      '/organizations/x/environments/e/keyvaluemaps/m/j//..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/a/b///..;/..;/..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/junk//;/..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/junk//;a/..;/..;/entries',
      '/organizations/x/environments/e/keyvaluemaps/m/junk//;/..;/..;/entries',
      '/organizations/x/.;x/..;/keyvaluemaps/m/entries',
      '/organizations/x/keyvaluemaps/m/junk/.;/..;/..;/entries',
      '/organizations/;x/keyvaluemaps/m/entries',
    ])(
      'refuses the probe %j when the client is created: nothing is asked of the token provider, nothing is sent',
      baseUrl => {
        const { transport, calls } = scripted(json(200, {}));
        const tokenProvider = jest.fn(async () => TOKEN);
        expect(() =>
          makeHttp(transport, {
            baseUrl: `${'https://apigee.example.com'}${baseUrl}`,
            tokenProvider,
          }),
        ).toThrow(/base URL/);
        expect(calls).toHaveLength(0);
        expect(tokenProvider).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['https://gateway.example.com/a/b', '/a/b'],
      ['https://gateway.example.com/a/b/', '/a/b'],
      ['https://GATEWAY.example.com:443/apigee/v2/', '/apigee/v2'],
    ])(
      'sends %s as written, and the URL it sends is the one it checked',
      async (baseUrl, sentPrefix) => {
        const { transport, calls } = scripted(json(200, {}));
        const { http } = makeHttp(transport, { baseUrl });
        await http.getJson(apis);
        expect(new URL(calls[0].url).pathname).toBe(
          `${sentPrefix}/v1/organizations/my-org/apis`,
        );
        expect(calls[0].url).not.toMatch(/%/);
      },
    );

    it('is refused when its path leads to the entries of a key value map, whatever the case (#93)', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const { http } = makeHttp(transport, {
        baseUrl:
          'https://apigee.example.com/organizations/x/keyvaluemaps/m/ENTRIES',
      });
      const error: any = await http.getJson(apis).catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeReadOnlyViolation);
      expect(calls).toHaveLength(0);
    });

    it('sends a read of an organization named "organizations", an environment named "keyvaluemaps" and a target server named "entries" (#93)', async () => {
      const { transport, calls } = scripted(json(200, { name: 'entries' }));
      const { http } = makeHttp(transport);
      await http.getJson(
        apigeeRequest.targetServerGet(
          'organizations',
          'keyvaluemaps',
          'entries',
        ),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(
        `${STUB_BASE_URL}/v1/organizations/${SCOPE_WORD}/environments/keyvaluemaps/targetservers/entries`,
      );
    });

    it('accepts a path prefix that is not a key value map entries path', async () => {
      const { transport, calls } = scripted(json(200, {}));
      const { http } = makeHttp(transport, {
        baseUrl: 'https://gateway.example.com/apigee/',
      });
      await http.getJson(apis);
      expect(
        calls[0].url.startsWith(
          'https://gateway.example.com/apigee/v1/organizations/my-org/apis?',
        ),
      ).toBe(true);
    });

    it('is refused without a token having been asked for', () => {
      const tokenProvider = jest.fn(async () => TOKEN);
      expect(() =>
        makeHttp(scripted(json(200, {})).transport, {
          baseUrl: 'http://apigee.example.com',
          tokenProvider,
        }),
      ).toThrow();
      expect(tokenProvider).not.toHaveBeenCalled();
    });
  });

  describe('a refusal of the transport', () => {
    it('is not retried and leaves no credential in the error, even when the injected transport put one in its message', async () => {
      const { transport, calls } = scripted(
        new TransportRefusedError(
          `refused with Authorization: Bearer ${TOKEN} and ${TOKEN}`,
        ),
      );
      const error: any = await makeHttp(transport)
        .http.getJson(apis)
        .catch((e): any => e);
      expect(calls).toHaveLength(1);
      expect(error).toBeInstanceOf(ApigeeRequestError);
      expect(
        `${error.message}${error.stack}${JSON.stringify(error)}`,
      ).not.toContain(TOKEN);
    });
  });

  describe('not found', () => {
    it('names the organisation for an organisation-level request', async () => {
      const { transport } = scripted(json(404, {}));
      const error: any = await makeHttp(transport)
        .http.getJson(apis)
        .catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeNotFoundError);
      expect(error).toMatchObject({
        organization: 'my-org',
        environment: undefined,
      });
      expect(error.message).toContain('organization "my-org"');
    });

    it('names the environment for an environment-level request, and the proxy for a proxy-level one', async () => {
      const { transport, calls } = scripted(json(404, {}));
      const { http } = makeHttp(transport);
      const env: any = await http
        .getJson(apigeeRequest.targetServersList('my-org', 'env-x'))
        .catch((e): any => e);
      expect(env).toMatchObject({
        organization: 'my-org',
        environment: 'env-x',
      });
      expect(env.message).toContain('environment "env-x"');
      const proxy: any = await http
        .getJson(apigeeRequest.proxyKeyValueMapsList('my-org', 'gone-api'))
        .catch((e): any => e);
      expect(proxy).toMatchObject({ proxy: 'gone-api' });
      expect(proxy.message).toContain('API proxy "gone-api"');
      expect(calls).toHaveLength(2);
    });
  });

  describe('the answer', () => {
    it('is parsed JSON', async () => {
      const { transport } = scripted(json(200, '["a","b"]'));
      await expect(
        makeHttp(transport).http.getJson(apigeeRequest.environmentsList('o')),
      ).resolves.toEqual(['a', 'b']);
    });

    it('that is not JSON raises ApigeeResponseError at the root, with no retry and no body in the message', async () => {
      const { transport, calls } = scripted(
        json(200, `<html>secret-looking ${TOKEN}</html>`),
      );
      const error: any = await makeHttp(transport)
        .http.getJson(apis)
        .catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeResponseError);
      expect(error.issues[0]).toMatch(/^\$:/);
      expect(error.message).not.toContain('secret-looking');
      expect(calls).toHaveLength(1);
    });
  });

  describe('time limits', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    /** A transport that never answers and notes when it is aborted. */
    function hanging() {
      const aborted: number[] = [];
      const transport: ApigeeTransport = request =>
        new Promise((_, reject) => {
          request.signal.addEventListener('abort', () => {
            aborted.push(Date.now());
            reject(new Error('aborted'));
          });
        });
      return { transport, aborted };
    }

    it('aborts a request that exceeds the per-request timeout, retries, then raises ApigeeTimeoutError', async () => {
      const { transport, aborted } = hanging();
      const { http } = makeHttp(transport, { requestTimeoutMs: 1_000 });
      const result = http.getJson(apis).catch((e): any => e);
      await jest.advanceTimersByTimeAsync(10_000);
      const error: any = await result;
      expect(error).toBeInstanceOf(ApigeeTimeoutError);
      expect(error).toMatchObject({
        scope: 'request',
        timeoutMs: 1_000,
        method: 'organizations.apis.list',
      });
      expect(aborted).toHaveLength(3);
    });

    it('aborts the request in flight when the run signal fires, with the reason, and does not retry', async () => {
      const { transport, aborted } = hanging();
      const { http } = makeHttp(transport);
      const run = new AbortController();
      const result = http
        .getJson(apis, { signal: run.signal })
        .catch((e): any => e);
      await jest.advanceTimersByTimeAsync(100);
      run.abort(new ApigeeTimeoutError('run', 5_000));
      const error: any = await result;
      expect(error).toBeInstanceOf(ApigeeTimeoutError);
      expect(error.scope).toBe('run');
      expect(aborted).toHaveLength(1);
    });

    it('raises the reason, not a network error, when the run signal fires during the last attempt', async () => {
      const { transport } = hanging();
      const { http } = makeHttp(transport, { maxAttempts: 1 });
      const run = new AbortController();
      const result = http
        .getJson(apis, { signal: run.signal })
        .catch((e): any => e);
      await jest.advanceTimersByTimeAsync(100);
      run.abort(new ApigeeTimeoutError('run', 5_000));
      const error: any = await result;
      expect(error).toBeInstanceOf(ApigeeTimeoutError);
      expect(error.scope).toBe('run');
    });

    it('does not start a request when the run signal is already aborted', async () => {
      const { transport, aborted } = hanging();
      const run = new AbortController();
      run.abort(new ApigeeTimeoutError('run', 5_000));
      const error: any = await makeHttp(transport)
        .http.getJson(apis, { signal: run.signal })
        .catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeTimeoutError);
      expect(aborted).toHaveLength(0);
    });
  });
});
