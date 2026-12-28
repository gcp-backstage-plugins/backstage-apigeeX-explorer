/**
 * Who a CI job is, from the ID token it presents (#30, ADR 0003 §11). One verifier for GitLab and GitHub: the token is
 * signed by the platform's keys, meant for this backend, and comes from the one project, branch and (GitHub) workflow
 * the adopter named. A refusal is a reason for the log of the backend only; nothing of the token is ever written.
 *
 * Claims: GitLab, https://docs.gitlab.com/ci/secrets/id_token_authentication/ ; GitHub,
 * https://docs.github.com/en/actions/reference/security/oidc . Both sign with RS256 and publish their keys through
 * OpenID discovery (`jwks_uri` of `<issuer>/.well-known/openid-configuration`).
 */
import type { RefreshCaller } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createHash } from 'crypto';
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from 'jose';

/** Longer than any ID token of either platform. */
export const MAX_TOKEN_LENGTH = 8192;
const SKEW_SECONDS = 60;
const KEYS = {
  // Rotation: a key id that is not known makes the set read again, at most once per cooldown.
  cacheMaxAge: 10 * 60_000,
  cooldownDuration: 30_000,
  timeoutDuration: 5_000,
};

export type Refusal =
  | 'no-token'
  | 'too-long'
  | 'not-a-token'
  | 'duplicate-claim'
  | 'algorithm'
  | 'issuer'
  | 'keys-unavailable'
  | 'signature'
  | 'audience'
  | 'expired'
  | 'not-yet-valid'
  | 'missing-claim'
  | 'project'
  | 'branch'
  | 'unprotected'
  | 'event'
  | 'workflow'
  | 'environment';

export type Verdict =
  | {
      ok: true;
      provider: RefreshCaller['provider'];
      /** The identity of this token, for it to be accepted once. */
      tokenId: string;
      expiresAt: Date;
    }
  | { ok: false; reason: Refusal };

/** Whether a JSON text, already known to parse, names a key twice in one object: parsers disagree on which counts. */
export function namesAKeyTwice(json: string): boolean {
  const open: Array<Set<string> | undefined> = [];
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '{') open.push(new Set());
    else if (c === '[') open.push(undefined);
    else if (c === '}' || c === ']') open.pop();
    else if (c === '"') {
      let end = i + 1;
      while (end < json.length && json[end] !== '"') {
        end += json[end] === '\\' ? 2 : 1;
      }
      let after = end + 1;
      while (' \t\r\n'.includes(json[after] ?? 'x')) after++;
      const keys = open[open.length - 1];
      if (json[after] === ':' && keys) {
        const key = JSON.parse(json.slice(i, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
      }
      i = end;
    }
  }
  return false;
}

type Claims = Record<string, unknown>;

function part(text: string): Claims | 'duplicate' | undefined {
  try {
    const json = Buffer.from(text, 'base64url').toString('utf8');
    const value = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }
    return namesAKeyTwice(json) ? 'duplicate' : (value as Claims);
  } catch {
    return undefined;
  }
}

/** What the claims say of the job, against what one caller of the configuration names. */
function mismatch(claims: Claims, caller: RefreshCaller): Refusal | undefined {
  const needed =
    caller.provider === 'gitlab'
      ? ['project_id', 'ref', 'ref_type', 'ref_protected', 'pipeline_source']
      : ['repository_id', 'ref', 'ref_type', 'workflow_ref', 'event_name'];
  if (needed.some(name => typeof claims[name] !== 'string')) {
    return 'missing-claim';
  }
  if (claims.ref_type !== 'branch') return 'branch';
  if (caller.environment && claims.environment !== caller.environment) {
    return 'environment';
  }
  if (caller.provider === 'gitlab') {
    if (claims.project_id !== caller.projectId) return 'project';
    if (claims.ref !== caller.branch) return 'branch';
    // A string in GitLab's tokens.
    if (claims.ref_protected !== 'true') return 'unprotected';
    return caller.events.includes(claims.pipeline_source as string)
      ? undefined
      : 'event';
  }
  if (claims.repository_id !== caller.repositoryId) return 'project';
  if (claims.ref !== `refs/heads/${caller.branch}`) return 'branch';
  // A run started by a pull request or a comment can carry the default branch as its ref: the file and the event say
  // which run this is. GitHub documents no claim for a protected branch.
  if (!caller.workflows.includes(claims.workflow_ref as string)) {
    return 'workflow';
  }
  return caller.events.includes(claims.event_name as string)
    ? undefined
    : 'event';
}

