/**
 * Client of the read API of the backend (`/api/apigee-explorer/v1`), through the discovery and the authenticated fetch
 * of the host application. The answers are typed with the contracts of `-common`. An error carries the code and details
 * of the envelope `{ error: { code, message, details? } }`, `HTTP_<status>` without one, `NETWORK` without an answer,
 * or `INVALID_ANSWER` for a success that cannot be read.
 */
import {
  createApiRef,
  DiscoveryApi,
  FetchApi,
} from '@backstage/core-plugin-api';
import {
  APIGEE_EXPLORER_PLUGIN_ID,
  DriftUnplacedResponse,
  ProxyResponse,
  RefreshAccepted,
  RefreshRun,
  RefreshScope,
  SpaceDriftResponse,
  SpaceMatrixResponse,
  SpacesResponse,
  StatusResponse,
  UsageResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

/** @public */
export interface ApigeeListQuery {
  organization?: string;
  limit?: number;
  offset?: number;
}

/** @public */
export interface ApigeeExplorerApi {
  getStatus(): Promise<StatusResponse>;
  listSpaces(query: ApigeeListQuery): Promise<SpacesResponse>;
  getSpaceMatrix(
    spaceId: string,
    query: ApigeeListQuery,
  ): Promise<SpaceMatrixResponse>;
  getSpaceDrift(
    spaceId: string,
    query: ApigeeListQuery,
  ): Promise<SpaceDriftResponse>;
  getUnplacedDrift(query: ApigeeListQuery): Promise<DriftUnplacedResponse>;
  getProxy(name: string, query: ApigeeListQuery): Promise<ProxyResponse>;
  /** The traffic of the proxies of a Space and what the dormancy rules say of it. */
  getSpaceUsage(
    spaceId: string,
    query: ApigeeListQuery,
  ): Promise<UsageResponse>;
  getProxyUsage(name: string, query: ApigeeListQuery): Promise<UsageResponse>;
  /** Asks the backend to read a source again; the request carries no data. */
  requestRefresh(scope: RefreshScope): Promise<RefreshAccepted>;
  getRefreshRun(id: string): Promise<RefreshRun>;
}

/** @public */
export const apigeeExplorerApiRef = createApiRef<ApigeeExplorerApi>({
  id: 'plugin.apigee-explorer.api',
});

/** An error of the API. @public */
export class ApigeeApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApigeeApiError';
  }
}

function search(query: ApigeeListQuery): string {
  const params = new URLSearchParams();
  for (const key of ['organization', 'limit', 'offset'] as const) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** @public */
export class ApigeeExplorerClient implements ApigeeExplorerApi {
  constructor(
    private readonly deps: { discoveryApi: DiscoveryApi; fetchApi: FetchApi },
  ) {}

  getStatus() {
    return this.get<StatusResponse>('/v1/status');
  }

  listSpaces(query: ApigeeListQuery) {
    return this.get<SpacesResponse>(`/v1/spaces${search(query)}`);
  }

  getSpaceMatrix(spaceId: string, query: ApigeeListQuery) {
    return this.get<SpaceMatrixResponse>(
      `/v1/spaces/${encodeURIComponent(spaceId)}/matrix${search(query)}`,
    );
  }

  getSpaceDrift(spaceId: string, query: ApigeeListQuery) {
    return this.get<SpaceDriftResponse>(
      `/v1/spaces/${encodeURIComponent(spaceId)}/drift${search(query)}`,
    );
  }

  getUnplacedDrift(query: ApigeeListQuery) {
    return this.get<DriftUnplacedResponse>(
      `/v1/drift/unplaced${search(query)}`,
    );
  }

  getProxy(name: string, query: ApigeeListQuery) {
    return this.get<ProxyResponse>(
      `/v1/proxies/${encodeURIComponent(name)}${search(query)}`,
    );
  }

  getSpaceUsage(spaceId: string, query: ApigeeListQuery) {
    return this.get<UsageResponse>(
      `/v1/spaces/${encodeURIComponent(spaceId)}/usage${search(query)}`,
    );
  }

  getProxyUsage(name: string, query: ApigeeListQuery) {
    return this.get<UsageResponse>(
      `/v1/usage/proxies/${encodeURIComponent(name)}${search(query)}`,
    );
  }


  requestRefresh(scope: RefreshScope) {
    return this.get<RefreshAccepted>(
      `/v1/refresh?scope=${encodeURIComponent(scope)}`,
      'runId',
      { method: 'POST' },
    );
  }

  getRefreshRun(id: string) {
    return this.get<RefreshRun>(`/v1/runs/${encodeURIComponent(id)}`, 'state');
  }

  /** `expected` is a text every answer of the route has. */
  private async get<T>(
    path: string,
    expected = 'status',
    init?: RequestInit,
  ): Promise<T> {
    let response: Response;
    try {
      const base = await this.deps.discoveryApi.getBaseUrl(
        APIGEE_EXPLORER_PLUGIN_ID,
      );
      response = await this.deps.fetchApi.fetch(
        `${base}${path}`,
        ...(init ? [init] : []),
      );
    } catch {
      throw new ApigeeApiError('NETWORK', 'The backend could not be reached');
    }
    const body = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body?.error;
      throw new ApigeeApiError(
        typeof error?.code === 'string'
          ? error.code
          : `HTTP_${response.status}`,
        typeof error?.message === 'string' ? error.message : 'Request failed',
        response.status,
        response.status === 429
          ? {
              retryAfterSeconds:
                Number(response.headers?.get('retry-after')) ||
                error?.details?.retryAfterSeconds,
            }
          : error?.details,
      );
    }
    if (typeof body?.[expected] !== 'string') {
      throw new ApigeeApiError(
        'INVALID_ANSWER',
        'The answer of the backend cannot be read',
      );
    }
    return body as T;
  }
}
