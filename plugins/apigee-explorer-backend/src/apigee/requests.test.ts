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
