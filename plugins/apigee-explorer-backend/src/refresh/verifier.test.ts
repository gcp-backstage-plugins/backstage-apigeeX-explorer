/** The door of the CI (#30): each way a token can be wrong is refused, for its reason. */
import type { RefreshCaller } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createHmac, createPublicKey } from 'crypto';
import { platform, served } from './testKeys';
import { createCiVerifier, namesAKeyTwice, type Refusal } from './verifier';

const AUDIENCE = 'https://backstage.example.com';
const WORKFLOW = 'o/r/.github/workflows/w.yml@refs/heads/main';
const NOW = Math.floor(Date.now() / 1000);

let gitlab: Awaited<ReturnType<typeof platform>>;
let github: Awaited<ReturnType<typeof platform>>;
let stranger: Awaited<ReturnType<typeof platform>>;

beforeAll(async () => {
  gitlab = await platform('https://scm.example.com');
  github = await platform('https://tokens.example.com');
  stranger = await platform('https://scm.example.com');
});

const callers = (): RefreshCaller[] => [
  {
    provider: 'gitlab',
    issuer: gitlab.issuer,
    audience: AUDIENCE,
    projectId: '42',
    branch: 'main',
    workflows: [],
    events: ['push', 'schedule', 'web'],
  },
  {
    provider: 'github',
    issuer: github.issuer,
    audience: AUDIENCE,
    repositoryId: '7',
    branch: 'main',
    workflows: [WORKFLOW],
    events: ['push', 'schedule', 'workflow_dispatch'],
  },
];

const job = (change: Record<string, unknown> = {}) => ({
  aud: AUDIENCE,
  sub: 'project_path:group/project:ref_type:branch:ref:main',
  project_id: '42',
  ref: 'main',
  ref_type: 'branch',
  ref_protected: 'true',
  pipeline_source: 'push',
  ...change,
});
const run = (change: Record<string, unknown> = {}) => ({
  aud: AUDIENCE,
  repository_id: '7',
  ref: 'refs/heads/main',
  ref_type: 'branch',
  workflow_ref: WORKFLOW,
  event_name: 'push',
  ...change,
});

const verifier = () =>
  createCiVerifier({
    callers: callers(),
    fetch: served(gitlab, github) as unknown as typeof fetch,
  });

const b64 = (value: unknown) =>
  Buffer.from(
    typeof value === 'string' ? value : JSON.stringify(value),
  ).toString('base64url');
const payload = () => ({
  iss: gitlab.issuer,
  iat: NOW,
  exp: NOW + 300,
  jti: 'forged',
  ...job(),
});

describe('a token that is let in', () => {
  it('from GitLab, with an identity of its own', async () => {
    const verify = verifier();
    const first = await verify(await gitlab.sign(job()));
    const second = await verify(await gitlab.sign(job()));
    expect(first).toMatchObject({ ok: true, provider: 'gitlab' });
    expect(second).toMatchObject({ ok: true });
    expect((first as any).tokenId).not.toBe((second as any).tokenId);
    expect((first as any).expiresAt.getTime()).toBeGreaterThan(NOW * 1000);
  });

  it('from GitHub', async () => {
    expect(await verifier()(await github.sign(run()))).toMatchObject({
      ok: true,
      provider: 'github',
    });
  });

  it('signed by a key published after the last read of the keys', async () => {
    const other = await platform('https://scm.example.com');
    const fetching = served(other);
    const verify = createCiVerifier({
      callers: callers(),
      fetch: fetching as unknown as typeof fetch,
    });
    expect(await verify(await other.sign(job()))).toMatchObject({ ok: true });
    jest.useFakeTimers({
      now: Date.now() + 60_000,
      doNotFake: ['nextTick', 'setImmediate'],
    });
    await other.rotate();
    expect(await verify(await other.sign(job()))).toMatchObject({ ok: true });
    jest.useRealTimers();
  });

  it('keeps the keys it read', async () => {
    const fetching = served(gitlab);
    const verify = createCiVerifier({
      callers: callers(),
      fetch: fetching as unknown as typeof fetch,
    });
    await verify(await gitlab.sign(job()));
    await verify(await gitlab.sign(job()));
    // The discovery and the key set, once each.
    expect(fetching).toHaveBeenCalledTimes(2);
  });
});

