import { ApigeeReadOnlyViolation } from './errors';
import {
  apigeeRequest,
  ApigeeMethodName,
  ApigeeRequest,
  assertNoKeyValueMapEntries,
  assertSentUrlReachesNoEntries,
  PREFIX_READINGS,
  assertReadOnly,
  permissionOf,
  responseKindOf,
} from './requests';
import { dataset, requestKey } from './testSupport';

type Json = any;

/** One request per builder, so that a test can enumerate everything the client is able to ask. */
const ORG = 'my-org';
const ALL_BUILT: ApigeeRequest[] = [
  apigeeRequest.environmentsList(ORG),
  apigeeRequest.apisList(ORG),
  apigeeRequest.revisionGet(ORG, 'orders-api', '7'),
  apigeeRequest.deploymentsList(ORG, false),
  apigeeRequest.deploymentsList(ORG, true),
  apigeeRequest.environmentDeploymentsList(ORG, 'env-dev', false),
  apigeeRequest.environmentDeploymentsList(ORG, 'env-dev', true),
  apigeeRequest.sharedFlowsList(ORG),
  apigeeRequest.targetServersList(ORG, 'env-dev'),
  apigeeRequest.targetServerGet(ORG, 'env-dev', 'orders-backend'),
  apigeeRequest.flowHooksList(ORG, 'env-dev'),
  apigeeRequest.flowHookGet(ORG, 'env-dev', 'PreProxyFlowHook'),
  apigeeRequest.organizationKeyValueMapsList(ORG),
  apigeeRequest.environmentKeyValueMapsList(ORG, 'env-dev'),
  apigeeRequest.proxyKeyValueMapsList(ORG, 'orders-api'),
];

describe('apigeeRequest builders', () => {
  it('emit exactly the requests the recorded fixtures record, for every kind they cover', () => {
    const recorded = new Set<string>(
      dataset.files.map((f: Json) =>
        requestKey(f.request.path, f.request.query),
      ),
    );
    const covered = ALL_BUILT.filter(
      r => r.method !== 'organizations.environments.deployments.list',
    );
    for (const r of covered) {
      expect(recorded).toContain(requestKey(r.path, r.query as any));
    }
  });

  it('each request passes the read-only guard, is a GET path of the allow-list and never touches entries', () => {
    for (const r of ALL_BUILT) {
      expect(() => assertReadOnly(r)).not.toThrow();
      expect(r.path).toMatch(/^\/v1\/organizations\/[^/]+/);
      expect(r.path).not.toContain('/entries');
      expect(r.path).not.toContain('..');
    }
  });

  it('send shared-flow deployments only when asked, with the documented parameter', () => {
    expect(apigeeRequest.deploymentsList(ORG, false).query).toBeUndefined();
    expect(apigeeRequest.deploymentsList(ORG, true).query).toEqual({
      sharedFlows: 'true',
    });
    expect(
      apigeeRequest.environmentDeploymentsList(ORG, 'e', true).query,
    ).toEqual({
      sharedFlows: 'true',
    });
  });

  it('percent-encodes names, so that a name cannot change the path or the query', () => {
    const r = apigeeRequest.proxyKeyValueMapsList('my-org', 'a b/c?d#e');
    expect(r.path).toBe(
      '/v1/organizations/my-org/apis/a%20b%2Fc%3Fd%23e/keyvaluemaps',
    );
    expect(() => assertReadOnly(r)).not.toThrow();
  });

  it.each(['', '.', '..'])(
    'refuses the name %p: it would walk out of the path',
    name => {
      expect(() => apigeeRequest.proxyKeyValueMapsList('my-org', name)).toThrow(
        ApigeeReadOnlyViolation,
      );
      expect(() => apigeeRequest.environmentsList(name)).toThrow(
        ApigeeReadOnlyViolation,
      );
      expect(() =>
        apigeeRequest.flowHookGet('my-org', name, 'PreProxyFlowHook'),
      ).toThrow(ApigeeReadOnlyViolation);
    },
  );

  it('names a permission for every method, as the reference pages state it', () => {
    const expected: Record<ApigeeMethodName, string> = {
      'organizations.environments.list': 'apigee.environments.list',
      'organizations.apis.list': 'apigee.proxies.list',
      'organizations.apis.revisions.get': 'apigee.proxyrevisions.get',
      'organizations.deployments.list': 'apigee.deployments.list',
      'organizations.environments.deployments.list': 'apigee.deployments.list',
      'organizations.sharedflows.list': 'apigee.sharedflows.list',
      'organizations.environments.targetservers.list':
        'apigee.targetservers.list',
      'organizations.environments.targetservers.get':
        'apigee.targetservers.get',
      'organizations.environments.flowhooks.list': 'apigee.flowhooks.list',
      'organizations.environments.flowhooks.get':
        'apigee.flowhooks.getSharedFlow',
      'organizations.keyvaluemaps.list': 'apigee.keyvaluemaps.list',
      'organizations.environments.keyvaluemaps.list':
        'apigee.keyvaluemaps.list',
      'organizations.apis.keyvaluemaps.list': 'apigee.keyvaluemaps.list',
    };
    for (const [method, permission] of Object.entries(expected)) {
      expect(permissionOf(method as ApigeeMethodName)).toBe(permission);
    }
  });

  it('validates each answer with the schema of its kind', () => {
    expect(responseKindOf('organizations.apis.list')).toBe('apis.list');
    expect(responseKindOf('organizations.deployments.list')).toBe(
      'deployments.list',
    );
    expect(responseKindOf('organizations.environments.deployments.list')).toBe(
      'deployments.list',
    );
    expect(responseKindOf('organizations.apis.keyvaluemaps.list')).toBe(
      'keyvaluemaps.list',
    );
    expect(responseKindOf('organizations.environments.flowhooks.get')).toBe(
      'flowhooks.get',
    );
  });
});

