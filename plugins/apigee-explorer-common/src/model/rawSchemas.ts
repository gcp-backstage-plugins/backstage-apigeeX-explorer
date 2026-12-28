/**
 * Strict structural schemas of the raw Apigee API responses, written from the official REST reference and used by the
 * fixture self-test (issue #11). Strict on purpose: a field the reference does not document is an error, so a fixture
 * can never carry an invented field. Every schema cites its reference page; `fixtures/README.md` lists them all.
 *
 * Dependency-free: the Zod contracts of ADR 0002 are another lot (LOT-004) and describe the plugin's own documents,
 * not Apigee's responses.
 */

/**
 * One problem found in a response. `code` says what kind it is, so a caller never has to read it back from the text:
 * `unknown-field` (a field the reference does not list), `not-in-enum` (a string that is not a listed value of an
 * enum) or `other` (a missing field, a wrong type, a value that is not even a string where an enum is listed).
 */
export interface RawIssue {
  /** `$.path: problem`, starting with the JSON path of the offending value. */
  message: string;
  code: 'unknown-field' | 'not-in-enum' | 'other';
}

const other = (message: string): RawIssue => ({ message, code: 'other' });

/** A validator: appends one issue per problem, each message starting with the JSON path of the offending value. */
export interface Schema<T> {
  readonly check: (value: unknown, path: string, errors: RawIssue[]) => void;
  /** Phantom member, carries the inferred TypeScript type. */
  readonly _type?: T;
}

type Infer<S> = S extends Schema<infer T> ? T : never;
type Shape = Record<string, Schema<any>>;
type Obj<R extends Shape, O extends Shape> = {
  [K in keyof R]: Infer<R[K]>;
} & { [K in keyof O]?: Infer<O[K]> };

const kindOf = (v: unknown): string => {
  if (Array.isArray(v)) return 'array';
  return v === null ? 'null' : typeof v;
};

const leaf = <T>(expected: string, ok: (v: unknown) => boolean): Schema<T> => ({
  check: (v, path, errors) => {
    if (!ok(v)) errors.push(other(`${path}: expected ${expected}`));
  },
});

const string = leaf<string>('a string', v => typeof v === 'string');
const boolean = leaf<boolean>('a boolean', v => typeof v === 'boolean');
const integer = leaf<number>('an integer', v => Number.isInteger(v));
/** A JSON string holding an int64, as the reference types `format: int64` fields. */
const int64 = leaf<string>(
  'an int64 string',
  v => typeof v === 'string' && /^-?\d+$/.test(v),
);
/** Any JSON value: documented fields the plugin does not read are accepted without looking inside. */
const anyValue: Schema<unknown> = { check: () => undefined };

const oneOf = <T extends string>(...values: T[]): Schema<T> => ({
  check: (v, path, errors) => {
    if ((values as unknown[]).includes(v)) return;
    errors.push({
      message: `${path}: expected one of ${values.join(', ')}`,
      code: typeof v === 'string' ? 'not-in-enum' : 'other',
    });
  },
});

const list = <T>(item: Schema<T>): Schema<T[]> => ({
  check: (v, path, errors) => {
    if (!Array.isArray(v)) {
      errors.push(other(`${path}: expected an array`));
      return;
    }
    v.forEach((x, i) => item.check(x, `${path}[${i}]`, errors));
  },
});

const record = <T>(item: Schema<T>): Schema<Record<string, T>> => ({
  check: (v, path, errors) => {
    if (kindOf(v) !== 'object') {
      errors.push(other(`${path}: expected an object`));
      return;
    }
    for (const [k, x] of Object.entries(v as object))
      item.check(x, `${path}.${k}`, errors);
  },
});

const object = <R extends Shape, O extends Shape = {}>(
  required: R,
  optional?: O,
): Schema<Obj<R, O>> => ({
  check: (v, path, errors) => {
    if (kindOf(v) !== 'object') {
      errors.push(other(`${path}: expected an object`));
      return;
    }
    const o = v as Record<string, unknown>;
    const opt: Shape = optional ?? {};
    for (const [k, s] of Object.entries(required)) {
      if (!(k in o))
        errors.push(other(`${path}.${k}: required field is missing`));
      else s.check(o[k], `${path}.${k}`, errors);
    }
    for (const [k, x] of Object.entries(o)) {
      if (k in required) continue;
      if (k in opt) opt[k].check(x, `${path}.${k}`, errors);
      else
        errors.push({
          message: `${path}.${k}: unknown field`,
          code: 'unknown-field',
        });
    }
  },
});

