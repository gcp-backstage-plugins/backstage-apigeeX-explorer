import { checkApigeeBaseUrl, isLoopbackHostname } from './baseUrl';

const problemOf = (baseUrl: string) => {
  const r = checkApigeeBaseUrl(baseUrl);
  return r.ok ? undefined : r.problem;
};

describe('checkApigeeBaseUrl', () => {
  it.each([
    'https://apigee.googleapis.com',
    'https://apigee.googleapis.com/',
    'https://gateway.example.com/apigee/',
    'https://gateway.example.com/apigee/v2/',
    'http://localhost:9999',
    'http://127.0.0.1:8123/',
    'http://[::1]:9999',
  ])('accepts %s', baseUrl => {
    expect(checkApigeeBaseUrl(baseUrl).ok).toBe(true);
  });

  it('returns the base URL without its trailing slashes', () => {
    expect(checkApigeeBaseUrl('https://gateway.example.com/apigee/')).toEqual({
      ok: true,
      value: 'https://gateway.example.com/apigee',
    });
    expect(checkApigeeBaseUrl('https://apigee.googleapis.com')).toEqual({
      ok: true,
      value: 'https://apigee.googleapis.com',
    });
  });

  it.each([
    ['not a url', /not a valid URL/],
    ['https://apigee.example.com?x=1', /query, a fragment or credentials/],
    ['https://apigee.example.com?', /query, a fragment or credentials/],
    ['https://apigee.example.com#', /query, a fragment or credentials/],
    ['https://user:secret@apigee.example.com', /credentials/],
    ['https://apigee.example.com/a/%65ntries', /percent-encoded/],
    ['https://apigee.example.com/a%2Fb', /percent-encoded/],
    ['http://apigee.example.com', /https/],
    ['ftp://apigee.example.com', /https/],
  ])('refuses %s', (baseUrl, problem) => {
    expect(problemOf(baseUrl)).toMatch(problem);
  });

  it('never carries the value in its problem', () => {
    expect(
      problemOf('https://user:s3cr3t-token-value@example.com'),
    ).not.toMatch(/s3cr3t/);
  });
});

describe('isLoopbackHostname', () => {
  it('knows the loopback hosts only', () => {
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1.example.com')).toBe(false);
  });
});

describe('checkApigeeBaseUrl: the value returned is the URL that was checked', () => {
  it.each([
    ['https://h/a/b', 'https://h/a/b'],
    ['https://h/a/b/', 'https://h/a/b'],
    ['HTTPS://H:443/a/', 'https://h/a'],
    ['https://H.Example.COM:8443/Apigee', 'https://h.example.com:8443/Apigee'],
    ['http://LOCALHOST:9999/', 'http://localhost:9999'],
  ])('%j gives %s', (input, expected) => {
    const r = checkApigeeBaseUrl(input);
    expect(r.ok && r.value).toBe(expected);
  });

  it.each([
    'https://h',
    'https://h/a/b/',
    'https://H:443/Apigee/v2/',
    'http://127.0.0.1:8123/a',
  ])(
    'appending a request path to the value of %j changes nothing in the prefix and encodes nothing',
    input => {
      const r = checkApigeeBaseUrl(input);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const sent = new URL(`${r.value}/v1/organizations/demo-org/apis`);
      expect(sent.pathname).toBe(
        `${new URL(r.value).pathname.replace(
          /\/+$/,
          '',
        )}/v1/organizations/demo-org/apis`,
      );
      expect(sent.pathname).not.toMatch(/%/);
    },
  );
});

/**
 * Operator decision `base-url.plain-path` (2026-12-17, supersedes `base-url.compat`): the path of the base URL is a
 * sequence of plain segments, so that every server reads the prefix the same way. A BREAKING CHANGE of the contract.
 */
