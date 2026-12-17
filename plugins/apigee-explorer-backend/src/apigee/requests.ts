import { ApigeeReadOnlyViolation } from './errors';

// The allow-list of the client (ADR 0003 section 1, "read-only by construction"). Every request the client can emit
// is built by a function below from one of these thirteen `GET` methods; the HTTP layer checks it again before
// sending. Paths and permissions are those of the reference pages
// (https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/, one page per method, read 2026-11-30).
// No key value map entries endpoint is listed: the plugin shows KVM names, never values.

/** REST methods the client can call: exactly the `GET` methods of ADR 0003 (no `stats`: that is LOT-021). */
export type ApigeeMethodName =
  | 'organizations.environments.list'
  | 'organizations.apis.list'
  | 'organizations.apis.revisions.get'
  | 'organizations.deployments.list'
  | 'organizations.environments.deployments.list'
  | 'organizations.sharedflows.list'
  | 'organizations.environments.targetservers.list'
  | 'organizations.environments.targetservers.get'
  | 'organizations.environments.flowhooks.list'
  | 'organizations.environments.flowhooks.get'
  | 'organizations.keyvaluemaps.list'
  | 'organizations.environments.keyvaluemaps.list'
  | 'organizations.apis.keyvaluemaps.list';

/** One allow-listed request: what to send and what it is about (for errors and logs). */
export interface ApigeeRequest {
  readonly method: ApigeeMethodName;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly organization: string;
  readonly environment?: string;
  readonly proxy?: string;
}

/** Name of the response schema of `rawSchemas.ts` (the `kind` of `fixtures/apigee/dataset.json`) for a method. */
export type ApigeeResponseKind =
  | 'environments.list'
  | 'apis.list'
  | 'apis.revisions.get'
  | 'deployments.list'
  | 'sharedflows.list'
  | 'targetservers.list'
  | 'targetservers.get'
  | 'flowhooks.list'
  | 'flowhooks.get'
  | 'keyvaluemaps.list';

const SEG = '[^/]+';

interface MethodSpec {
  /** The whole path, with the encoded segments matched by `[^/]+`. */
  readonly pattern: RegExp;
  /** Query parameters the method takes (and only those may be sent). */
  readonly query: readonly string[];
  /** IAM permission the reference page of the method requires. */
  readonly permission: string;
  readonly kind: ApigeeResponseKind;
}

const ORG_PATH = `^/v1/organizations/${SEG}`;
const ENV_PATH = `${ORG_PATH}/environments/${SEG}`;

const METHODS: Record<ApigeeMethodName, MethodSpec> = {
  'organizations.environments.list': {
    pattern: new RegExp(`${ORG_PATH}/environments$`),
    query: [],
    permission: 'apigee.environments.list',
    kind: 'environments.list',
  },
  'organizations.apis.list': {
    pattern: new RegExp(`${ORG_PATH}/apis$`),
    query: ['includeRevisions', 'includeMetaData'],
    permission: 'apigee.proxies.list',
    kind: 'apis.list',
  },
  'organizations.apis.revisions.get': {
    pattern: new RegExp(`${ORG_PATH}/apis/${SEG}/revisions/${SEG}$`),
    query: [],
    permission: 'apigee.proxyrevisions.get',
    kind: 'apis.revisions.get',
  },
  'organizations.deployments.list': {
    pattern: new RegExp(`${ORG_PATH}/deployments$`),
    query: ['sharedFlows'],
    permission: 'apigee.deployments.list',
    kind: 'deployments.list',
  },
  'organizations.environments.deployments.list': {
    pattern: new RegExp(`${ENV_PATH}/deployments$`),
    query: ['sharedFlows'],
    permission: 'apigee.deployments.list',
    kind: 'deployments.list',
  },
  'organizations.sharedflows.list': {
    pattern: new RegExp(`${ORG_PATH}/sharedflows$`),
    query: ['includeRevisions', 'includeMetaData'],
    permission: 'apigee.sharedflows.list',
    kind: 'sharedflows.list',
  },
  'organizations.environments.targetservers.list': {
    pattern: new RegExp(`${ENV_PATH}/targetservers$`),
    query: [],
    permission: 'apigee.targetservers.list',
    kind: 'targetservers.list',
  },
  'organizations.environments.targetservers.get': {
    pattern: new RegExp(`${ENV_PATH}/targetservers/${SEG}$`),
    query: [],
    permission: 'apigee.targetservers.get',
    kind: 'targetservers.get',
  },
  'organizations.environments.flowhooks.list': {
    pattern: new RegExp(`${ENV_PATH}/flowhooks$`),
    query: [],
    permission: 'apigee.flowhooks.list',
    kind: 'flowhooks.list',
  },
  'organizations.environments.flowhooks.get': {
    pattern: new RegExp(`${ENV_PATH}/flowhooks/${SEG}$`),
    query: [],
    // The page names this permission as it does: `getSharedFlow`, not `get`.
    permission: 'apigee.flowhooks.getSharedFlow',
    kind: 'flowhooks.get',
  },
  'organizations.keyvaluemaps.list': {
    pattern: new RegExp(`${ORG_PATH}/keyvaluemaps$`),
    query: [],
    permission: 'apigee.keyvaluemaps.list',
    kind: 'keyvaluemaps.list',
  },
  'organizations.environments.keyvaluemaps.list': {
    pattern: new RegExp(`${ENV_PATH}/keyvaluemaps$`),
    query: [],
    permission: 'apigee.keyvaluemaps.list',
    kind: 'keyvaluemaps.list',
  },
  'organizations.apis.keyvaluemaps.list': {
    pattern: new RegExp(`${ORG_PATH}/apis/${SEG}/keyvaluemaps$`),
    query: [],
    permission: 'apigee.keyvaluemaps.list',
    kind: 'keyvaluemaps.list',
  },
};

