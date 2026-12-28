/**
 * The catalog annotations the plugin reads (ADR 0005 section 2). Product constants; making the proxy-name key a
 * setting is issue #70.
 *
 * @public
 */
export const APIGEE_ANNOTATIONS = {
  organization: 'apigee.googleapis.com/organization',
  space: 'apigee.googleapis.com/space',
  proxyName: 'apigee.googleapis.com/proxy-name',
  lifecycleException: 'apigee.googleapis.com/lifecycle-exception',
} as const;
