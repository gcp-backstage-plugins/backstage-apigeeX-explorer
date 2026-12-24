import { APIGEE_EXPLORER_CONFIG_DEFAULTS } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { AccessTokenProvider, createAdcTokenProvider } from './auth';
import { collectInventory } from './collect';
import { ApigeeHttp, ApigeeLogger } from './http';
import { Clock, RateLimiter, systemClock } from './rateLimiter';
import { createReads } from './reads';
import { ApigeeTransport, fetchTransport } from './transport';
import type { ApigeeInventoryClient, ReadOptions } from './types';

/** Settings of the client. Every one has a neutral default, those of the LOT-006 configuration where there is one. */
export interface ApigeeClientOptions {
  /** `apigeeExplorer.apigee.baseUrl`; default: the documented endpoint. */
  baseUrl?: string;
  /** `apigeeExplorer.apigee.rateLimits.managementPerMinute`; default 600. */
  managementPerMinute?: number;
  /** Default: Application Default Credentials (ADR 0003 section 2). */
  tokenProvider?: AccessTokenProvider;
  /** Default: the global `fetch`. Tests inject one that serves the recorded fixtures. */
  transport?: ApigeeTransport;
  logger?: ApigeeLogger;
  clock?: Clock;
  /** Uniform in [0, 1), the jitter of the backoff. */
  random?: () => number;
  /** The instant a run started, for `collectedAt`. */
  now?: () => Date;
  /** Per request, retries not included; default 30 s. */
  requestTimeoutMs?: number;
  /** Attempts per request, the first included; default 3 (ADR 0003 section 4). */
  maxAttempts?: number;
  /** Per collection run; default the configured inventory timeout (10 minutes). */
  runTimeoutMs?: number;
  /** Reads in flight at once during a collection; default 4. */
  concurrency?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

/** The numeric and textual settings of a client once the defaults are applied. */
export interface ResolvedClientOptions {
  baseUrl: string;
  managementPerMinute: number;
  requestTimeoutMs: number;
  maxAttempts: number;
  runTimeoutMs: number;
  concurrency: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
}

/** Applies the defaults: the LOT-006 ones for the endpoint, the limit and the run timeout, technical ones for the rest. */
export function resolveClientOptions(
  options: ApigeeClientOptions,
): ResolvedClientOptions {
  const defaults = APIGEE_EXPLORER_CONFIG_DEFAULTS;
  return {
    baseUrl: options.baseUrl ?? defaults.apigee.baseUrl,
    managementPerMinute:
      options.managementPerMinute ??
      defaults.apigee.rateLimits.managementPerMinute,
    requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    maxAttempts: options.maxAttempts ?? 3,
    runTimeoutMs:
      options.runTimeoutMs ??
      defaults.schedules.inventory.timeoutMinutes * 60_000,
    // 4 in flight: well under the 10 queries per second of the list operations of Spaces (ADR 0003), at the
    // 100 to 600 ms per call that was measured (M1).
    concurrency: options.concurrency ?? 4,
    backoffBaseMs: options.backoffBaseMs ?? 500,
    backoffMaxMs: options.backoffMaxMs ?? 8_000,
  };
}

/**
 * Creates the read-only Apigee client. It authenticates with Application Default Credentials, spends at most the
 * configured Management limit per minute, and can only issue the allow-listed `GET` requests of `requests.ts`.
 * Creating it touches nothing: the credentials and the network are used by the first read.
 */
export function createApigeeInventoryClient(
  options: ApigeeClientOptions = {},
): ApigeeInventoryClient {
  const resolved = resolveClientOptions(options);
  const clock = options.clock ?? systemClock;
  const http = new ApigeeHttp({
    baseUrl: resolved.baseUrl,
    transport: options.transport ?? fetchTransport,
    tokenProvider: options.tokenProvider ?? createAdcTokenProvider(),
    // One limiter for the client: every run and every read spends the same quota.
    limiter: new RateLimiter(resolved.managementPerMinute, clock),
    clock,
    random: options.random ?? Math.random,
    logger: options.logger,
    requestTimeoutMs: resolved.requestTimeoutMs,
    maxAttempts: resolved.maxAttempts,
    backoffBaseMs: resolved.backoffBaseMs,
    backoffMaxMs: resolved.backoffMaxMs,
  });
  const reads = createReads(http);
  const context = (read?: ReadOptions) => ({ signal: read?.signal });

  return {
    listEnvironments: (org, o) => reads.environments(org, context(o)),
    listProxies: (org, o) => reads.proxies(org, context(o)),
    listSharedFlows: (org, o) => reads.sharedFlows(org, context(o)),
    getProxyRevision: (org, proxy, revision, o) =>
      reads.revision(org, proxy, revision, context(o)),
    listDeployments: (org, sharedFlows, o) =>
      reads.deployments(org, sharedFlows, context(o)),
    listEnvironmentDeployments: (org, env, sharedFlows, o) =>
      reads.environmentDeployments(org, env, sharedFlows, context(o)),
    listTargetServerNames: (org, env, o) =>
      reads.targetServerNames(org, env, context(o)),
    getTargetServer: (org, env, name, o) =>
      reads.targetServer(org, env, name, context(o)),
    listFlowHookPoints: (org, env, o) =>
      reads.flowHookPoints(org, env, context(o)),
    getFlowHook: (org, env, point, o) =>
      reads.flowHook(org, env, point, context(o)),
    listKeyValueMaps: (scope, o) => reads.keyValueMaps(scope, context(o)),
    collectInventory: (org, environments, o) =>
      collectInventory(
        {
          reads,
          now: options.now ?? (() => new Date()),
          runTimeoutMs: resolved.runTimeoutMs,
          concurrency: resolved.concurrency,
        },
        org,
        environments,
        o,
      ),
  };
}