function refusalOf(error: unknown): Refusal {
  if (error instanceof errors.JWTExpired) return 'expired';
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.reason === 'missing') return 'missing-claim';
    if (error.claim === 'aud') return 'audience';
    if (error.claim === 'iss') return 'issuer';
    return 'not-yet-valid';
  }
  if (
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JWKSNoMatchingKey ||
    error instanceof errors.JWKSMultipleMatchingKeys
  ) {
    return 'signature';
  }
  if (error instanceof errors.JOSEAlgNotAllowed) return 'algorithm';
  if (
    error instanceof errors.JWSInvalid ||
    error instanceof errors.JWTInvalid
  ) {
    return 'not-a-token';
  }
  return 'keys-unavailable';
}

export function createCiVerifier(options: {
  callers: RefreshCaller[];
  /** Instead of the network: the tests. */
  fetch?: typeof fetch;
  now?: () => Date;
}) {
  const raw = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  // A read that failed is not tried again at once: a caller does not decide how often the issuer is called.
  const failed = new Map<string, number>();
  const failedAt = (url: string) => failed.set(url, now().getTime());
  const paused = (url: string) =>
    now().getTime() - (failed.get(url) ?? -Infinity) < KEYS.cooldownDuration;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (paused(url)) throw new Error('paused');
    try {
      const response = await raw(input, init);
      if (!response.ok) failedAt(url);
      return response;
    } catch (error) {
      failedAt(url);
      throw error;
    }
  };
  const sets = new Map<
    string,
    Promise<ReturnType<typeof createRemoteJWKSet>>
  >();

  async function discover(issuer: string): Promise<string> {
    const base = issuer.endsWith('/') ? issuer.slice(0, -1) : issuer;
    const address = `${base}/.well-known/openid-configuration`;
    const response = await fetcher(address, {
      signal: AbortSignal.timeout(KEYS.timeoutDuration),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('discovery');
    const document = (await response.json()) as {
      issuer?: string;
      jwks_uri?: string;
    };
    const uri = document.jwks_uri;
    if (
      document.issuer !== issuer ||
      !uri ||
      new URL(uri).protocol !== 'https:'
    ) {
      failedAt(address);
      throw new Error('discovery');
    }
    return uri;
  }

  function keysOf(caller: RefreshCaller) {
    const key = `${caller.issuer}\n${caller.jwksUrl ?? ''}`;
    let set = sets.get(key);
    if (!set) {
      set = (async () =>
        createRemoteJWKSet(
          new URL(caller.jwksUrl ?? (await discover(caller.issuer))),
          { ...KEYS, [customFetch]: fetcher },
        ))();
      sets.set(key, set);
      // A discovery that failed is tried again by the next request.
      set.catch(() => sets.delete(key));
    }
    return set;
  }

  return async function verify(token: string | undefined): Promise<Verdict> {
    const no = (reason: Refusal): Verdict => ({ ok: false, reason });
    if (!token) return no('no-token');
    if (token.length > MAX_TOKEN_LENGTH) return no('too-long');
    const parts = token.split('.');
    if (parts.length !== 3) return no('not-a-token');
    const header = part(parts[0]);
    const unverified = part(parts[1]);
    if (header === 'duplicate' || unverified === 'duplicate') {
      return no('duplicate-claim');
    }
    if (!header || !unverified) return no('not-a-token');
    // `none`, and a MAC with the public key as its secret, stop here.
    if (header.alg !== 'RS256') return no('algorithm');
    // Read before the signature only to choose whose keys to check it with.
    const callers = options.callers.filter(c => c.issuer === unverified.iss);
    if (!callers.length) return no('issuer');

    let reason: Refusal = 'audience';
    for (const caller of callers) {
      let claims: Claims;
      try {
        ({ payload: claims } = await jwtVerify(token, await keysOf(caller), {
          algorithms: ['RS256'],
          issuer: caller.issuer,
          audience: caller.audience,
          clockTolerance: SKEW_SECONDS,
          currentDate: now(),
          requiredClaims: ['exp', 'iat', 'jti'],
        }));
      } catch (error) {
        reason = refusalOf(error);
        continue;
      }
      // Meant for this backend and nobody else.
      const audience = ([] as unknown[]).concat(claims.aud);
      if (audience.length !== 1 || audience[0] !== caller.audience) {
        reason = 'audience';
        continue;
      }
      if ((claims.iat as number) > now().getTime() / 1000 + SKEW_SECONDS) {
        reason = 'not-yet-valid';
        continue;
      }
      if (typeof claims.jti !== 'string' || !claims.jti) {
        reason = 'missing-claim';
        continue;
      }
      const wrong = mismatch(claims, caller);
      if (wrong) {
        reason = wrong;
        continue;
      }
      return {
        ok: true,
        provider: caller.provider,
        tokenId: createHash('sha256')
          .update(`${caller.issuer}\n${claims.jti}`)
          .digest('hex'),
        expiresAt: new Date(((claims.exp as number) + SKEW_SECONDS) * 1000),
      };
    }
    return no(reason);
  };
}
