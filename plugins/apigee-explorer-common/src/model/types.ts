/**
 * Normalised domain model: what the collectors (ADR 0003) store and the engines (ADR 0004) read. These are the
 * plugin's own types, not Apigee's: the raw responses and their shapes are in `rawSchemas.ts`. Timestamps are RFC 3339
 * strings, dates are `YYYY-MM-DD` (UTC). A field the API may omit is optional here too, so that "not provided" stays
 * distinguishable from a value (ADR 0004 section 5: no default-value equivalence).
 */

/** Whether the observed list is complete (ADR 0003 section 9). */
export type SnapshotCoverage = 'complete' | 'partial';

/** An API proxy as listed by `organizations.apis.list`. */
export interface ProxyInfo {
  name: string;
  revisions: string[];
  latestRevisionId?: string;
  createdAt?: string;
  lastModifiedAt?: string;
  /** Native Apigee Space id, when the response carries one (ADR 0005). */
  space?: string;
}

/** A shared flow as listed by `organizations.sharedflows.list`. */
export type SharedFlowInfo = ProxyInfo;

/** One deployment of an API proxy or of a shared flow in an environment. */
export interface Deployment {
  /** Told apart by which call returned the item (`sharedFlows=true`), ADR 0003 measurement M1. */
  kind: 'proxy' | 'sharedFlow';
  name: string;
  environment: string;
  revision: string;
  /**
   * `Deployment.serviceAccount` as returned, `projects/-/serviceAccounts/{email}`. Absent when the response has none:
   * whether the deployment then has no service account or the listing omits it is not documented.
   */
  serviceAccount?: string;
  /** Absent when the API did not return it: the age of the deployment is then unknown (never assume 1970). */
  deployStartTime?: string;
}

/** Metadata of one proxy revision; each list is absent when the API did not fill it (ADR 0003, Consequences). */
export interface ProxyRevisionInfo {
  proxy: string;
  revision: string;
  basepaths?: string[];
  sharedFlows?: string[];
  targetServers?: string[];
}

/** TLS attributes of a target server (`TlsInfo`), exactly the ones ADR 0004 section 5 compares. */
export interface TlsInfo {
  enabled?: boolean;
  clientAuthEnabled?: boolean;
  keyStore?: string;
  keyAlias?: string;
  trustStore?: string;
  ignoreValidationErrors?: boolean;
  protocols?: string[];
  ciphers?: string[];
  commonName?: { value?: string; wildcardMatch?: boolean };
  enforce?: boolean;
}

/** A target server of an environment. */
export interface TargetServer {
  name: string;
  host: string;
  port: number;
  enabled?: boolean;
  protocol?: string;
  tls?: TlsInfo;
}

export type FlowHookPoint =
  | 'PreProxyFlowHook'
  | 'PostProxyFlowHook'
  | 'PreTargetFlowHook'
  | 'PostTargetFlowHook';

/** A flow hook point and the shared flow attached to it, if any (`continueOnError` is not compared, ADR 0004). */
export interface FlowHook {
  hookPoint: FlowHookPoint;
  sharedFlow?: string;
}

/** What one environment holds besides deployments. */
export interface EnvironmentResources {
  environment: string;
  targetServers: TargetServer[];
  flowHooks: FlowHook[];
  /** Key value map names only, never entries (ADR 0003 section 1). */
  keyValueMaps: string[];
}

/**
 * An API product, the fields drift compares. Read with `apiproducts.list?expand=true`: a list the response omits is
 * empty (protobuf JSON mapping), a value it omits is absent.
 */
export interface ApiProductInfo {
  name: string;
  displayName?: string;
  approvalType?: string;
  environments: string[];
  proxies: string[];
  /** Set when the product has an operation group of any kind; its content is not kept. */
  operationGroups?: boolean;
  quota?: { limit?: string; interval?: string; timeUnit?: string };
}

/** The observed state of one organisation at `collectedAt`. */
export interface ObservedSnapshot {
  organization: string;
  collectedAt: string;
  coverage: SnapshotCoverage;
  /**
   * Proxies named by a deployment but absent from `apis.list`. Non-empty implies `coverage: partial`; the converse
   * does not hold: a truncated proxy or shared flow deployment listing makes the snapshot `partial` with this list empty
   * (ADR 0003 section 9).
   */
  unlisted: string[];
  /**
   * Environments the collection knows to exist and did not read: a deployment names them and they are not configured,
   * or they answered 404. Part of the completeness of the snapshot: nothing may be concluded about them. Absent when
   * there is none.
   */
  notCheckedEnvironments?: string[];
  /**
   * The proxies the organisation listing names in an environment that was not read (not configured, refused or
   * failed): nothing is known of them there. Absent when there is none, and in a snapshot of an earlier release.
   */
  notCheckedDeployments?: Array<{ name: string; environment: string }>;
  proxies: ProxyInfo[];
  sharedFlows: SharedFlowInfo[];
  deployments: Deployment[];
  revisionInfo: ProxyRevisionInfo[];
  organizationKeyValueMaps: string[];
  proxyKeyValueMaps: Array<{ proxy: string; name: string }>;
  environments: EnvironmentResources[];
  /**
   * Present only when API products were asked for (`apigeeExplorer.drift.compareApiProducts`). `partial` when the read
   * was refused or truncated; it says nothing about the coverage of the rest of the snapshot.
   */
  apiProducts?: { coverage: SnapshotCoverage; items: ApiProductInfo[] };
}

/** Requests and errors of one UTC day. */
export interface UsageDay {
  date: string;
  requests: number;
  errors: number;
  /** The day was not over when it was read. */
  partial?: boolean;
}

/** Daily usage of one proxy in one environment, newest day first; a day with no bucket is absent. */
export interface UsageSeries {
  environment: string;
  proxy: string;
  days: UsageDay[];
}