const refused: Array<[string, () => Promise<string | undefined>, Refusal]> = [
  ['no token', async () => undefined, 'no-token'],
  ['a huge one', async () => `${'a'.repeat(9000)}.b.c`, 'too-long'],
  ['not a token', async () => 'hello', 'not-a-token'],
  ['not JSON', async () => `${b64('x')}.${b64('y')}.z`, 'not-a-token'],
  [
    'alg none',
    async () => `${b64({ alg: 'none' })}.${b64(payload())}.`,
    'algorithm',
  ],
  [
    'HS256 with the public key as the secret',
    async () => {
      const pem = createPublicKey({
        key: gitlab.publicKey() as any,
        format: 'jwk',
      })
        .export({ type: 'spki', format: 'pem' })
        .toString();
      const head = `${b64({ alg: 'HS256', kid: 'key-1' })}.${b64(payload())}`;
      return `${head}.${createHmac('sha256', pem)
        .update(head)
        .digest('base64url')}`;
    },
    'algorithm',
  ],
  [
    'another issuer',
    () => gitlab.sign(job({ iss: 'https://other.example.com' })),
    'issuer',
  ],
  ['another key', () => stranger.sign(job()), 'signature'],
  [
    'an unknown key id',
    () => gitlab.sign(job(), { kid: 'nobody' }),
    'signature',
  ],
  ['another audience', () => gitlab.sign(job({ aud: 'else' })), 'audience'],
  [
    'a second audience',
    () => gitlab.sign(job({ aud: [AUDIENCE, 'else'] })),
    'audience',
  ],
  ['expired', () => gitlab.sign(job(), { at: NOW - 1000 }), 'expired'],
  [
    'issued in the future',
    () => gitlab.sign(job(), { at: NOW + 600 }),
    'not-yet-valid',
  ],
  [
    'not valid yet',
    () => gitlab.sign(job({ nbf: NOW + 600 })),
    'not-yet-valid',
  ],
  [
    'issued in the future, though already valid',
    () => gitlab.sign(job({ iat: NOW + 600, nbf: NOW - 10, exp: NOW + 900 })),
    'not-yet-valid',
  ],
  ['no expiry', () => gitlab.sign(job({ exp: undefined })), 'missing-claim'],
  [
    'no issue time',
    () => gitlab.sign(job({ iat: undefined })),
    'missing-claim',
  ],
  ['no token id', () => gitlab.sign(job({ jti: undefined })), 'missing-claim'],
  [
    'a token id that is not text',
    () => gitlab.sign(job({ jti: 7 })),
    'missing-claim',
  ],
  [
    'a project that is not text',
    () => gitlab.sign(job({ project_id: 42 })),
    'missing-claim',
  ],
  [
    'a protection claim that is not text',
    () => gitlab.sign(job({ ref_protected: true })),
    'missing-claim',
  ],
  ['an empty token id', () => gitlab.sign(job({ jti: '' })), 'missing-claim'],
  [
    'no project',
    () => gitlab.sign(job({ project_id: undefined })),
    'missing-claim',
  ],
  [
    'no protection claim',
    () => gitlab.sign(job({ ref_protected: undefined })),
    'missing-claim',
  ],
  ['another project', () => gitlab.sign(job({ project_id: '43' })), 'project'],
  ['another branch', () => gitlab.sign(job({ ref: 'feature' })), 'branch'],
  [
    'a tag of the same name',
    () => gitlab.sign(job({ ref_type: 'tag' })),
    'branch',
  ],
  [
    'an unprotected branch',
    () => gitlab.sign(job({ ref_protected: 'false' })),
    'unprotected',
  ],
  [
    'a merge request pipeline',
    () => gitlab.sign(job({ pipeline_source: 'merge_request_event' })),
    'event',
  ],
  [
    'another repository',
    () => github.sign(run({ repository_id: '8' })),
    'project',
  ],
  [
    'another GitHub branch',
    () => github.sign(run({ ref: 'refs/heads/x' })),
    'branch',
  ],
  [
    'another workflow of the repository',
    () =>
      github.sign(
        run({ workflow_ref: 'o/r/.github/workflows/x.yml@refs/heads/main' }),
      ),
    'workflow',
  ],
  [
    'a pull_request_target run',
    () => github.sign(run({ event_name: 'pull_request_target' })),
    'event',
  ],
  [
    'a claim named twice',
    async () => {
      const text = JSON.stringify(payload()).replace(
        '"project_id":"42"',
        '"project_id":"43","project_id":"42"',
      );
      return `${b64({ alg: 'RS256' })}.${b64(text)}.c2ln`;
    },
    'duplicate-claim',
  ],
];