/** IAM permission the reference page of a method requires, named in an authorisation error. */
export function permissionOf(method: ApigeeMethodName): string | undefined {
  return METHODS[method]?.permission;
}

/** The schema that validates the answer of a method. */
export function responseKindOf(method: ApigeeMethodName): ApigeeResponseKind {
  return METHODS[method].kind;
}

/**
 * The entries of a key value map, in each of the three scopes: `organizations/<o>/keyvaluemaps/<m>/entries`,
 * `organizations/<o>/environments/<e>/keyvaluemaps/<m>/entries` and `organizations/<o>/apis/<a>/keyvaluemaps/<m>/entries`,
 * with an optional `/<key>` after. Anchored to the scope, so a resource that is itself named "entries" or
 * "keyvaluemaps" (an environment, a proxy, a target server) is an ordinary path.
 */
const ENTRIES_SCOPE =
  'organizations/[^/]+(?:/environments/[^/]+|/apis/[^/]+)?/keyvaluemaps/[^/]+/entries(?:/|$)';

/**
 * A request path starts at `/v1/organizations/<o>`: the test is anchored there, so an organization named
 * "organizations" (and an environment named "keyvaluemaps", a target server named "entries") is an ordinary path.
 * Case does not matter: it is a guard, not a parser of what the server accepts.
 */
const ENTRIES_REQUEST_PATH = new RegExp(`^/v1/${ENTRIES_SCOPE}`, 'i');

/** The prefix a base URL puts before `/v1/...`: any `/organizations/...` inside it that reaches an entries path. */
const ENTRIES_ANYWHERE = new RegExp(`/${ENTRIES_SCOPE}`, 'i');

/** What a reading does with the empty segments (`//`) of the prefix, relative to its dot segments being resolved. */
type EmptySegments = 'dropped-first' | 'dropped-last';

/** What a reading does with the dot segments: keeps them, removes the `.` ones only, or resolves them (RFC 3986 §5.2.4). */
type DotSegments = 'kept' | 'single-dots-removed' | 'resolved';

/** One way a server or a gateway might read the prefix a base URL puts before the request path. */
export interface PrefixReading {
  readonly name: string;
  /** The path as that reader sees it, always with a leading `/`. */
  read(prefix: string): string;
}

/**
 * The readings of a prefix: every combination of {`;` parameters stripped per segment: yes / no} × {empty segments
 * dropped before the dot segments are resolved / after / never} × {dot segments kept / only `.` removed / resolved as
 * RFC 3986 §5.2.4 does, which counts an empty segment as a segment, so that `..` removes it}, so that the order of the
 * normalisation steps cannot reopen a path to the entries (#106). The sent prefix is the one the operator wrote; the
 * guard refuses it if any reading reaches an entries path, so a base URL that master accepted stays accepted unless it
 * spells one.
 *
 * Eight readings are listed, not eighteen: "empty segments never dropped" is dropped from the list because a match is a
 * run of non-empty segments, so dropping empty segments (after the dots are resolved, or at once when there is nothing
 * to resolve) only removes segments that cannot be part of a match: every path the "never" reading refuses is also
 * refused by its "dropped" twin. For the dots that are not resolved, "before" and "after" are the same reading. Each of
 * the eight is needed: `requests.test.ts` holds, for each, a prefix that only that reading refuses. The reference of
 * the property test of that file lists all eighteen.
 */
