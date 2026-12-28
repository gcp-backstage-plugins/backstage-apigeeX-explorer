// The read-only Apigee Management API client (LOT-007, ADR 0003). Internal to the backend package: the collectors of
// LOT-008 import it from here; it is not part of the package's public entry.
export { createApigeeInventoryClient, resolveClientOptions } from './client';
export type { ApigeeClientOptions, ResolvedClientOptions } from './client';
export { createAdcTokenProvider, APIGEE_OAUTH_SCOPE } from './auth';
export type { AccessTokenProvider, AccessTokenSource } from './auth';
export { createApigeeUsageSource } from './analytics';
export {
  createSimulatedUsageSource,
  SIMULATED_NOTICE,
} from './analyticsSimulator';
export type {
  SimulatedDay,
  SimulatedFaults,
  SimulatedTraffic,
} from './analyticsSimulator';
export type {
  ApigeeUsageSourceOptions,
  UsageRead,
  UsageSource,
} from './analytics';
export {
  ADC_DOCS_URL,
  AnalyticsUnavailable,
  ApigeeAuthError,
  ApigeeClientError,
  ApigeeCredentialsError,
  ApigeeNotFoundError,
  ApigeeReadOnlyViolation,
  ApigeeRequestError,
  ApigeeResponseError,
  ApigeeTimeoutError,
} from './errors';
export type { ApigeeLogger } from './http';
export type { ApigeeTransport } from './transport';
export type {
  ApigeeInventoryClient,
  CollectOptions,
  DeploymentsListing,
  InventoryCollection,
  InventoryWarning,
  InventoryWarningCode,
  KeyValueMapScope,
  ReadOptions,
} from './types';
