import {
  normalizeSnapshot,
  ObservedSnapshot,
  RawApiProxyRevision,
  RawDeploymentsList,
  RawFlowHook,
  RawOrganization,
  RawTargetServer,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import {
  ApigeeAuthError,
  ApigeeClientError,
  ApigeeNotFoundError,
  ApigeeRequestError,
  ApigeeTimeoutError,
} from './errors';
import type { RequestContext } from './http';
import { Pool } from './pool';
import type { ApiProductsListing, Reads } from './reads';
import type {
  CollectOptions,
  InventoryCollection,
  InventoryWarning,
} from './types';

/** What a collection run needs besides the reads. */
export interface CollectDeps {
  reads: Reads;
  now: () => Date;
  runTimeoutMs: number;
  concurrency: number;
}

type Deployments = NonNullable<RawDeploymentsList['deployments']>;

/** The part of the time limit of a run that the listing of the API products may take. */
const API_PRODUCTS_SHARE = 0.25;

function whyPartial({ failure, invalid }: ApiProductsListing): string {
  if (failure !== undefined) {
    const { name } = failure as Error;
    return failure instanceof ApigeeClientError
      ? `${name}: ${failure.message}`
      : name;
  }
  if (invalid.length) {
    return `${invalid.length} product(s) left out, the first one for ${invalid[0]}`;
  }
  return 'the listing was not finished';
}

/** The two reads made per proxy. */
type ProxyRead = 'revision metadata' | 'key value map names';

/** The outcome of a per-proxy read, tagged: what the payload holds never decides which outcome it is. */
type ProxyReadResult<T> =
  | { outcome: 'read'; value: T }
  | { outcome: 'vanished'; what: string }
  | { outcome: 'unreadable'; proxy: string; read: ProxyRead };

/** Names in the order of their first appearance, each once. */
const unique = <T>(items: T[]): T[] => [...new Set(items)];

/**
 * Reads one organisation (ADR 0003, decision 1 to 4 and 9) and normalises it with `normalizeSnapshot`.
 *
 * - Deployments: the organisation-level `deployments.list`, once for proxies and once with `sharedFlows=true`; the
 *   per-environment call replaces it when an answer carries a page token, which is undocumented and never followed.
 * - Reads are issued at most `concurrency` at a time, in an order that does not change the result: the lists of the
 *   snapshot follow `apis.list`, the configured environments and the order of the API's own lists.
 * - The first error that nothing here handles ends the run: no further request is started and the error is raised,
 *   so the caller keeps its previous snapshot. It does not end it: an environment the organisation does not have, a
 *   proxy that vanished between two reads, or a read of one environment that the API refuses or fails: that
 *   environment is left out, listed as not checked, and the snapshot is `partial`. When no environment can be read
 *   and one of them was refused or failed, the run fails.
 */
export async function collectInventory(
  deps: CollectDeps,
  organization: string,
  environmentsArg: string[] | 'all',
  options: CollectOptions = {},
): Promise<InventoryCollection> {
  const { reads } = deps;
  const startedAt = deps.now();
  const timeoutMs = options.timeoutMs ?? deps.runTimeoutMs;
  // Before the timer and the listener: an invalid concurrency must fail with nothing left armed.
  const pool = new Pool(deps.concurrency);

  // One signal for the run: its own time limit, and the caller's cancellation.
  const run = new AbortController();
  const timer = setTimeout(
    () => run.abort(new ApigeeTimeoutError('run', timeoutMs)),
    timeoutMs,
  );
  const onCallerAbort = () => run.abort(options.signal?.reason);
  if (options.signal?.aborted) onCallerAbort();
  options.signal?.addEventListener('abort', onCallerAbort, { once: true });

  let requests = 0;
  const ctx: RequestContext = {
    signal: run.signal,
    onAttempt: () => {
      requests++;
      options.onRequest?.();
    },
  };
  const warnings: InventoryWarning[] = [];
  const envErrors = new Map<string, ApigeeClientError>();
  /** What a 404 removed from the run, in no particular order until assembly. */
  const vanished: string[] = [];
  /** Proxies `apis.list` omitted, with the per-proxy reads that were refused (403). */
  const unreadable = new Map<string, Set<ProxyRead>>();

  /**
   * Whether `error` costs only the environment being read: the API refused, failed or did not answer. Not when the
   * run itself is over, nor when there are no credentials or an answer does not have the expected shape.
   */
  const local = (error: unknown): error is ApigeeClientError =>
    !run.signal.aborted &&
    (error instanceof ApigeeAuthError ||
      error instanceof ApigeeRequestError ||
      error instanceof ApigeeTimeoutError ||
      error instanceof ApigeeNotFoundError);
  const failed = (env: string, error: ApigeeClientError) => {
    if (!envErrors.has(env)) envErrors.set(env, error);
  };

  /** Runs a read in the pool; a failure of the environment is recorded and gives `undefined`. */
  const inEnvironment = <T>(
    env: string,
    read: () => Promise<T>,
  ): Promise<T | undefined> =>
    pool.run(async () => {
      try {
        return await read();
      } catch (error) {
        if (!local(error)) throw error;
        // A 404 that does not name the environment is something else.
        if (error instanceof ApigeeNotFoundError && error.environment !== env) {
          throw error;
        }
        failed(env, error);
        return undefined;
      }
    });

  /** Runs a read of one named item of an environment; a 404 on the item is a vanished resource. */
  const inEnvironmentItem = <T>(
    env: string,
    what: string,
    read: () => Promise<T>,
  ): Promise<T | undefined> =>
    pool.run(async () => {
      try {
        return await read();
      } catch (error) {
        if (error instanceof ApigeeNotFoundError) {
          vanished.push(what);
          return undefined;
        }
        if (!local(error)) throw error;
        failed(env, error);
        return undefined;
      }
    });

  try {
    const environments =
      environmentsArg === 'all'
        ? await pool.run(() => reads.environments(organization, ctx))
        : [...environmentsArg];
    const configured = new Set(environments);

    // Only when asked. Whatever goes wrong with them leaves the rest of the inventory whole, and the products
    // partial, under a time limit of their own. Only the end of the run ends this read with an error.
    const productsRead = options.apiProducts
      ? pool.run(async () => {
          const own = new AbortController();
          const limit = Math.ceil(timeoutMs * API_PRODUCTS_SHARE);
          const ownTimer = setTimeout(
            () => own.abort(new ApigeeTimeoutError('run', limit)),
            limit,
          );
          try {
            const listing = await reads.apiProducts(organization, {
              ...ctx,
              signal: AbortSignal.any([run.signal, own.signal]),
            });
            run.signal.throwIfAborted();
            return listing;
          } finally {
            clearTimeout(ownTimer);
          }
        })
      : undefined;
    // A failure of the run elsewhere must not leave this one unheard.
    productsRead?.catch(() => undefined);

    // Phase 1: the listings, and the deployments of the whole organisation.
    const [
      apisList,
      sharedFlowsList,
      organizationKeyValueMaps,
      proxyListing,
      flowListing,
    ] = await Promise.all([
      pool.run(() => reads.proxies(organization, ctx)),
      pool.run(() => reads.sharedFlows(organization, ctx)),
      pool.run(() => reads.keyValueMaps({ organization }, ctx)),
      pool.run(() => reads.deployments(organization, false, ctx)),
      pool.run(() => reads.deployments(organization, true, ctx)),
    ]);

    // Names of every deployment of the organisation, configured environment or not: a proxy deployed anywhere
    // and absent from `apis.list` shows that the inventory is incomplete (ADR 0003 section 9).
    let deployedAnywhere: string[] = (
      proxyListing.response.deployments ?? []
    ).map(d => d.apiProxy as string);
    // Likewise every environment a deployment names, configured or not: those the run does not read are said
    // "not checked" in the snapshot.
    const namedEnvironments = [
      ...(proxyListing.response.deployments ?? []),
      ...(flowListing.response.deployments ?? []),
    ].map(d => d.environment as string);
    const configuredOnly = (list: Deployments) =>
      list.filter(d => configured.has(d.environment as string));
    // A listing without a token is complete: its rows are kept. Only a kind whose listing carries a token is read
    // again, environment by environment (the documented fallback, ADR 0003, amendment 2026-11-30).
    let proxyDeployments: Deployments = configuredOnly(
      proxyListing.response.deployments ?? [],
    );
    let flowDeployments: Deployments = configuredOnly(
      flowListing.response.deployments ?? [],
    );
    const truncatedKinds = [
      ...(proxyListing.unfollowedPageToken ? [false] : []),
      ...(flowListing.unfollowedPageToken ? [true] : []),
    ];
    // coverage.truncated-listing (operator, 2026-12-14) for the proxy listing and coverage.truncated-shared-flow-listing
    // (operator, 2026-12-16) for the shared flow listings: a truncated listing of either kind, at organisation or
    // environment level, is never reported complete.
    const proxyListingTruncated = truncatedKinds.includes(false);
    const listingTruncated = truncatedKinds.length > 0;
    if (truncatedKinds.length) {
      // The list may be truncated and its token is not documented, so it is not followed.
      warnings.push({
        code: 'deployments-truncated',
        message: `organizations.deployments.list returned a page token for the ${truncatedKinds
          .map(shared => (shared ? 'shared flow' : 'API proxy'))
          .join(
            ' and the ',
          )} listing, which the reference does not document and the client does not follow: ${
          truncatedKinds.length === 1 ? 'that kind was' : 'both kinds were'
        } read environment by environment instead`,
      });
      const perEnvironment = await Promise.all(
        environments.flatMap(env =>
          truncatedKinds.map(async shared => ({
            env,
            shared,
            listing: await inEnvironment(env, () =>
              reads.environmentDeployments(organization, env, shared, ctx),
            ),
          })),
        ),
      );
      if (truncatedKinds.includes(false)) proxyDeployments = [];
      if (truncatedKinds.includes(true)) flowDeployments = [];
      for (const { env, shared, listing } of perEnvironment) {
        if (!listing) continue;
        if (listing.unfollowedPageToken) {
          warnings.push({
            code: 'deployments-truncated',
            message: `organizations.environments.deployments.list for environment "${env}"${
              shared ? ' (shared flows)' : ''
            } returned a page token, which is not followed: its deployments may be incomplete`,
          });
        }
        (shared ? flowDeployments : proxyDeployments).push(
          ...(listing.response.deployments ?? []),
        );
      }
      if (truncatedKinds.includes(false)) {
        // The truncated organisation-level page already named some proxies of every environment: keep them, and
        // add what the per-environment calls named. Replacing the first by the second would forget the others.
        deployedAnywhere = unique([
          ...deployedAnywhere,
          ...proxyDeployments.map(d => d.apiProxy as string),
        ]);
      }
    }
    // The proxies that can be read: those `apis.list` returned, then those only a deployment names.
    const listed = (apisList.proxies ?? []).map(p => p.name);
    const listedSet = new Set(listed);
    const deployedNames = unique(
      proxyDeployments.map(d => d.apiProxy as string),
    );
    const known = [
      ...listed,
      ...deployedNames.filter(n => !listedSet.has(n)).sort(),
    ];
    // One pass over the deployments: the revisions of each proxy, in the order they first appear.
    const revisionsOf = new Map<string, string[]>();
    for (const d of proxyDeployments) {
      const revisionList = revisionsOf.get(d.apiProxy as string) ?? [];
      if (!revisionList.includes(d.revision as string)) {
        revisionList.push(d.revision as string);
      }
      revisionsOf.set(d.apiProxy as string, revisionList);
    }
    const revisions = known.flatMap(proxy =>
      (revisionsOf.get(proxy) ?? []).map(revision => ({ proxy, revision })),
    );

    // Phase 2: everything that depends only on the names found so far.
    const [revisionResults, proxyKvmResults, environmentResults] =
      await Promise.all([
        Promise.all(
          revisions.map(({ proxy, revision }) =>
            pool.run(
              async (): Promise<ProxyReadResult<RawApiProxyRevision>> => {
                const cached = options.revisionCache?.get(proxy, revision);
                if (cached) return { outcome: 'read', value: cached };
                try {
                  const value = await reads.revision(
                    organization,
                    proxy,
                    revision,
                    ctx,
                  );
                  options.revisionCache?.add(value);
                  return { outcome: 'read', value };
                } catch (error) {
                  if (
                    error instanceof ApigeeNotFoundError &&
                    error.proxy === proxy
                  ) {
                    return {
                      outcome: 'vanished',
                      what: `revision ${revision} of API proxy "${proxy}"`,
                    };
                  }
                  // Unverified (#77, LOT-027): whether a proxy that `apis.list` omitted can be read at all.
                  if (
                    error instanceof ApigeeAuthError &&
                    error.status === 403 &&
                    !listedSet.has(proxy)
                  ) {
                    return {
                      outcome: 'unreadable',
                      proxy,
                      read: 'revision metadata',
                    };
                  }
                  throw error;
                }
              },
            ),
          ),
        ),
        Promise.all(
          known.map(proxy =>
            pool.run(async (): Promise<ProxyReadResult<string[]>> => {
              try {
                return {
                  outcome: 'read',
                  value: await reads.keyValueMaps({ organization, proxy }, ctx),
                };
              } catch (error) {
                if (
                  error instanceof ApigeeNotFoundError &&
                  error.proxy === proxy
                ) {
                  return {
                    outcome: 'vanished',
                    what: `key value maps of API proxy "${proxy}"`,
                  };
                }
                if (
                  error instanceof ApigeeAuthError &&
                  error.status === 403 &&
                  !listedSet.has(proxy)
                ) {
                  return {
                    outcome: 'unreadable',
                    proxy,
                    read: 'key value map names',
                  };
                }
                throw error;
              }
            }),
          ),
        ),
        Promise.all(
          environments.map(async env => ({
            env,
            targetServerNames: await inEnvironment(env, () =>
              reads.targetServerNames(organization, env, ctx),
            ),
            hookPoints: await inEnvironment(env, () =>
              reads.flowHookPoints(organization, env, ctx),
            ),
            keyValueMaps: await inEnvironment(env, () =>
              reads.keyValueMaps({ organization, environment: env }, ctx),
            ),
          })),
        ),
      ]);

    // Phase 3: the target servers and the flow hooks that those lists name.
    const environmentResources = await Promise.all(
      environmentResults
        .filter(e => !envErrors.has(e.env))
        .map(async e => {
          const targetServers = await Promise.all(
            (e.targetServerNames ?? []).map(name =>
              inEnvironmentItem(
                e.env,
                `target server "${name}" of environment "${e.env}"`,
                () => reads.targetServer(organization, e.env, name, ctx),
              ),
            ),
          );
          const flowHooks = await Promise.all(
            (e.hookPoints ?? []).map(point =>
              inEnvironmentItem(
                e.env,
                `flow hook ${point} of environment "${e.env}"`,
                () => reads.flowHook(organization, e.env, point, ctx),
              ),
            ),
          );
          return { e, targetServers, flowHooks };
        }),
    );

    // Refused or failed, as opposed to absent from the organisation (404).
    const unread = environments.filter(env => {
      const error = envErrors.get(env);
      return error !== undefined && !(error instanceof ApigeeNotFoundError);
    });
    // Nothing of any environment is an empty inventory, not a partial one: the run fails.
    if (unread.length && environments.every(env => envErrors.has(env))) {
      throw envErrors.get(unread[0]);
    }

    // Assembly, in the order of the lists above: the result does not depend on which read finished first.
    for (const result of [...revisionResults, ...proxyKvmResults]) {
      if (result.outcome === 'vanished') vanished.push(result.what);
      if (result.outcome === 'unreadable') {
        const refused = unreadable.get(result.proxy) ?? new Set<ProxyRead>();
        refused.add(result.read);
        unreadable.set(result.proxy, refused);
      }
    }
    for (const what of vanished.sort()) {
      warnings.push({
        code: 'resource-vanished',
        message: `The ${what} was listed and then answered 404: it is left out of this snapshot`,
      });
    }
    for (const proxy of [...unreadable.keys()].sort()) {
      const refused = [...(unreadable.get(proxy) as Set<ProxyRead>)].sort();
      warnings.push({
        code: 'proxy-unreadable',
        message: `API proxy "${proxy}" is not returned by apis.list and the identity was refused (403) on the read of its ${refused.join(
          ' and of its ',
        )}: that read is skipped, and the deployments of the proxy and every read that succeeded are kept. Grant the plugin's read-only role at organization or project level, never per Space (docs/iam-permissions.md).`,
      });
    }
    const proxyKeyValueMaps: Record<string, string[]> = {};
    known.forEach((proxy, i) => {
      const result = proxyKvmResults[i];
      if (result.outcome === 'read') proxyKeyValueMaps[proxy] = result.value;
    });

    const products = await productsRead;
    if (products && !products.complete) {
      warnings.push({
        code: 'api-products-partial',
        message: `The API products are partial (${
          products.items.length
        } read): ${whyPartial(products)}`,
      });
    }

    const raw: RawOrganization = {
      organization,
      ...(products
        ? {
            apiProducts: {
              response: { apiProduct: products.items },
              complete: products.complete,
            },
          }
        : {}),
      apisList,
      sharedFlowsList,
      deploymentsList: { deployments: proxyDeployments },
      sharedFlowDeploymentsList: { deployments: flowDeployments },
      revisions: revisionResults.flatMap(r =>
        r.outcome === 'read' ? [r.value] : [],
      ),
      organizationKeyValueMaps,
      proxyKeyValueMaps,
      environments: environmentResources
        .filter(({ e }) => !envErrors.has(e.env))
        .map(({ e, targetServers, flowHooks }) => ({
          environment: e.env,
          targetServers: targetServers.filter(
            (t): t is RawTargetServer => t !== undefined,
          ),
          flowHooks: flowHooks.filter((h): h is RawFlowHook => h !== undefined),
          keyValueMaps: e.keyValueMaps ?? [],
        })),
    };

    // ADR 0003 section 9: a proxy that a deployment or another source names and `apis.list` did not return.
    const normalised = normalizeSnapshot(raw, startedAt.toISOString());
    // An environment that could not be read says nothing: not even the deployments the organisation listing named.
    const unreadSet = new Set(unread);
    const base = {
      ...normalised,
      deployments: normalised.deployments.filter(
        d => !unreadSet.has(d.environment),
      ),
    };
    const unlisted = unique([
      ...base.unlisted,
      ...deployedAnywhere.filter(n => !listedSet.has(n)),
      ...(options.alsoNamedProxies ?? []).filter(n => !listedSet.has(n)),
    ]).sort();
    const readEnvironments = new Set(base.environments.map(e => e.environment));
    const notChecked = unique([
      ...(base.notCheckedEnvironments ?? []),
      ...namedEnvironments.filter(n => n && !readEnvironments.has(n)),
      ...unread,
    ]).sort();
    const notCheckedDeployments = unique(
      (proxyListing.response.deployments ?? [])
        .filter(d => !readEnvironments.has(d.environment as string))
        .map(d => `${d.environment}\n${d.apiProxy}`),
    )
      .sort()
      .map(key => {
        const [environment, name] = key.split('\n');
        return { name, environment };
      });
    const snapshot: ObservedSnapshot = {
      ...base,
      // Written even when empty: its absence marks an inventory of an earlier release.
      notCheckedDeployments,
      ...(notChecked.length ? { notCheckedEnvironments: notChecked } : {}),
      unlisted,
      coverage:
        unlisted.length || listingTruncated || unread.length
          ? 'partial'
          : 'complete',
    };
    if (!unlisted.length && listingTruncated) {
      const flowsTruncated = truncatedKinds.includes(true);
      const kinds = [
        ...(proxyListingTruncated ? ['API proxy'] : []),
        ...(flowsTruncated ? ['shared flow'] : []),
      ];
      warnings.unshift({
        code: 'inventory-partial',
        message: `The inventory is partial: the organization-level ${kinds.join(
          ' and ',
        )} deployment listing${
          kinds.length > 1 ? 's were' : ' was'
        } truncated and read only for the configured environments, so ${
          proxyListingTruncated
            ? 'a proxy deployed only in another environment, and absent from apis.list'
            : ''
        }${proxyListingTruncated && flowsTruncated ? ', or ' : ''}${
          flowsTruncated
            ? 'a shared flow deployed only in another environment'
            : ''
        }, may be missing (ADR 0003, section 9${
          proxyListingTruncated ? ' and decision 2' : ''
        }).`,
      });
    }
    if (unlisted.length) {
      warnings.unshift({
        code: 'inventory-partial',
        message: `The inventory is partial: ${unlisted.length} API proxy name${
          unlisted.length === 1 ? ' is' : 's are'
        } named by a deployment or by another source and not returned by apis.list (${unlisted
          .slice(0, 10)
          .join(', ')}${
          unlisted.length > 10 ? ', ...' : ''
        }). Grant the plugin's read-only role at organization or project level, never per Space (docs/iam-permissions.md).`,
      });
    }

    return {
      snapshot,
      warnings,
      environmentErrors: environments
        .filter(env => envErrors.has(env))
        .map(environment => ({
          environment,
          error: envErrors.get(environment) as ApigeeClientError,
        })),
      requests,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
    // Nothing of this run may go on once it has returned or failed.
    run.abort();
  }
}
