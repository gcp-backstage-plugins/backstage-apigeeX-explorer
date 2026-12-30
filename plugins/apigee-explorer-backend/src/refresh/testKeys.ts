/** Test support: the signing side of a CI platform, with its discovery and key set served from memory. */
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

export async function platform(issuer: string) {
  const keys: JWK[] = [];
  let current: { kid: string; privateKey: CryptoKey };
  const rotate = async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    const kid = `key-${keys.length + 1}`;
    keys.push({
      ...(await exportJWK(pair.publicKey)),
      kid,
      alg: 'RS256',
      use: 'sig',
    });
    current = { kid, privateKey: pair.privateKey };
  };
  await rotate();
  let count = 0;
  const sign = (
    claims: Record<string, unknown>,
    options: {
      at?: number;
      lifetime?: number;
      key?: CryptoKey;
      kid?: string;
    } = {},
  ) => {
    const at = options.at ?? Math.floor(Date.now() / 1000);
    count++;
    const body: Record<string, unknown> = {
      iss: issuer,
      iat: at,
      nbf: at,
      exp: at + (options.lifetime ?? 300),
      jti: `token-${count}`,
      ...claims,
    };
    for (const [name, value] of Object.entries(body)) {
      if (value === undefined) delete body[name];
    }
    return new SignJWT(body)
      .setProtectedHeader({ alg: 'RS256', kid: options.kid ?? current.kid })
      .sign(options.key ?? current.privateKey);
  };
  return {
    issuer,
    keys,
    rotate,
    sign,
    publicKey: () => keys[keys.length - 1],
    /** The documents the platform publishes, by address. */
    documents: (): Record<string, unknown> => ({
      [`${issuer}/.well-known/openid-configuration`]: {
        issuer,
        jwks_uri: `${issuer}/keys`,
      },
      [`${issuer}/keys`]: { keys },
    }),
  };
}

export function served(
  ...platforms: Array<{ documents(): Record<string, unknown> }>
): jest.Mock {
  return jest.fn(async (input: unknown) => {
    const url = String(input instanceof URL ? input.href : input);
    for (const p of platforms) {
      const body = p.documents()[url];
      if (body) return new Response(JSON.stringify(body), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}
