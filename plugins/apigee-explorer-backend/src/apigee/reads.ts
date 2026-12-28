import {
  RawApiProxyRevision,
  RawApiProductsList,
  RawApisList,
  RawFlowHook,
  RawSharedFlowsList,
  RawStats,
  RawIssue,
  RawTargetServer,
  validateRawIssues,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { raceAbort } from './abort';
import { ApigeeResponseError } from './errors';
import type { ApigeeHttp, RequestContext } from './http';
import {
  API_PRODUCTS_PAGE,
  apigeeRequest,
  ApigeeRequest,
  responseKindOf,
} from './requests';
import type { DeploymentsListing, KeyValueMapScope } from './types';

/** The bound of the product listing: twenty full pages, and the call that confirms the end. */
export const MAX_API_PRODUCT_PAGES = 20;

/**
 * Unknown fields, and string values of an enum the reference lists, are tolerated: a later API release may add either
 * (ADR 0002 section 5 applies the same tolerance to the plugin's own documents). What the plugin reads must still
 * have the documented type (an object, an array, a number or null where an enum string is documented is an error),
 * and a missing required field is an error. The validator says which issue is which (`code`).
 */
const TOLERATED: ReadonlyArray<RawIssue['code']> = [
  'unknown-field',
  'not-in-enum',
];

type Product = NonNullable<RawApiProductsList['apiProduct']>[number];

export interface ApiProductsListing {
  items: Product[];
  /** False when a product was left out, the listing was not finished or a read failed. */
  complete: boolean;
  /** One per product left out, naming the field, never its value. */
  invalid: string[];
  failure?: unknown;
}

/** The fields the normaliser reads: no other one is a reason to refuse a product. */
const USED_PRODUCT_FIELDS = [
  'name',
  'displayName',
  'approvalType',
  'environments',
  'proxies',
  'quota',
  'quotaInterval',
  'quotaTimeUnit',
  'operationGroup',
  'graphqlOperationGroup',
  'grpcOperationGroup',
  'llmOperationGroup',
  'payloadOperationGroup',
] as const;

function productPage(body: unknown): unknown[] {
  const isObject =
    typeof body === 'object' && body !== null && !Array.isArray(body);
  const list = isObject
    ? (body as { apiProduct?: unknown }).apiProduct ?? []
    : undefined;
  if (!Array.isArray(list)) {
    throw new ApigeeResponseError('organizations.apiproducts.list', [
      isObject ? '$.apiProduct: expected an array' : '$: expected an object',
    ]);
  }
  return list;
}

function usedFieldsOf(raw: unknown): {
  name?: string;
  product?: Product;
  issue?: string;
} {
  const all = (raw ?? {}) as Record<string, unknown>;
  const used = Object.fromEntries(
    USED_PRODUCT_FIELDS.filter(f => all[f] !== undefined).map(f => [f, all[f]]),
  );
  const name = typeof all.name === 'string' ? all.name : undefined;
  const [issue] = validateRawIssues('apiproducts.list', { apiProduct: [used] })
    .filter(i => !TOLERATED.includes(i.code))
    .map(i => i.message);
  return issue ? { name, issue } : { name, product: used as Product };
}

/** Checks the shape of an answer with the strict schemas of the fixtures (`rawSchemas.ts`), minus the tolerated. */
function checkShape(request: ApigeeRequest, body: unknown): void {
  const issues = validateRawIssues(responseKindOf(request.method), body)
    .filter(issue => !TOLERATED.includes(issue.code))
    .map(issue => issue.message);
  if (issues.length) {
    throw new ApigeeResponseError(request.method, issues.slice(0, 10));
  }
}

/** True when a `deployments.list` answer carries a non-empty `nextPageToken` (an empty one ends a listing). */
function hasPageToken(body: unknown): boolean {
  const token = (body as { nextPageToken?: unknown } | null)?.nextPageToken;
  return typeof token === 'string' && token !== '';
}

/**
 * The reads of the client, each with the context of its run. Every one sends one allow-listed request, validates the
 * answer and returns it typed; nothing here knows what a collection is.
 */
export function createReads(http: ApigeeHttp) {
  const read = async <T>(
    request: ApigeeRequest,
    context: RequestContext,
  ): Promise<T> => {
    const body = await http.getJson(request, context);
    checkShape(request, body);
    return body as T;
  };

  const deployments = async (
    request: ApigeeRequest,
    context: RequestContext,
  ): Promise<DeploymentsListing> => {
    const response = await read<DeploymentsListing['response']>(
      request,
      context,
    );
    // The identity of a deployment is these three fields; an item without one cannot be placed in the matrix.
    const issues: string[] = [];
    (response.deployments ?? []).forEach((d, i) => {
      for (const field of ['apiProxy', 'revision', 'environment'] as const) {
        if (d[field] === undefined) {
          issues.push(
            `$.deployments[${i}].${field}: required field is missing`,
          );
        }
      }
    });
    if (issues.length) {
      throw new ApigeeResponseError(request.method, issues.slice(0, 10));
    }
    return { response, unfollowedPageToken: hasPageToken(response) };
  };

  /**
   * Every API product, page by page. A short page is confirmed by one more call, from its last name: the reference
   * does not say that it is the last one. A failure keeps what was read and is returned, never thrown.
   */
  const apiProducts = async (
    organization: string,
    context: RequestContext,
  ): Promise<ApiProductsListing> => {
    const items: Product[] = [];
    const invalid: string[] = [];
    const seen = new Set<string>();
    let startKey: string | undefined;
    let complete = false;
    try {
      for (let call = 0; call <= MAX_API_PRODUCT_PAGES; call++) {
        // Raced here too: the limit holds whatever the transport does with the signal.
        const answered = productPage(
          await raceAbort(
            http.getJson(
              apigeeRequest.apiProductsList(organization, startKey),
              context,
            ),
            context.signal,
          ),
        );
        let added = 0;
        let last: string | undefined;
        for (const raw of answered) {
          const { name, product, issue } = usedFieldsOf(raw);
          if (name !== undefined) {
            last = name;
            // The page that starts at `startKey` repeats it.
            if (seen.has(name)) continue;
            seen.add(name);
            added++;
          }
          if (product) items.push(product);
          else invalid.push(issue!);
        }
        // Nothing new: the end after a short page, a listing that does not advance after a full one.
        if (!added || last === undefined) {
          complete = answered.length < API_PRODUCTS_PAGE;
          break;
        }
        startKey = last;
      }
    } catch (failure) {
      return { items, complete: false, invalid, failure };
    }
    return { items, complete: complete && !invalid.length, invalid };
  };

  return {
    apiProducts,
    proxyStats: (
      org: string,
      env: string,
      timeRange: string,
      offset: number,
      ctx: RequestContext,
      limit?: number,
    ) =>
      read<RawStats>(
        apigeeRequest.proxyStats(org, env, timeRange, offset, limit),
        ctx,
      ),

    environmentStats: (
      org: string,
      env: string,
      timeRange: string,
      ctx: RequestContext,
    ) =>
      read<RawStats>(apigeeRequest.environmentStats(org, env, timeRange), ctx),

    environments: (org: string, ctx: RequestContext) =>
      read<string[]>(apigeeRequest.environmentsList(org), ctx),

    proxies: (org: string, ctx: RequestContext) =>
      read<RawApisList>(apigeeRequest.apisList(org), ctx),

    sharedFlows: (org: string, ctx: RequestContext) =>
      read<RawSharedFlowsList>(apigeeRequest.sharedFlowsList(org), ctx),

    /**
     * `ApiProxyRevision` is the documented content, but the method's response type is a generic HTTP body and which
     * fields are filled is unverified (fixtures/README.md, "Unverified" 2): the identity the answer omits is taken
     * from the request.
     */
    revision: async (
      org: string,
      proxy: string,
      revision: string,
      ctx: RequestContext,
    ): Promise<RawApiProxyRevision> => {
      const body = await read<RawApiProxyRevision>(
        apigeeRequest.revisionGet(org, proxy, revision),
        ctx,
      );
      return {
        ...body,
        name: body.name ?? proxy,
        revision: body.revision ?? revision,
      };
    },

    deployments: (org: string, sharedFlows: boolean, ctx: RequestContext) =>
      deployments(apigeeRequest.deploymentsList(org, sharedFlows), ctx),

    environmentDeployments: (
      org: string,
      env: string,
      sharedFlows: boolean,
      ctx: RequestContext,
    ) =>
      deployments(
        apigeeRequest.environmentDeploymentsList(org, env, sharedFlows),
        ctx,
      ),

    targetServerNames: (org: string, env: string, ctx: RequestContext) =>
      read<string[]>(apigeeRequest.targetServersList(org, env), ctx),

    targetServer: (
      org: string,
      env: string,
      name: string,
      ctx: RequestContext,
    ) =>
      read<RawTargetServer>(apigeeRequest.targetServerGet(org, env, name), ctx),

    flowHookPoints: (org: string, env: string, ctx: RequestContext) =>
      read<string[]>(apigeeRequest.flowHooksList(org, env), ctx),

    /** The hook point the answer omits is taken from the request: a hook is identified by its point. */
    flowHook: async (
      org: string,
      env: string,
      point: string,
      ctx: RequestContext,
    ): Promise<RawFlowHook> => {
      const body = await read<RawFlowHook>(
        apigeeRequest.flowHookGet(org, env, point),
        ctx,
      );
      return { ...body, flowHookPoint: body.flowHookPoint ?? point };
    },

    keyValueMaps: (scope: KeyValueMapScope, ctx: RequestContext) => {
      let request = apigeeRequest.organizationKeyValueMapsList(
        scope.organization,
      );
      if ('environment' in scope) {
        request = apigeeRequest.environmentKeyValueMapsList(
          scope.organization,
          scope.environment,
        );
      }
      if ('proxy' in scope) {
        request = apigeeRequest.proxyKeyValueMapsList(
          scope.organization,
          scope.proxy,
        );
      }
      return read<string[]>(request, ctx);
    },
  };
}

export type Reads = ReturnType<typeof createReads>;