export const PREFIX_READINGS: readonly PrefixReading[] = (() => {
  const readings: PrefixReading[] = [];
  const add = (
    stripParameters: boolean,
    dots: DotSegments,
    empty: EmptySegments,
  ) => {
    readings.push({
      name: `${stripParameters ? 'parameters-stripped' : 'as-written'}, dots ${dots}, empty segments ${empty}`,
      read(prefix: string): string {
        let segments = prefix.split('/').slice(1);
        if (stripParameters) {
          segments = segments.map(part => part.replace(/;.*$/, ''));
        }
        const dropEmpty = (list: string[]) =>
          list.filter(part => part !== '');
        if (empty === 'dropped-first') segments = dropEmpty(segments);
        if (dots === 'single-dots-removed') {
          segments = segments.filter(part => part !== '.');
        } else if (dots === 'resolved') {
          const resolved: string[] = [];
          for (const part of segments) {
            if (part === '..') resolved.pop();
            else if (part !== '.') resolved.push(part);
          }
          segments = resolved;
        }
        if (empty === 'dropped-last') segments = dropEmpty(segments);
        return `/${segments.join('/')}`;
      },
    });
  };
  for (const stripParameters of [false, true]) {
    add(stripParameters, 'kept', 'dropped-first');
    add(stripParameters, 'single-dots-removed', 'dropped-first');
    add(stripParameters, 'resolved', 'dropped-first');
    add(stripParameters, 'resolved', 'dropped-last');
  }
  return readings;
})();

/** Refuses the path of a request that reaches a key value map entry. */
export function assertNoKeyValueMapEntries(
  pathname: string,
  method = 'request',
): void {
  if (ENTRIES_REQUEST_PATH.test(pathname)) {
    throw new ApigeeReadOnlyViolation(
      `${method}: key value map entries are never read (the plugin shows names only)`,
    );
  }
}

/**
 * Refuses a URL that is sent when the path the base URL adds in front of the request path reaches a key value map
 * entry, or when the URL does not end with the request path (it was changed on the way). The request path is
 * guarded on its own, anchored ({@link assertNoKeyValueMapEntries}); the prefix is the operator's, so it is looked at
 * wherever an entries path could start in it, as written and as {@link PREFIX_READINGS} read it. A `%` in the base URL
 * path is refused when the client is created, so no encoded form of `entries` reaches this test.
 */
export function assertSentUrlReachesNoEntries(
  pathname: string,
  requestPath: string,
  method = 'request',
): void {
  if (!pathname.endsWith(requestPath)) {
    throw new ApigeeReadOnlyViolation(
      `${method}: the URL that is sent does not end with the path of the request`,
    );
  }
  const prefix = pathname.slice(0, pathname.length - requestPath.length);
  assertNoKeyValueMapEntries(requestPath, method);
  if (
    PREFIX_READINGS.some(reading =>
      ENTRIES_ANYWHERE.test(`${reading.read(prefix)}/`),
    )
  ) {
    throw new ApigeeReadOnlyViolation(
      `${method}: key value map entries are never read (the plugin shows names only)`,
    );
  }
}

/**
 * Refuses anything that is not an allow-listed read: a method that is not on the list, a path that is not the one
 * of its method, any path that reaches a key value map entry, a query parameter the method does not take.
 */
export function assertReadOnly(request: ApigeeRequest): void {
  const spec = (METHODS as Partial<Record<string, MethodSpec>>)[request.method];
  if (!spec) {
    throw new ApigeeReadOnlyViolation(
      `${request.method} is not an allow-listed Apigee read method`,
    );
  }
  assertNoKeyValueMapEntries(request.path, request.method);
  if (!spec.pattern.test(request.path)) {
    throw new ApigeeReadOnlyViolation(
      `${request.method}: the path does not belong to the method`,
    );
  }
  for (const key of Object.keys(request.query ?? {})) {
    if (!spec.query.includes(key)) {
      throw new ApigeeReadOnlyViolation(
        `${request.method}: the query parameter ${key} is not one the method takes`,
      );
    }
  }
}