// ------------------------------------------------------------------------------------------------ schemas
// Reference: https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest (pages per schema below).
// Where the reference page gives no response shape, the REST API definition it is generated from is the source
// (https://apigee.googleapis.com/$discovery/rest?version=v1, revision 20261112); fixtures/README.md says so per field.

/** EntityMetadata, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis */
const entityMetadata = object(
  {},
  { createdAt: int64, subType: string, lastModifiedAt: int64 },
);

/** ApiProxy, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis */
const apiProxy = object(
  { name: string },
  {
    metaData: entityMetadata,
    revision: list(string),
    latestRevisionId: string,
    labels: record(string),
    readOnly: boolean,
    apiProxyType: oneOf(
      'API_PROXY_TYPE_UNSPECIFIED',
      'PROGRAMMABLE',
      'CONFIGURABLE',
    ),
    space: string,
  },
);

/** SharedFlow, REST API definition `GoogleCloudApigeeV1SharedFlow` (organizations.sharedflows.list response). */
const sharedFlow = object(
  { name: string },
  {
    metaData: entityMetadata,
    space: string,
    revision: list(string),
    latestRevisionId: string,
  },
);

/** Deployment, REST API definition `GoogleCloudApigeeV1Deployment`; observed items: ADR 0003, measurement M7. */
const deployment = object(
  {},
  {
    apiProxy: string,
    revision: string,
    environment: string,
    deployStartTime: int64,
    proxyDeploymentType: oneOf(
      'PROXY_DEPLOYMENT_TYPE_UNSPECIFIED',
      'STANDARD',
      'EXTENSIBLE',
    ),
    state: oneOf('RUNTIME_STATE_UNSPECIFIED', 'READY', 'PROGRESSING', 'ERROR'),
    serviceAccount: string,
    errors: anyValue,
    routeConflicts: anyValue,
    instances: anyValue,
    pods: anyValue,
  },
);

/** ApiProxyRevision, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.revisions */
const apiProxyRevision = object(
  {},
  {
    basepaths: list(string),
    configurationVersion: anyValue,
    contextInfo: string,
    createdAt: int64,
    displayName: string,
    description: string,
    entityMetaDataAsProperties: record(string),
    lastModifiedAt: int64,
    name: string,
    revision: string,
    policies: list(string),
    proxies: list(string),
    proxyEndpoints: list(string),
    resourceFiles: anyValue,
    resources: list(string),
    sharedFlows: list(string),
    spec: string,
    targetEndpoints: list(string),
    targetServers: list(string),
    targets: list(string),
    integrationEndpoints: list(string),
    type: string,
    teams: list(string),
    archive: string,
    hasExtensiblePolicy: boolean,
  },
);

const commonName = object({}, { value: string, wildcardMatch: boolean });

/** TlsInfo, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers */
const tlsInfo = object(
  {},
  {
    enabled: boolean,
    clientAuthEnabled: boolean,
    keyStore: string,
    keyAlias: string,
    trustStore: string,
    ignoreValidationErrors: boolean,
    protocols: list(string),
    ciphers: list(string),
    commonName,
    enforce: boolean,
  },
);

/** TargetServer, same page. `name`, `host` and `port` are the fields the reference marks required. */
const targetServer = object(
  { name: string, host: string, port: integer },
  {
    description: string,
    isEnabled: boolean,
    sSLInfo: tlsInfo,
    protocol: oneOf(
      'PROTOCOL_UNSPECIFIED',
      'HTTP',
      'HTTP2',
      'GRPC_TARGET',
      'GRPC',
      'EXTERNAL_CALLOUT',
    ),
  },
);

/** FlowHook, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks */
const flowHook = object(
  {},
  {
    flowHookPoint: string,
    description: string,
    sharedFlow: string,
    continueOnError: boolean,
  },
);

/**
 * Metric, REST API definition `GoogleCloudApigeeV1Metric` and its description on
 * https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats:
 * `values` is a list of strings or of `{ value, timestamp }` objects.
 */
const metricValue: Schema<string | { value: string; timestamp: number }> = {
  check: (v, path, errors) => {
    if (typeof v === 'string') return;
    object({ value: string, timestamp: integer }).check(v, path, errors);
  },
};
const metric = object({}, { name: string, values: list(metricValue) });
const dimensionMetric = object(
  {},
  { name: string, individualNames: list(string), metrics: list(metric) },
);
const statsBlock = object(
  {},
  { name: string, metrics: list(metric), dimensions: list(dimensionMetric) },
);