describe('a token that is refused', () => {
  it.each(refused)('%s', async (_name, token, reason) => {
    expect(await verifier()(await token())).toEqual({ ok: false, reason });
  });

  it('when the job must declare an environment and does not', async () => {
    const verify = createCiVerifier({
      callers: [{ ...callers()[0], environment: 'publish' }],
      fetch: served(gitlab) as unknown as typeof fetch,
    });
    expect(await verify(await gitlab.sign(job()))).toEqual({
      ok: false,
      reason: 'environment',
    });
    expect(
      await verify(await gitlab.sign(job({ environment: 'publish' }))),
    ).toMatchObject({ ok: true });
  });

  it('when the keys cannot be read, and tries again the next time', async () => {
    let up = false;
    let now = Date.now();
    const behind = served(gitlab);
    const verify = createCiVerifier({
      callers: callers(),
      fetch: (async (input: any, init: any) => {
        if (!up) throw new Error('down');
        return behind(input, init);
      }) as typeof fetch,
      now: () => new Date(now),
    });
    expect(await verify(await gitlab.sign(job()))).toEqual({
      ok: false,
      reason: 'keys-unavailable',
    });
    up = true;
    now += 31_000;
    expect(await verify(await gitlab.sign(job()))).toMatchObject({ ok: true });
  });

  it('when discovery points to keys that are not https', async () => {
    // The keys are there, over http: they are not read.
    const documents = gitlab.documents();
    documents[`${gitlab.issuer}/.well-known/openid-configuration`] = {
      issuer: gitlab.issuer,
      jwks_uri: 'http://x.example.com/keys',
    };
    documents['http://x.example.com/keys'] = { keys: gitlab.keys };
    const verify = createCiVerifier({
      callers: callers(),
      fetch: served({ documents: () => documents }) as unknown as typeof fetch,
    });
    expect(await verify(await gitlab.sign(job()))).toEqual({
      ok: false,
      reason: 'keys-unavailable',
    });
  });
});

describe('the identity of a token, and the reads of the keys', () => {
  it('gives the issuer and the id, kept until it cannot be used', async () => {
    const exp = NOW + 300;
    const a = await verifier()(await gitlab.sign(job({ jti: 'same' })));
    const b = await verifier()(await github.sign(run({ jti: 'same' })));
    expect((a as any).tokenId).not.toBe((b as any).tokenId);
    const c = await verifier()(await gitlab.sign(job({ exp })));
    expect((c as any).expiresAt.getTime()).toBe((exp + 60) * 1000);
  });

  it('follows no redirection to discover the keys', async () => {
    const fetching = served(gitlab);
    const verify = createCiVerifier({
      callers: callers(),
      fetch: fetching as unknown as typeof fetch,
    });
    await verify(await gitlab.sign(job()));
    expect((fetching.mock.calls[0] as any[])[1].redirect).toBe('error');
  });

  it('refuses a discovery document of another issuer', async () => {
    const documents = gitlab.documents();
    documents[`${gitlab.issuer}/.well-known/openid-configuration`] = {
      issuer: 'https://other.example.com',
      jwks_uri: `${gitlab.issuer}/keys`,
    };
    const verify = createCiVerifier({
      callers: callers(),
      fetch: served({ documents: () => documents }) as unknown as typeof fetch,
    });
    expect(await verify(await gitlab.sign(job()))).toEqual({
      ok: false,
      reason: 'keys-unavailable',
    });
  });

  it('waits 30 seconds after a failed read before another', async () => {
    let now = Date.now();
    const down = jest.fn(async () => {
      throw new Error('down');
    });
    const verify = createCiVerifier({
      callers: callers(),
      fetch: down as unknown as typeof fetch,
      now: () => new Date(now),
    });
    const token = await gitlab.sign(job());
    for (let i = 0; i < 20; i++) await verify(token);
    expect(down).toHaveBeenCalledTimes(1);
    now += 31_000;
    await verify(token);
    expect(down).toHaveBeenCalledTimes(2);
  });
});

describe('namesAKeyTwice', () => {
  it.each([
    ['{"a":1,"a":2}', true],
    ['{"a":1,"\\u0061":2}', true],
    ['{"a":{"b":1,"b":2}}', true],
    ['{"a":{"b":1},"c":{"b":2}}', false],
    ['{"a":"\\"a\\":1","b":["a","a"]}', false],
    ['[{"a":1},{"a":1}]', false],
  ])('%s: %s', (json, twice) => {
    expect(namesAKeyTwice(json)).toBe(twice);
  });
});