/** An organization named like a scope word of the path: an ordinary name, not a reason to refuse. */
const SCOPE_WORD = 'organizations';

describe('assertReadOnly', () => {
  const base = apigeeRequest.apisList('my-org');

  it('refuses any path with /entries, whatever the method it claims', () => {
    for (const method of [
      'organizations.keyvaluemaps.list',
      'organizations.apis.keyvaluemaps.list',
      'organizations.environments.keyvaluemaps.list',
    ] as const) {
      expect(() =>
        assertReadOnly({
          ...base,
          method,
          path: '/v1/organizations/my-org/keyvaluemaps/map/entries',
        }),
      ).toThrow(/entries/);
    }
    expect(() =>
      assertReadOnly({
        ...base,
        method: 'organizations.environments.keyvaluemaps.list',
        path: '/v1/organizations/my-org/environments/e/keyvaluemaps/m/entries/k',
      }),
    ).toThrow(ApigeeReadOnlyViolation);
  });

  it('refuses the entries of a key value map only: a resource that is named "entries" is a normal path', () => {
    expect(() =>
      assertReadOnly(apigeeRequest.targetServersList('my-org', 'entries')),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.targetServerGet('my-org', 'entries', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(apigeeRequest.flowHooksList('my-org', 'entries')),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.environmentKeyValueMapsList('my-org', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(apigeeRequest.proxyKeyValueMapsList('my-org', 'entries')),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(apigeeRequest.revisionGet('my-org', 'entries', 'entries')),
    ).not.toThrow();
    // the entries of a map still are refused, a map named like its own entries included
    for (const path of [
      '/v1/organizations/my-org/keyvaluemaps/entries/entries',
      '/v1/organizations/my-org/environments/entries/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/apis/entries/keyvaluemaps/m/entries/k',
    ]) {
      expect(() =>
        assertReadOnly({
          ...base,
          method: 'organizations.apis.keyvaluemaps.list',
          path,
        }),
      ).toThrow(/entries/);
    }
  });

  it('anchors the entries guard on the organization of the path: an organization named "organizations" is an ordinary path (#93)', () => {
    expect(() =>
      assertReadOnly(
        apigeeRequest.targetServerGet(SCOPE_WORD, 'keyvaluemaps', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.flowHookGet(SCOPE_WORD, 'keyvaluemaps', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.revisionGet(SCOPE_WORD, 'keyvaluemaps', 'entries'),
      ),
    ).not.toThrow();
    // a map of such an organization still is refused
    expect(() =>
      assertReadOnly({
        ...base,
        method: 'organizations.keyvaluemaps.list',
        path: `/v1/organizations/${SCOPE_WORD}/environments/keyvaluemaps/keyvaluemaps/m/entries`,
      }),
    ).toThrow(/entries/);
  });

  it('passes the paths of a resource named like a scope ("keyvaluemaps") when they are not a map entries path', () => {
    expect(() =>
      assertReadOnly(
        apigeeRequest.targetServerGet('my-org', 'keyvaluemaps', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.flowHookGet('my-org', 'keyvaluemaps', 'entries'),
      ),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(
        apigeeRequest.proxyKeyValueMapsList('my-org', 'keyvaluemaps'),
      ),
    ).not.toThrow();
  });

  it('refuses the entries of a map in every scope, with and without a key, an environment or proxy named "keyvaluemaps" included', () => {
    const paths = [
      '/v1/organizations/my-org/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/keyvaluemaps/m/entries/k',
      '/v1/organizations/my-org/environments/e/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/environments/e/keyvaluemaps/m/entries/k',
      '/v1/organizations/my-org/apis/a/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/apis/a/keyvaluemaps/m/entries/k',
      '/v1/organizations/my-org/environments/keyvaluemaps/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/apis/keyvaluemaps/keyvaluemaps/entries/entries',
    ];
    for (const path of paths) {
      expect(() =>
        assertReadOnly({
          ...base,
          method: 'organizations.environments.keyvaluemaps.list',
          path,
        }),
      ).toThrow(ApigeeReadOnlyViolation);
      expect(() => assertNoKeyValueMapEntries(path)).toThrow(
        ApigeeReadOnlyViolation,
      );
      // also under a prefix that the base URL could add
      expect(() =>
        assertSentUrlReachesNoEntries(`/proxy${path}`, path),
      ).toThrow(ApigeeReadOnlyViolation);
    }
    expect(() =>
      assertNoKeyValueMapEntries(
        '/v1/organizations/my-org/environments/keyvaluemaps/targetservers/entries',
      ),
    ).not.toThrow();
  });

  it('refuses a sent URL whose prefix reaches an entries path, in any case, and one that does not end with the request path (#93)', () => {
    const path = '/v1/organizations/my-org/apis';
    for (const prefix of [
      '/organizations/x/keyvaluemaps/m/ENTRIES',
      '/Organizations/x/KeyValueMaps/m/entries',
      '/gw/organizations/x/environments/e/keyvaluemaps/m/entries',
    ]) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).toThrow(ApigeeReadOnlyViolation);
    }
    expect(() =>
      assertSentUrlReachesNoEntries(`/gw${path}`, path),
    ).not.toThrow();
    expect(() => assertSentUrlReachesNoEntries('/gw/other', path)).toThrow(
      ApigeeReadOnlyViolation,
    );
  });

  it('refuses a sent URL whose prefix reaches an entries path once a server reads away its empty segments and path parameters (#106)', () => {
    const path = '/v1/organizations/my-org/apis';
    for (const prefix of [
      '/organizations/x/keyvaluemaps/m//entries',
      '/organizations/x//keyvaluemaps/m/entries',
      '/organizations/x/keyvaluemaps/m/entries;x',
      '/organizations/x/keyvaluemaps;a=b/m/entries',
      '/organizations/x/keyvaluemaps/m/entries/;',
      '/organizations/x/keyvaluemaps/m/y/..;/entries',
      '/organizations/x/keyvaluemaps/m/y/../entries',
      '/organizations/x/keyvaluemaps/m/./entries',
      '//organizations/x/keyvaluemaps/m/ENTRIES;v=1//',
    ]) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).toThrow(ApigeeReadOnlyViolation);
    }
    // an ordinary prefix with an empty segment or a path parameter is not refused
    for (const prefix of ['/a//b', '/a;x/b', '//v1', '/gw;v=1']) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).not.toThrow();
    }
  });

  it('refuses the prefixes that only a server which strips parameters and keeps empty segments reads as an entries path (#106, round 4)', () => {
    const path = '/v1/organizations/my-org/apis';
    for (const prefix of [
      '/organizations/x/keyvaluemaps/m/junk//..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/j//..;/..;/ENTRIES/k',
      '/organizations/x/environments/e/keyvaluemaps/m/j//..;/..;/entries',
      '/organizations/x/keyvaluemaps/m/a/b///..;/..;/..;/..;/entries',
      '/organizations/x/apis/a/keyvaluemaps/m/j//..;/..;/entries',
    ]) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).toThrow(ApigeeReadOnlyViolation);
    }
  });

  describe('each reading of a prefix is needed (#106, round 4)', () => {
    const REACHES = /\/organizations\/[^/]+(?:\/environments\/[^/]+|\/apis\/[^/]+)?\/keyvaluemaps\/[^/]+\/entries(?:\/|$)/i;
    /** A prefix that only the named reading turns into an entries path: removing that reading lets it through. */
    const ONLY_READING: Array<[string, string]> = [
      [
        'as-written, dots kept, empty segments dropped-first',
        '/organizations/;a/keyvaluemaps/./entries',
      ],
      [
        'as-written, dots single-dots-removed, empty segments dropped-first',
        '/organizations/.;/keyvaluemaps/.././entries',
      ],
      [
        'as-written, dots resolved, empty segments dropped-first',
        '/organizations/;a/keyvaluemaps/m/x//../entries',
      ],
      [
        'as-written, dots resolved, empty segments dropped-last',
        '/organizations/;a/keyvaluemaps/m/x//../../entries',
      ],
      [
        'parameters-stripped, dots kept, empty segments dropped-first',
        '/organizations/o/;a/keyvaluemaps/./entries',
      ],
      [
        'parameters-stripped, dots single-dots-removed, empty segments dropped-first',
        '/organizations/o/keyvaluemaps/.;/../entries',
      ],
      [
        'parameters-stripped, dots resolved, empty segments dropped-first',
        '/organizations/o/;a/keyvaluemaps/m/x//../entries',
      ],
      [
        'parameters-stripped, dots resolved, empty segments dropped-last',
        '/organizations/o/;a/keyvaluemaps/m/x//../../entries',
      ],
    ];

    it('lists eight readings, and the table below has a prefix for each', () => {
      expect(PREFIX_READINGS.map(reading => reading.name)).toEqual(
        ONLY_READING.map(([name]) => name),
      );
    });

    it.each(ONLY_READING)(
      'the reading "%s" is the only one that reads %s as an entries path, and the guard refuses it',
      (name, prefix) => {
        const path = '/v1/organizations/my-org/apis';
        expect(
          PREFIX_READINGS.filter(reading =>
            REACHES.test(`${reading.read(prefix)}/`),
          ).map(reading => reading.name),
        ).toEqual([name]);
        expect(() =>
          assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
        ).toThrow(ApigeeReadOnlyViolation);
      },
    );
  });

  /**
   * An independent reference for the property test: the readings of a whole path by a server, written from RFC 3986
   * §5.2.4 (`remove_dot_segments`, which counts an empty segment as a segment) and from the way servers strip `;`
   * parameters per segment, and a test of the entries path written without the module's regular expressions.
   */
  function removeDotSegments(path: string): string {
    let input = path;
    let out = '';
    const popLast = () => {
      out = out.replace(/\/?[^/]*$/, '');
    };
    while (input.length > 0) {
      if (input.startsWith('../')) input = input.slice(3);
      else if (input.startsWith('./')) input = input.slice(2);
      else if (input.startsWith('/./')) input = input.slice(2);
      else if (input === '/.') input = '/';
      else if (input.startsWith('/../')) {
        input = input.slice(3);
        popLast();
      } else if (input === '/..') {
        input = '/';
        popLast();
      } else if (input === '.' || input === '..') input = '';
      else {
        const first = /^\/?[^/]*/.exec(input)![0];
        out += first;
        input = input.slice(first.length);
      }
    }
    return out;
  }

  function dropDotSegmentsOnly(path: string): string {
    return path
      .split('/')
      .filter(part => part !== '.')
      .join('/');
  }

  function referenceReadings(path: string): string[] {
    const readings: string[] = [];
    for (const strip of [false, true]) {
      const stripped = strip
        ? path
            .split('/')
            .map(part => part.replace(/;.*$/, ''))
            .join('/')
        : path;
      const collapse = (value: string) => value.replace(/\/{2,}/g, '/');
      for (const dots of [
        (v: string) => v,
        dropDotSegmentsOnly,
        removeDotSegments,
      ]) {
        readings.push(
          dots(stripped), // empty segments kept
          dots(collapse(stripped)), // dropped before the dots are resolved
          collapse(dots(stripped)), // dropped after
        );
      }
    }
    return readings;
  }

  function referenceReachesEntries(path: string): boolean {
    return referenceReadings(path).some(reading => {
      const parts = reading.toLowerCase().split('/');
      for (let i = 0; i + 4 < parts.length; i++) {
        if (parts[i] !== 'organizations' || !parts[i + 1]) continue;
        const scopes = [
          [i + 2, 0],
          [i + 4, 2],
        ];
        for (const [at, skip] of scopes) {
          if (
            skip === 2 &&
            !(
              (parts[i + 2] === 'environments' || parts[i + 2] === 'apis') &&
              parts[i + 3] !== ''
            )
          )
            continue;
          if (
            parts[at] === 'keyvaluemaps' &&
            parts[at + 1] !== undefined &&
            parts[at + 1] !== '' &&
            parts[at + 2] === 'entries'
          )
            return true;
        }
      }
      return false;
    });
  }

  /** A small deterministic generator (mulberry32), so a failure is reproducible from the seed. */
  function seeded(seed: number): () => number {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('refuses a prefix exactly when one of the readings of a server reaches an entries path: random segment sequences against a reference (#106, round 4)', () => {
    const alphabet = [
      'organizations',
      'o',
      'keyvaluemaps',
      'm',
      'entries',
      'junk',
      '',
      '..;',
      '.;',
      ';a',
      '..',
      '.',
    ];
    const path = '/v1/organizations/my-org/apis';
    const random = seeded(106_004);
    let refused = 0;
    let allowed = 0;
    for (let n = 0; n < 40_000; n++) {
      const pick = () => alphabet[Math.floor(random() * alphabet.length)];
      let parts: string[];
      if (n % 2 === 0) {
        parts = Array.from({ length: 3 + Math.floor(random() * 10) }, pick);
      } else {
        // a path that is close to an entries path, with a few insertions, deletions and replacements
        parts = ['organizations', 'o', 'keyvaluemaps', 'm', 'entries'];
        for (let edits = 1 + Math.floor(random() * 5); edits > 0; edits--) {
          const at = Math.floor(random() * (parts.length + 1));
          const kind = Math.floor(random() * 3);
          if (kind === 0) parts.splice(at, 0, pick());
          else if (kind === 1 && parts.length > 1) parts.splice(at, 1);
          else parts[Math.min(at, parts.length - 1)] = pick();
        }
      }
      const prefix = `/${parts.join('/')}`.replace(/\/+$/, '');
      const expected = referenceReachesEntries(`${prefix}${path}`);
      let actual = false;
      let refusal: unknown;
      try {
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path);
      } catch (error) {
        actual = true;
        refusal = error;
      }
      if (actual && !(refusal instanceof ApigeeReadOnlyViolation)) {
        throw refusal;
      }
      if (actual !== expected) {
        throw new Error(
          `seed 106004, prefix ${JSON.stringify(prefix)}: guard ${actual ? 'refuses' : 'allows'}, reference ${expected ? 'refuses' : 'allows'}`,
        );
      }
      if (expected) refused++;
      else allowed++;
    }
    // the generator reaches both outcomes, so the comparison is not vacuous
    expect(refused).toBeGreaterThan(1_000);
    expect(allowed).toBeGreaterThan(1_000);
  });

  it('does not refuse a prefix that master accepted and that no reading turns into an entries path: 45 plain forms (#106, round 4)', () => {
    const path = '/v1/organizations/my-org/apis';
    const forms = [
      '',
      '/apigee',
      '/apigee/v1',
      '/a//b',
      '/a;x/b',
      '//v1',
      '/gw;v=1',
      '/a/b;',
      '/a/b/ ',
      '/a/../b/./c',
      '/organizations',
      '/organizations/o',
      '/organizations/o/keyvaluemaps',
      '/organizations/o/keyvaluemaps/m',
      '/organizations/o/environments/e/keyvaluemaps',
      '/organizations/o/environments/e/keyvaluemaps/m',
      '/organizations/o/entries',
      '/organizations/o/environments/entries',
      '/organizations/o//keyvaluemaps/m',
      '/organizations/o/keyvaluemaps;x/m',
      '/organizations/o/keyvaluemaps/m;entries',
      '/organizations/o/keyvaluemaps/m/;entries',
      '/organizations/o/keyvaluemaps/m/entriess',
      '/organizations/o/keyvaluemaps/m/xentries',
      '/organizations/o/keyvaluemaps/entries',
      '/keyvaluemaps/m/entries',
      '/keyvaluemaps/entries',
      '/entries',
      '/entries/organizations',
      '/o/keyvaluemaps/m/entries',
      '/organizations/keyvaluemaps/m/entries',
      '/organizations//keyvaluemaps/m/entries',
      '/a/organizations',
      '/a/organizations/o/keyvaluemaps/m',
      '/x;/organizations/o',
      '/..',
      '/../..',
      '/.',
      '/./.',
      '/;',
      '/;/;',
      '/..;',
      '/.;',
      '/v1/organizations/my-org/apis/a/keyvaluemaps',
      '/v1/organizations/my-org/targetservers/entries',
    ];
    expect(forms).toHaveLength(45);
    for (const prefix of forms) {
      expect([prefix, referenceReachesEntries(`${prefix}${path}`)]).toEqual([
        prefix,
        false,
      ]);
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).not.toThrow();
    }
  });

  it('refuses a path that is not the one of its method', () => {
    expect(() =>
      assertReadOnly({ ...base, path: '/v1/organizations/my-org/developers' }),
    ).toThrow(ApigeeReadOnlyViolation);
    expect(() =>
      assertReadOnly({ ...base, path: '/v1/organizations/my-org/apis/x' }),
    ).toThrow(ApigeeReadOnlyViolation);
    expect(() =>
      assertReadOnly({
        ...base,
        method: 'organizations.environments.list',
        path: '/v1/organizations/my-org/apis',
      }),
    ).toThrow(ApigeeReadOnlyViolation);
  });

  it('refuses a method that is not on the list', () => {
    expect(() =>
      assertReadOnly({
        ...base,
        method: 'organizations.environments.stats.get' as ApigeeMethodName,
      }),
    ).toThrow(ApigeeReadOnlyViolation);
  });

  it('refuses a query parameter the method does not take', () => {
    expect(() =>
      assertReadOnly({
        ...base,
        query: { includeRevisions: 'true', pageToken: 'x' },
      }),
    ).toThrow(/pageToken/);
    expect(() =>
      assertReadOnly({
        ...apigeeRequest.deploymentsList('my-org', false),
        query: { pageToken: 'x' },
      }),
    ).toThrow(ApigeeReadOnlyViolation);
  });
});