/** Stats, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats */
const stats = object(
  {},
  {
    environments: list(statsBlock),
    hosts: list(statsBlock),
    metaData: object({}, { notices: list(string), errors: list(string) }),
  },
);

/**
 * ApiProduct, https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts
 * (fields also in the REST API definition `GoogleCloudApigeeV1ApiProduct`, revision 20261212).
 */
const apiProduct = object(
  { name: string },
  {
    displayName: string,
    description: string,
    approvalType: string,
    attributes: anyValue,
    apiResources: list(string),
    proxies: list(string),
    environments: list(string),
    quota: string,
    quotaInterval: string,
    quotaTimeUnit: string,
    quotaCounterScope: oneOf(
      'QUOTA_COUNTER_SCOPE_UNSPECIFIED',
      'PROXY',
      'OPERATION',
      'PRODUCT',
    ),
    scopes: list(string),
    createdAt: int64,
    lastModifiedAt: int64,
    operationGroup: anyValue,
    graphqlOperationGroup: anyValue,
    grpcOperationGroup: anyValue,
    llmOperationGroup: anyValue,
    payloadOperationGroup: anyValue,
    llmQuota: string,
    llmQuotaInterval: string,
    llmQuotaTimeUnit: string,
    identityBindings: anyValue,
    space: string,
  },
);

/** Response schema per kind of recorded request (`kind` of `fixtures/apigee/dataset.json`). */
export const RAW_RESPONSE_SCHEMAS = {
  // organizations.environments.list, targetservers.list, keyvaluemaps.list, flowhooks.list return a `ListValue`
  // (a JSON array); the reference types no element. Strings are what ADR 0003 records for flowhooks.list and the
  // names these lists carry: element type unverified for the other three (fixtures/README.md, "Unverified").
  'environments.list': list(string),
  'apis.list': object({}, { proxies: list(apiProxy) }),
  // organizations.apiproducts.list with expand=true (ListApiProductsResponse)
  'apiproducts.list': object({}, { apiProduct: list(apiProduct) }),
  'sharedflows.list': object({}, { sharedFlows: list(sharedFlow) }),
  'deployments.list': object({}, { deployments: list(deployment) }),
  'apis.revisions.get': apiProxyRevision,
  'keyvaluemaps.list': list(string),
  'targetservers.list': list(string),
  'targetservers.get': targetServer,
  'flowhooks.list': list(string),
  'flowhooks.get': flowHook,
  'stats.get': stats,
} as const;

/** Raw response types, inferred from the schemas above. */
export type RawApisList = Infer<(typeof RAW_RESPONSE_SCHEMAS)['apis.list']>;
export type RawApiProductsList = Infer<
  (typeof RAW_RESPONSE_SCHEMAS)['apiproducts.list']
>;
export type RawSharedFlowsList = Infer<
  (typeof RAW_RESPONSE_SCHEMAS)['sharedflows.list']
>;
export type RawDeploymentsList = Infer<
  (typeof RAW_RESPONSE_SCHEMAS)['deployments.list']
>;
export type RawApiProxyRevision = Infer<
  (typeof RAW_RESPONSE_SCHEMAS)['apis.revisions.get']
>;
export type RawTargetServer = Infer<
  (typeof RAW_RESPONSE_SCHEMAS)['targetservers.get']
>;
export type RawFlowHook = Infer<(typeof RAW_RESPONSE_SCHEMAS)['flowhooks.get']>;
export type RawStats = Infer<(typeof RAW_RESPONSE_SCHEMAS)['stats.get']>;

/** Issues for a response of the given kind; empty when it conforms. */
export function validateRawIssues(kind: string, value: unknown): RawIssue[] {
  const schema = (RAW_RESPONSE_SCHEMAS as Record<string, Schema<unknown>>)[
    kind
  ];
  if (!schema) return [other(`$: no response schema for kind "${kind}"`)];
  const errors: RawIssue[] = [];
  schema.check(value, '$', errors);
  return errors;
}

/** Messages (`$.path: problem`) for a response of the given kind; empty when it conforms. */
export function validateRaw(kind: string, value: unknown): string[] {
  return validateRawIssues(kind, value).map(issue => issue.message);
}
