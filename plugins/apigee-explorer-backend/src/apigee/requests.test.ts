import { checkApigeeBaseUrl } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeReadOnlyViolation } from './errors';
import {
  apigeeRequest,
  ApigeeMethodName,
  ApigeeRequest,
  assertNoKeyValueMapEntries,
  assertSentUrlReachesNoEntries,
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
      'organizations.apiproducts.list': 'apigee.apiproducts.list',
      'organizations.environments.stats.get': 'apigee.environments.getStats',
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

  it('allows the listing of the API products, not a path under it', () => {
    const list = apigeeRequest.apiProductsList('my-org', 'a product');
    expect(() => assertReadOnly(list)).not.toThrow();
    for (const path of [
      '/v1/organizations/my-org/apiproducts/shop',
      '/v1/organizations/my-org/apiproducts/shop/attributes',
      '/v1/organizations/my-org/x/apiproducts',
    ]) {
      expect(() => assertReadOnly({ ...list, path })).toThrow(
        ApigeeReadOnlyViolation,
      );
    }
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

  // The base URL path is a sequence of plain segments (`checkApigeeBaseUrl`, operator decision `base-url.plain-path`), so
  // there is one reading of the prefix. This guard stays as defence in depth, and on the plain entries path itself.
  it('refuses a sent URL whose plain prefix reaches an entries path, in every scope, with and without a key (#106)', () => {
    const path = '/v1/organizations/my-org/apis';
    for (const prefix of [
      '/organizations/x/keyvaluemaps/m/entries',
      '/organizations/x/keyvaluemaps/m/entries/k',
      '/organizations/x/environments/e/keyvaluemaps/m/ENTRIES',
      '/organizations/x/apis/a/keyvaluemaps/m/entries',
      '/gw/Organizations/x/KeyValueMaps/m/Entries/k',
    ]) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).toThrow(ApigeeReadOnlyViolation);
    }
  });

  it('does not refuse a plain prefix that does not reach an entries path (#106)', () => {
    const path = '/v1/organizations/my-org/apis';
    for (const prefix of [
      '',
      '/apigee',
      '/apigee/v1',
      '/organizations',
      '/organizations/o',
      '/organizations/o/keyvaluemaps',
      '/organizations/o/keyvaluemaps/m',
      '/organizations/o/environments/e/keyvaluemaps/m',
      '/organizations/o/entries',
      '/organizations/o/environments/entries',
      '/organizations/o/keyvaluemaps/m/entriess',
      '/organizations/o/keyvaluemaps/m/xentries',
      '/organizations/o/keyvaluemaps/entries',
      '/keyvaluemaps/m/entries',
      '/entries',
      '/o/keyvaluemaps/m/entries',
      '/organizations/keyvaluemaps/m/entries',
      '/v1/organizations/my-org/apis/a/keyvaluemaps',
      '/v1/organizations/my-org/targetservers/entries',
    ]) {
      expect(() =>
        assertSentUrlReachesNoEntries(`${prefix}${path}`, path),
      ).not.toThrow();
    }
  });

  /** An independent reference for plain paths: consecutive segment names, written without the module's regular expressions. */
  function referenceReachesEntries(path: string): boolean {
    const parts = path.toLowerCase().split('/');
    for (let i = 0; i + 4 < parts.length; i++) {
      if (parts[i] !== 'organizations' || !parts[i + 1]) continue;
      const at = [i + 2];
      if (
        (parts[i + 2] === 'environments' || parts[i + 2] === 'apis') &&
        parts[i + 3]
      ) {
        at.push(i + 4);
      }
      for (const k of at) {
        if (
          parts[k] === 'keyvaluemaps' &&
          parts[k + 1] &&
          parts[k + 2] === 'entries'
        )
          return true;
      }
    }
    return false;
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

  it('property: every base URL path of plain segments is accepted, and the guard refuses it exactly when it spells an entries path; any path with an ambiguous segment is refused before anything is sent (#106)', () => {
    const plain = [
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
      'Entries',
    ];
    const ambiguous = ['', '..;', '.;', ';a', ';', '..', '.', '%2e', 'a\\b'];
    const requestPath = '/v1/organizations/my-org/apis';
    const random = seeded(106_005);
    let refusedByGuard = 0;
    let passedGuard = 0;
    let refusedByCheck = 0;
    for (let n = 0; n < 40_000; n++) {
      const pickFrom = (list: string[]) =>
        list[Math.floor(random() * list.length)];
      const length = 1 + Math.floor(random() * 9);
      let parts: string[];
      if (n % 2 === 0) {
        parts = Array.from({ length }, () => pickFrom(plain));
        // half of them are the shape of an entries path with a few edits
        if (n % 4 === 0) {
          parts = ['organizations', 'o', 'keyvaluemaps', 'm', 'entries'];
          for (let edits = Math.floor(random() * 3); edits > 0; edits--) {
            const at = Math.floor(random() * (parts.length + 1));
            if (random() < 0.5) parts.splice(at, 0, pickFrom(plain));
            else parts.splice(at, 1);
          }
        }
        const accepted = checkApigeeBaseUrl(
          `https://apigee.example.com/${parts.join('/')}`,
        );
        if (!accepted.ok) {
          throw new Error(
            `seed 106005, path ${JSON.stringify(
              parts,
            )}: refused although every segment is plain`,
          );
        }
        const sent = new URL(`${accepted.value}${requestPath}`).pathname;
        if (sent !== `/${parts.join('/')}${requestPath}`) {
          throw new Error(
            `seed 106005, path ${JSON.stringify(
              parts,
            )}: the sent path differs from the checked one`,
          );
        }
        let refused = false;
        try {
          assertSentUrlReachesNoEntries(sent, requestPath);
        } catch (error) {
          if (!(error instanceof ApigeeReadOnlyViolation)) throw error;
          refused = true;
        }
        const expected = referenceReachesEntries(`/${parts.join('/')}/`);
        if (refused !== expected) {
          throw new Error(
            `seed 106005, path ${JSON.stringify(parts)}: guard ${
              refused ? 'refuses' : 'allows'
            }, reference ${expected ? 'refuses' : 'allows'}`,
          );
        }
        if (refused) refusedByGuard++;
        else passedGuard++;
      } else {
        parts = Array.from({ length }, () =>
          random() < 0.5 ? pickFrom(plain) : pickFrom(ambiguous),
        );
        if (!parts.some(part => ambiguous.includes(part))) {
          parts[Math.floor(random() * parts.length)] = pickFrom(ambiguous);
        }
        // a lone empty last segment is a trailing slash, which is trimmed: it is not ambiguous
        if (
          parts.filter(part => ambiguous.includes(part)).length === 1 &&
          parts[parts.length - 1] === ''
        ) {
          parts.push('x');
        }
        const ambiguousBase = checkApigeeBaseUrl(
          `https://apigee.example.com/${parts.join('/')}`,
        );
        if (ambiguousBase.ok) {
          throw new Error(
            `seed 106005, path ${JSON.stringify(
              parts,
            )}: accepted although a segment is ambiguous`,
          );
        }
        refusedByCheck++;
      }
    }
    expect(refusedByGuard).toBeGreaterThan(500);
    expect(passedGuard).toBeGreaterThan(500);
    expect(refusedByCheck).toBeGreaterThan(10_000);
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

  it.each([
    'proxy_pathsuffix',
    'proxy_basepath',
    'developer_app',
    'apiproxy/extra',
  ])('reads no traffic by %s', dimension => {
    expect(() =>
      assertReadOnly({
        ...apigeeRequest.proxyStats('my-org', 'prod', 'a~b', 0),
        path: `/v1/organizations/my-org/environments/prod/stats/${dimension}`,
      }),
    ).toThrow(ApigeeReadOnlyViolation);
  });

  it('takes no filter on the traffic it reads', () => {
    const request = apigeeRequest.proxyStats('my-org', 'prod', 'a~b', 0);
    expect(() => assertReadOnly(request)).not.toThrow();
    expect(() =>
      assertReadOnly({ ...request, query: { ...request.query, filter: 'x' } }),
    ).toThrow(ApigeeReadOnlyViolation);
  });
});