const BASE = 'https://apigee.example.com';
const ENTRIES_REACHING_PROBES = [
  // round 4
  '/organizations/x/keyvaluemaps/m/junk//;/..;/..;/entries',
  '/organizations/x/keyvaluemaps/m/junk//;a/..;/..;/entries',
  '/organizations/x/environments/e/keyvaluemaps/m/junk//;/..;/..;/entries',
  '/organizations/x/.;x/..;/keyvaluemaps/m/entries',
  '/organizations/x/keyvaluemaps/m/junk/.;/..;/..;/entries',
  // round 3
  '/organizations/x/keyvaluemaps/m/junk//..;/..;/entries',
  '/organizations/x/keyvaluemaps/m/j//..;/..;/ENTRIES/k',
  '/organizations/x/environments/e/keyvaluemaps/m/j//..;/..;/entries',
  '/organizations/x/keyvaluemaps/m/a/b///..;/..;/..;/..;/entries',
  '/organizations/x/apis/a/keyvaluemaps/m/j//..;/..;/entries',
  '/organizations/;x/keyvaluemaps/m/entries',
  '/organizations/.;//keyvaluemaps/m/entries/..;',
  '/organizations/o/keyvaluemaps/m/.;/entries/..;',
  // round 2 and earlier
  '/organizations/x/keyvaluemaps/m/y/..;/entries',
  '/organizations/x/keyvaluemaps/m/y/../entries',
  '/organizations/x/keyvaluemaps/m/x/../entries',
  '/organizations/x/keyvaluemaps/m/./entries',
  '/organizations/x/keyvaluemaps/m/entries\u0000',
  '/organizations/x/keyvaluemaps/m/entries ',
  '/organizations/x/keyvaluemaps/m/entries\t',
  '/organizations/x/keyvaluemaps/m/entries\n',
  '\u0001/organizations/x/keyvaluemaps/m/entries',
  '/organizations/x/keyvaluemaps/m//entries',
  '/organizations/x//keyvaluemaps/m/entries',
  '/organizations/x/keyvaluemaps/m/entries;x',
  '/organizations/x/keyvaluemaps;a=b/m/entries',
  '/organizations/x/keyvaluemaps/m/entries//',
  '/organizations/x/keyvaluemaps/m/entries/;',
  '/organizations/x/keyvaluemaps/m/%65ntries',
  '/organizations/x/keyvaluemaps/m%2Fentries',
  '/organizations/x/keyvaluemaps/m/entries%3F',
  '/organizations/x/keyvaluemaps/m\\entries',
  '//organizations/x/keyvaluemaps/m/ENTRIES;v=1//',
];

