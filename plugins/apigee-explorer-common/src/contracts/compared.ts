/**
 * The four hook points of the platform, in the spelling of the Apigee `FlowHook.flowHookPoint` field
 * (https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks).
 *
 * @public
 */
export const FLOW_HOOK_POINTS = [
  'PreProxyFlowHook',
  'PostProxyFlowHook',
  'PreTargetFlowHook',
  'PostTargetFlowHook',
] as const;

/**
 * The attributes the drift engine compares, per resource of an environment (API products: of the organisation, and
 * only behind `apigeeExplorer.drift.compareApiProducts`): the table of ADR 0004 section 5, the
 * single source for the contract (a test lists the schema's leaf properties against it) and for the engine
 * (LOT-018). Presence of the resource (its `identity`) is always compared; `attributes` are compared by exact match
 * when the document declares them, and an omitted attribute is not managed (never a deviation). Key value maps are
 * compared by name only (presence).
 *
 * @public
 */
export const DESIRED_STATE_COMPARED_RESOURCES = {
  proxy: {
    collection: 'proxies',
    identity: 'name',
    attributes: ['revision', 'serviceAccount'],
  },
  sharedFlow: {
    collection: 'sharedFlows',
    identity: 'name',
    attributes: ['revision', 'serviceAccount'],
  },
  targetServer: {
    collection: 'targetServers',
    identity: 'name',
    attributes: [
      'host',
      'port',
      'enabled',
      'protocol',
      'tls.enabled',
      'tls.clientAuthEnabled',
      'tls.ignoreValidationErrors',
      'tls.enforce',
      'tls.protocols',
      'tls.ciphers',
      'tls.keyStore',
      'tls.keyAlias',
      'tls.trustStore',
      'tls.commonName.value',
      'tls.commonName.wildcardMatch',
    ],
  },
  flowHook: {
    collection: 'flowHooks',
    identity: 'point',
    attributes: ['sharedFlow'],
  },
  keyValueMap: { collection: 'keyValueMaps', identity: 'name', attributes: [] },
  apiProduct: {
    collection: 'apiProducts',
    identity: 'name',
    attributes: [
      'displayName',
      'approvalType',
      'environments',
      'proxies',
      'quota.limit',
      'quota.interval',
      'quota.timeUnit',
    ],
  },
} as const satisfies Record<
  string,
  { collection: string; identity: string; attributes: readonly string[] }
>;

/**
 * Resource kinds a desired state can declare, the keys of {@link DESIRED_STATE_COMPARED_RESOURCES}.
 *
 * @public
 */
export type DesiredStateResourceType =
  keyof typeof DESIRED_STATE_COMPARED_RESOURCES;