/**
 * One path segment: a name from the configuration or from an earlier response, percent-encoded. `.`, `..` and the
 * empty name would leave the path they belong to, so they are refused.
 */
function segment(name: string): string {
  if (name === '' || name === '.' || name === '..') {
    throw new ApigeeReadOnlyViolation(
      `"${name}" is not a usable resource name in an Apigee path`,
    );
  }
  return encodeURIComponent(name);
}

const org = (name: string) => `/v1/organizations/${segment(name)}`;
const envPath = (name: string, envName: string) =>
  `${org(name)}/environments/${segment(envName)}`;

const LISTING_QUERY = { includeRevisions: 'true', includeMetaData: 'true' };

/** The only constructors of requests: one per allow-listed method. */
export const apigeeRequest = {
  environmentsList: (organization: string): ApigeeRequest => ({
    method: 'organizations.environments.list',
    path: `${org(organization)}/environments`,
    organization,
  }),
  apisList: (organization: string): ApigeeRequest => ({
    method: 'organizations.apis.list',
    path: `${org(organization)}/apis`,
    query: LISTING_QUERY,
    organization,
  }),
  revisionGet: (
    organization: string,
    proxy: string,
    revision: string,
  ): ApigeeRequest => ({
    method: 'organizations.apis.revisions.get',
    path: `${org(organization)}/apis/${segment(proxy)}/revisions/${segment(
      revision,
    )}`,
    organization,
    proxy,
  }),
  /** `sharedFlows` selects shared flow deployments; without it the API returns proxy deployments. */
  deploymentsList: (
    organization: string,
    sharedFlows: boolean,
  ): ApigeeRequest => ({
    method: 'organizations.deployments.list',
    path: `${org(organization)}/deployments`,
    ...(sharedFlows ? { query: { sharedFlows: 'true' } } : {}),
    organization,
  }),
  environmentDeploymentsList: (
    organization: string,
    env: string,
    sharedFlows: boolean,
  ): ApigeeRequest => ({
    method: 'organizations.environments.deployments.list',
    path: `${envPath(organization, env)}/deployments`,
    ...(sharedFlows ? { query: { sharedFlows: 'true' } } : {}),
    organization,
    environment: env,
  }),
  sharedFlowsList: (organization: string): ApigeeRequest => ({
    method: 'organizations.sharedflows.list',
    path: `${org(organization)}/sharedflows`,
    query: LISTING_QUERY,
    organization,
  }),
  targetServersList: (organization: string, env: string): ApigeeRequest => ({
    method: 'organizations.environments.targetservers.list',
    path: `${envPath(organization, env)}/targetservers`,
    organization,
    environment: env,
  }),
  targetServerGet: (
    organization: string,
    env: string,
    name: string,
  ): ApigeeRequest => ({
    method: 'organizations.environments.targetservers.get',
    path: `${envPath(organization, env)}/targetservers/${segment(name)}`,
    organization,
    environment: env,
  }),
  flowHooksList: (organization: string, env: string): ApigeeRequest => ({
    method: 'organizations.environments.flowhooks.list',
    path: `${envPath(organization, env)}/flowhooks`,
    organization,
    environment: env,
  }),
  flowHookGet: (
    organization: string,
    env: string,
    point: string,
  ): ApigeeRequest => ({
    method: 'organizations.environments.flowhooks.get',
    path: `${envPath(organization, env)}/flowhooks/${segment(point)}`,
    organization,
    environment: env,
  }),
  organizationKeyValueMapsList: (organization: string): ApigeeRequest => ({
    method: 'organizations.keyvaluemaps.list',
    path: `${org(organization)}/keyvaluemaps`,
    organization,
  }),
  environmentKeyValueMapsList: (
    organization: string,
    env: string,
  ): ApigeeRequest => ({
    method: 'organizations.environments.keyvaluemaps.list',
    path: `${envPath(organization, env)}/keyvaluemaps`,
    organization,
    environment: env,
  }),
  proxyKeyValueMapsList: (
    organization: string,
    proxy: string,
  ): ApigeeRequest => ({
    method: 'organizations.apis.keyvaluemaps.list',
    path: `${org(organization)}/apis/${segment(proxy)}/keyvaluemaps`,
    organization,
    proxy,
  }),
};
