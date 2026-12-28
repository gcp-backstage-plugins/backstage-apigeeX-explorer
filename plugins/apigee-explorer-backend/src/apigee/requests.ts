import { ApigeeReadOnlyViolation } from './errors';

// The allow-list of the client (ADR 0003 section 1, "read-only by construction"). Every request the client can emit
// is built by a function below from one of these fifteen `GET` methods; the HTTP layer checks it again before
// sending. Paths and permissions are those of the reference pages
// (https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/, one page per method, read 2026-11-30).
// No key value map entries endpoint is listed: the plugin shows KVM names, never values.

/** REST methods the client can call: exactly the `GET` methods of ADR 0003. */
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
  | 'organizations.apis.keyvaluemaps.list'
  | 'organizations.apiproducts.list'
  | 'organizations.environments.stats.get';

/** `limit` of `stats.get`: "Maximum number of result items to return" (the method page). */
export const STATS_PAGE = 1000;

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
  | 'keyvaluemaps.list'
  | 'apiproducts.list'
  | 'stats.get';

/** `count` of `apiproducts.list`: "The limit is 1000" (the method page). */
export const API_PRODUCTS_PAGE = 1000;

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
  'organizations.apiproducts.list': {
    pattern: new RegExp(`${ORG_PATH}/apiproducts$`),
    query: ['expand', 'count', 'startKey'],
    permission: 'apigee.apiproducts.list',
    kind: 'apiproducts.list',
  },
  // Dimension `apiproxy` only: `proxy_basepath` and `proxy_pathsuffix` are never queried (ADR 0004 section 2).
  'organizations.environments.stats.get': {
    // With the dimension, or without one for the total of the environment. A literal: no pattern is built from text.
    pattern:
      /^\/v1\/organizations\/[^/]+\/environments\/[^/]+\/stats\/(apiproxy)?$/,
    query: ['select', 'timeUnit', 'timeRange', 'sortby', 'limit', 'offset'],
    permission: 'apigee.environments.getStats',
    kind: 'stats.get',
  },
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

/** Every method the client can call, with its permission: what the IAM page and its templates are checked against. */
export function allowListedMethods(): Array<{
  method: ApigeeMethodName;
  permission: string;
}> {
  return (Object.keys(METHODS) as ApigeeMethodName[]).map(method => ({
    method,
    permission: METHODS[method].permission,
  }));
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

/**
 * The prefix a base URL puts before `/v1/...`: any `/organizations/...` inside it that reaches an entries path. The
 * prefix is a sequence of plain segments (`checkApigeeBaseUrl` refuses `//`, `.`, `..`, `;`, `%`, a backslash, a space
 * and a control character), so there is one reading of it: the text itself.
 */
const ENTRIES_ANYWHERE = new RegExp(`/${ENTRIES_SCOPE}`, 'i');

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
 * wherever an entries path could start in it. It is a defence in depth: the base URL check refuses every path that is not a
 * sequence of plain segments when the client is created, so what is left to refuse here is a plain path that spells an
 * entries path (`.../keyvaluemaps/m/entries`, in any case).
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
  if (ENTRIES_ANYWHERE.test(`${prefix}/`)) {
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
  /** One page of the API products with their fields; `startKey` names the first product of the page. */
  apiProductsList: (
    organization: string,
    startKey?: string,
  ): ApigeeRequest => ({
    method: 'organizations.apiproducts.list',
    path: `${org(organization)}/apiproducts`,
    query: {
      expand: 'true',
      count: String(API_PRODUCTS_PAGE),
      ...(startKey === undefined ? {} : { startKey }),
    },
    organization,
  }),
  /** One page of the daily calls and errors of every proxy of an environment; `timeRange` in GMT. */
  proxyStats: (
    organization: string,
    env: string,
    timeRange: string,
    offset: number,
    limit: number = STATS_PAGE,
  ): ApigeeRequest => ({
    method: 'organizations.environments.stats.get',
    path: `${envPath(organization, env)}/stats/apiproxy`,
    query: {
      select: 'sum(message_count),sum(is_error)',
      timeUnit: 'day',
      timeRange,
      sortby: 'sum(message_count)',
      limit: String(limit),
      offset: String(offset),
    },
    organization,
    environment: env,
  }),
  /**
   * The total of an environment, without a dimension, day by day: "Omit the dimension to return raw metrics for the
   * entire organization and environment"
   * (https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance).
   */
  environmentStats: (
    organization: string,
    env: string,
    timeRange: string,
  ): ApigeeRequest => ({
    method: 'organizations.environments.stats.get',
    path: `${envPath(organization, env)}/stats/`,
    query: {
      select: 'sum(message_count),sum(is_error)',
      timeUnit: 'day',
      timeRange,
    },
    organization,
    environment: env,
  }),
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
