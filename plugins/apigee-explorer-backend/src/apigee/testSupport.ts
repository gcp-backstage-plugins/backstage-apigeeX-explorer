import { resolvePackagePath } from '@backstage/backend-plugin-api';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ApigeeTransport,
  ApigeeTransportRequest,
  ApigeeTransportResponse,
} from './transport';

// Test helpers: the recorded fixtures of `fixtures/apigee/` (LOT-005) served through an injected transport. No socket
// is opened: the transport answers from the files named by `dataset.json`, by method, path and query.

// `fixtures/` sits at the root of the repository, two levels above this package.
export const FIXTURES_DIR = resolvePackagePath(
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend',
  '../../fixtures/apigee',
);
/** A placeholder host: a request that does not go to it did not use the configured base URL. */
export const STUB_BASE_URL = 'https://apigee.stub.example';
export const TOKEN = 'test-token-0123456789';

type Json = any; // fixture files are arbitrary JSON, checked by the schemas of the model

export const dataset: Json = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, 'dataset.json'), 'utf8'),
);
export const expectedSnapshot: Json = {
  // The collector writes it even when empty (#34): the normaliser, which the fixture describes, does not.
  notCheckedDeployments: [],
  ...JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, 'expected/snapshot.json'), 'utf8'),
  ),
};

export const readFixture = (rel: string): string =>
  fs.readFileSync(path.join(FIXTURES_DIR, rel), 'utf8');

/** `path?a=1&b=2` with the query sorted: the identity of a recorded request. */
export function requestKey(
  pathname: string,
  query: Record<string, string> = {},
): string {
  const q = Object.keys(query)
    .sort()
    .map(k => `${k}=${query[k]}`)
    .join('&');
  return q ? `${pathname}?${q}` : pathname;
}

export function keyOfUrl(url: string): string {
  const u = new URL(url);
  const query: Record<string, string> = {};
  u.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return requestKey(u.pathname, query);
}

export const json = (
  status: number,
  body: unknown,
): ApigeeTransportResponse => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

/**
 * The file that answers each request: the main file, and the file of the selected variant over it, whatever the
 * order of the manifest.
 */
export function servedFiles(
  manifest: Json[],
  variant: string | undefined,
): Map<string, string> {
  const files = new Map<string, string>();
  const key = (f: Json) => requestKey(f.request.path, f.request.query);
  for (const f of manifest) if (!f.variant) files.set(key(f), f.path);
  for (const f of manifest) {
    if (f.variant && f.variant === variant) files.set(key(f), f.path);
  }
  return files;
}

export interface FixtureTransport {
  transport: ApigeeTransport;
  /** Every request received, in order. */
  requests: ApigeeTransportRequest[];
  /** Keys of the requests that no fixture records (answered 404). */
  unknown: string[];
}

/**
 * Serves the dataset. `variant` selects the files of a variant (they replace the main file of the same request);
 * `respond` may answer first (return `undefined` to fall through to the fixtures).
 */
export function fixtureTransport(
  options: {
    variant?: string;
    respond?: (
      request: ApigeeTransportRequest,
      key: string,
    ) => ApigeeTransportResponse | undefined;
  } = {},
): FixtureTransport {
  const files = servedFiles(dataset.files, options.variant);
  const requests: ApigeeTransportRequest[] = [];
  const unknown: string[] = [];
  const transport: ApigeeTransport = async request => {
    requests.push(request);
    const key = keyOfUrl(request.url);
    const answered = options.respond?.(request, key);
    if (answered) return answered;
    const file = files.get(key);
    if (file === undefined) {
      unknown.push(key);
      return json(404, {
        error: { code: 404, message: 'not found', status: 'NOT_FOUND' },
      });
    }
    return { status: 200, body: readFixture(file) };
  };
  return { transport, requests, unknown };
}

/**
 * Requests the fixtures record for the inventory, as keys: neither Analytics (LOT-021) nor API products, which are
 * not read unless their comparison is on (issue #127; the collector reads them then, issue #154).
 */
export function recordedInventoryKeys(): string[] {
  return dataset.files
    .filter(
      (f: Json) =>
        !f.variant && !['stats.get', 'apiproducts.list'].includes(f.kind),
    )
    .map((f: Json) => requestKey(f.request.path, f.request.query));
}