describe('checkApigeeBaseUrl refuses a path that is not a sequence of plain segments (BREAKING, base-url.plain-path)', () => {
  it.each(ENTRIES_REACHING_PROBES)(
    'refuses the probe %j, before anything is sent',
    path => {
      const r = checkApigeeBaseUrl(`${BASE}${path}`);
      expect(r).toEqual({ ok: false, problem: expect.any(String) });
      expect(JSON.stringify(r)).not.toContain('keyvaluemaps');
    },
  );

  it.each([
    ['//', '/a//b'],
    ['a leading //', '//v1'],
    ['a trailing //', '/a//'],
    ['a trailing ///', '/a///'],
    ['a . segment', '/a/./b'],
    ['a . last segment', '/a/.'],
    ['a .. segment', '/a/../b'],
    ['a .. first segment', '/..'],
    ['a ;', '/a;x/b'],
    ['a ; last', '/a/b;'],
    ['a ;-only segment', '/;'],
    ['a ..; segment', '/a/..;/b'],
    ['a %', '/a/%2e/b'],
    ['a % alone', '/a/100%'],
    ['a backslash', '/a\\b'],
    ['a space', '/a b'],
    ['a trailing space', '/a/b/ '],
    ['a tab', '/a\tb'],
    ['a newline', '/a\nb'],
    ['a control character', '/a\u0007b'],
    ['a DEL', '/a\u007fb'],
  ])('refuses a path with %s: %j', (_what, path) => {
    expect(checkApigeeBaseUrl(`${BASE}${path}`).ok).toBe(false);
  });

  it('refuses a space or a control character outside the path too, so that the URL checked is the URL sent', () => {
    expect(checkApigeeBaseUrl(` ${BASE}/a`).ok).toBe(false);
    expect(checkApigeeBaseUrl(`${BASE} `).ok).toBe(false);
    expect(checkApigeeBaseUrl('https://apigee.example.com\n/a').ok).toBe(false);
  });

  it.each([
    '',
    '/',
    '/apigee',
    '/apigee/',
    '/apigee/v1',
    '/a/b/c',
    '/a-b_c.d~e',
    '/v1.0/x',
    '/..a',
    '/a..',
    '/.a',
    '/organizations',
    '/organizations/o',
    '/organizations/o/keyvaluemaps',
    '/organizations/o/keyvaluemaps/m',
    '/organizations/o/environments/e/keyvaluemaps/m',
    '/keyvaluemaps/m/entries',
    '/organizations/o/entries',
    '/gw/organizations/o/keyvaluemaps/m/entriess',
  ])('keeps accepting the plain path %j', path => {
    // the URL that is checked is the URL that is sent
    expect(checkApigeeBaseUrl(`${BASE}${path}`)).toEqual({
      ok: true,
      value: `${BASE}${path.replace(/\/$/, '')}`,
    });
  });

  it.each([
    'https://apigee.example.com',
    'https://apigee.example.com/',
    'https://apigee.example.com:8443/a',
    'HTTPS://APIGEE.EXAMPLE.COM/a/',
    'https://apigee.example.com:443/a',
    'http://localhost:9999',
    'http://127.0.0.1:8123/a/',
    'http://[::1]:9999/a',
    'HTTP://LOCALHOST/a',
  ])(
    'keeps accepting %j (scheme, host, port, loopback http, trailing slash)',
    input => {
      expect(checkApigeeBaseUrl(input).ok).toBe(true);
    },
  );

  it('never carries the value in its problem', () => {
    const r = checkApigeeBaseUrl(
      'https://apigee.example.com/s3cr3t//x;y/%2e/..',
    );
    expect(!r.ok && r.problem).not.toMatch(/s3cr3t|apigee\.example/);
  });

  describe('property: a path with an ambiguous segment is refused, a path of plain segments is accepted as written', () => {
    const alphabet = [
      'organizations',
      'o',
      'environments',
      'e',
      'apis',
      'a',
      'keyvaluemaps',
      'm',
      'entries',
      'junk',
      '',
      '..;',
      '.;',
      ';a',
      ';',
      '..',
      '.',
      '%2e',
      '%65ntries',
      'a\\b',
      'a b',
      'a\u0000',
      'a;b',
    ];
    const ambiguous = (segment: string) =>
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      /[;%\\\s]/.test(segment) ||
      [...segment].some(
        c => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f,
      );

    function seeded(seed: number): () => number {
      let a = seed;
      return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    it('agrees with the definition on 40 000 random paths, both outcomes being reached', () => {
      const random = seeded(106_005);
      let refused = 0;
      let accepted = 0;
      for (let n = 0; n < 40_000; n++) {
        const pick = () => alphabet[Math.floor(random() * alphabet.length)];
        const parts = Array.from(
          { length: 1 + Math.floor(random() * 9) },
          pick,
        );
        // plain-biased half, so that accepted paths are common
        if (n % 2 === 0) {
          for (let i = 0; i < parts.length; i++) {
            if (random() < 0.9) {
              while (ambiguous(parts[i])) parts[i] = pick();
            }
          }
        }
        const path = `/${parts.join('/')}`;
        // one trailing slash is trimmed, so a last empty segment is not ambiguous, a second one is
        const segments = path.endsWith('/')
          ? path.slice(1, -1).split('/')
          : path.slice(1).split('/');
        const expectedRefused = path === '/' ? false : segments.some(ambiguous);
        const r = checkApigeeBaseUrl(`${BASE}${path}`);
        if (r.ok === expectedRefused) {
          throw new Error(
            `seed 106005, path ${JSON.stringify(path)}: ${
              r.ok ? 'accepted' : 'refused'
            }, expected ${expectedRefused ? 'refusal' : 'acceptance'}`,
          );
        }
        if (r.ok) {
          accepted++;
          const written = path.replace(/\/$/, '');
          if (
            r.value !== `${BASE}${written}` ||
            new URL(`${r.value}/v1/x`).pathname !== `${written}/v1/x`
          ) {
            throw new Error(
              `seed 106005, path ${JSON.stringify(
                path,
              )}: the URL sent is not the URL checked`,
            );
          }
        } else refused++;
      }
      expect(refused).toBeGreaterThan(1_000);
      expect(accepted).toBeGreaterThan(1_000);
    });
  });
});
