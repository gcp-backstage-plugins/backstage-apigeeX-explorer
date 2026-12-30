import fs from 'node:fs';
import path from 'node:path';
import { APIGEE_EXPLORER_CONFIG_DEFAULTS } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createApigeeInventoryClient, resolveClientOptions } from './client';
import {
  ApigeeAuthError,
  ApigeeNotFoundError,
  ApigeeRequestError,
  ApigeeResponseError,
  ApigeeTimeoutError,
} from './errors';
import {
  dataset,
  expectedSnapshot,
  FIXTURES_DIR,
  fixtureTransport,
  json,
  readFixture,
  recordedInventoryKeys,
  requestKey,
  STUB_BASE_URL,
  TOKEN,
} from './testSupport';
import type { ApigeeClientOptions } from './client';

type Json = any;

// No test of this file may reach a network: the default transport is the global `fetch`, which is made to fail.
beforeAll(() => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('a test tried to call the network');
  });
});
afterAll(() => jest.restoreAllMocks());

const ORG: string = dataset.organization;
const ENVS: string[] = dataset.environments;
const NOW = new Date(dataset.now);

function makeClient(
  fixtures: ReturnType<typeof fixtureTransport>,
  overrides: ApigeeClientOptions = {},
) {
  return createApigeeInventoryClient({
    baseUrl: STUB_BASE_URL,
    transport: fixtures.transport,
    tokenProvider: async () => TOKEN,
    now: () => NOW,
    // no waiting in tests that do not drive time themselves
    clock: { now: () => Date.now(), sleep: async () => undefined },
    random: () => 0,
    ...overrides,
  });
}

/** The answer of `deployments.list` of the fixtures, as the per-environment call would give it for one environment. */
function perEnvironment(file: string, environment: string): string {
  const body = JSON.parse(readFixture(file));
  return JSON.stringify({
    deployments: body.deployments.filter(
      (d: Json) => d.environment === environment,
    ),
  });
}

describe('collectInventory on the recorded fixtures', () => {
  it('returns exactly the expected normalised snapshot of LOT-005', async () => {
    const fixtures = fixtureTransport();
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot).toEqual(expectedSnapshot);
    expect(result.snapshot.coverage).toBe('complete');
    expect(result.warnings).toEqual([]);
    expect(result.environmentErrors).toEqual([]);
  });

  it('reads the same snapshot in a different order of arrival (concurrency 1, 4 and 16)', async () => {
    for (const concurrency of [1, 4, 16]) {
      const result = await makeClient(fixtureTransport(), {
        concurrency,
      }).collectInventory(ORG, ENVS);
      expect(result.snapshot).toEqual(expectedSnapshot);
    }
  });

  it('emits every recorded inventory request once, and no request that the fixtures do not record', async () => {
    const fixtures = fixtureTransport();
    // `all` also reads the environment list, which the fixtures record
    const result = await makeClient(fixtures).collectInventory(ORG, 'all');
    const sent = fixtures.requests
      .map(r => new URL(r.url))
      .map(u => {
        const query: Record<string, string> = {};
        u.searchParams.forEach((v, k) => (query[k] = v));
        return requestKey(u.pathname, query);
      });
    expect(fixtures.unknown).toEqual([]);
    expect([...sent].sort()).toEqual([...recordedInventoryKeys()].sort());
    expect(result.requests).toBe(fixtures.requests.length);
  });

  it('sends only GET requests, to the configured base URL, none of them for an entry', async () => {
    const fixtures = fixtureTransport();
    await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(fixtures.requests.length).toBeGreaterThan(100);
    for (const r of fixtures.requests) {
      expect(r.method).toBe('GET');
      expect(r.url.startsWith(`${STUB_BASE_URL}/v1/organizations/${ORG}`)).toBe(
        true,
      );
      expect(r.url).not.toContain('/entries');
      expect(r.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('reads the organisation own environment list when asked for all of them', async () => {
    const fixtures = fixtureTransport();
    const result = await makeClient(fixtures).collectInventory(ORG, 'all');
    expect(result.snapshot).toEqual(expectedSnapshot);
    expect(new URL(fixtures.requests[0].url).pathname).toBe(
      `/v1/organizations/${ORG}/environments`,
    );
  });

  it('keeps only the configured environments: their deployments, and no gap invented from the others', async () => {
    const fixtures = fixtureTransport();
    const result = await makeClient(fixtures).collectInventory(ORG, [
      'env-dev',
    ]);
    expect(result.snapshot.environments.map(e => e.environment)).toEqual([
      'env-dev',
    ]);
    expect(
      new Set(result.snapshot.deployments.map(d => d.environment)),
    ).toEqual(new Set(['env-dev']));
    expect(result.snapshot.deployments.length).toBe(
      expectedSnapshot.deployments.filter(
        (d: Json) => d.environment === 'env-dev',
      ).length,
    );
    expect(result.snapshot.coverage).toBe('complete');
    // the other environments that a deployment names are said not checked, never read as empty (#140)
    expect(result.snapshot.notCheckedEnvironments).toEqual(
      ENVS.filter(e => e !== 'env-dev').sort(),
    );
    // and who is deployed there is kept, by name: nothing is known of them (#34)
    expect(result.snapshot.notCheckedDeployments).toEqual(
      expectedSnapshot.deployments
        .filter((d: Json) => d.kind === 'proxy' && d.environment !== 'env-dev')
        .map((d: Json) => ({ name: d.name, environment: d.environment }))
        .sort((a: Json, b: Json) =>
          `${a.environment}/${a.name}` < `${b.environment}/${b.name}` ? -1 : 1,
        )
        .filter(
          (d: Json, i: number, all: Json[]) =>
            !i ||
            d.name !== all[i - 1].name ||
            d.environment !== all[i - 1].environment,
        ),
    );
  });

  it('counts an environment that only a shared flow deployment names as not checked', async () => {
    const fixtures = fixtureTransport({
      respond: (_request, key) =>
        key.includes('/deployments') && key.includes('sharedFlows=true')
          ? json(200, {
              deployments: [
                {
                  environment: 'env-shared-only',
                  apiProxy: 'common-auth',
                  revision: '1',
                },
              ],
            })
          : undefined,
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot.notCheckedEnvironments).toEqual(['env-shared-only']);
  });

  it('puts the time of the start of the run in collectedAt', async () => {
    const result = await makeClient(fixtureTransport(), {
      now: () => new Date('2030-01-02T03:04:05.678Z'),
    }).collectInventory(ORG, ENVS);
    expect(result.snapshot.collectedAt).toBe('2030-01-02T03:04:05.678Z');
  });
});

describe('an inventory that may be incomplete is said, not hidden', () => {
  it('marks the snapshot partial when deployments.list names a proxy that apis.list did not return', async () => {
    const fixtures = fixtureTransport({ variant: 'partial-inventory' });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    const variant = dataset.variants.find(
      (v: Json) => v.id === 'partial-inventory',
    );
    expect(result.snapshot.coverage).toBe(variant.expectedCoverage);
    expect(result.snapshot.unlisted).toEqual(variant.expectedUnlisted);
    expect(result.snapshot.proxies.map(p => p.name)).not.toContain(
      'inventory-api',
    );
    // everything else of the snapshot is what the complete organisation gives
    expect(result.snapshot.deployments).toEqual(expectedSnapshot.deployments);
    expect(result.snapshot.environments).toEqual(expectedSnapshot.environments);
    const warning = result.warnings.find(w => w.code === 'inventory-partial');
    expect(warning?.message).toContain('inventory-api');
    expect(warning?.message).toContain('organization');
    expect(warning?.message).toContain('docs/iam-permissions.md');
  });

  it('still reads the revision and the key value maps of a deployed proxy that apis.list omitted', async () => {
    const fixtures = fixtureTransport({ variant: 'partial-inventory' });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    const paths = fixtures.requests.map(r => new URL(r.url).pathname);
    expect(paths).toContain(
      `/v1/organizations/${ORG}/apis/inventory-api/revisions/2`,
    );
    expect(paths).toContain(
      `/v1/organizations/${ORG}/apis/inventory-api/keyvaluemaps`,
    );
    expect(
      result.snapshot.revisionInfo.some(
        r => r.proxy === 'inventory-api' && r.revision === '2',
      ),
    ).toBe(true);
  });

  it('marks it complete, with an empty list and no warning, when the fixtures are consistent', async () => {
    const result = await makeClient(fixtureTransport()).collectInventory(
      ORG,
      ENVS,
    );
    expect(result.snapshot.coverage).toBe('complete');
    expect(result.snapshot.unlisted).toEqual([]);
    expect(result.warnings.map(w => w.code)).not.toContain('inventory-partial');
  });

  it('counts a proxy that another source names (spaces.json, desired state) and apis.list did not return', async () => {
    const result = await makeClient(fixtureTransport()).collectInventory(
      ORG,
      ENVS,
      {
        alsoNamedProxies: ['orders-api', 'only-in-spaces-api'],
      },
    );
    expect(result.snapshot.coverage).toBe('partial');
    expect(result.snapshot.unlisted).toEqual(['only-in-spaces-api']);
    expect(
      result.warnings.find(w => w.code === 'inventory-partial')?.message,
    ).toContain('only-in-spaces-api');
  });

  it('merges both sources of a gap, sorted, without duplicates', async () => {
    const result = await makeClient(
      fixtureTransport({ variant: 'partial-inventory' }),
    ).collectInventory(ORG, ENVS, {
      alsoNamedProxies: ['inventory-api', 'a-api'],
    });
    expect(result.snapshot.unlisted).toEqual(['a-api', 'inventory-api']);
  });
});

describe('deployments listing', () => {
  const ORG_DEPLOYMENTS = `/v1/organizations/${ORG}/deployments`;

  it('uses the organisation-level call twice, the second time with sharedFlows=true, and no environment call', async () => {
    const fixtures = fixtureTransport();
    await makeClient(fixtures).collectInventory(ORG, ENVS);
    const urls = fixtures.requests.map(r => r.url);
    expect(urls).toContain(`${STUB_BASE_URL}${ORG_DEPLOYMENTS}`);
    expect(urls).toContain(
      `${STUB_BASE_URL}${ORG_DEPLOYMENTS}?sharedFlows=true`,
    );
    expect(
      urls.filter(u => /\/environments\/[^/]+\/deployments/.test(u)),
    ).toEqual([]);
  });

  it('tells proxies from shared flows by which call returned the item', async () => {
    const result = await makeClient(fixtureTransport()).collectInventory(
      ORG,
      ENVS,
    );
    const flows = result.snapshot.deployments.filter(
      d => d.kind === 'sharedFlow',
    );
    const sharedFlowFixture = JSON.parse(
      readFixture('raw/organizations/my-org/deployments.sharedflows.json'),
    );
    expect(flows).toHaveLength(sharedFlowFixture.deployments.length);
    expect(flows.length).toBeGreaterThan(0);
  });

  describe('when the answer carries a page token (undocumented, never followed)', () => {
    const withToken = (key: string) =>
      key === ORG_DEPLOYMENTS || key.startsWith(`${ORG_DEPLOYMENTS}?`);

    function truncatedOrganizationLevel(perEnvToken = false) {
      return fixtureTransport({
        respond: (_request, key) => {
          if (withToken(key)) {
            const file = key.includes('sharedFlows=true')
              ? 'raw/organizations/my-org/deployments.sharedflows.json'
              : 'raw/organizations/my-org/deployments.json';
            const body = JSON.parse(readFixture(file));
            // a truncated page: half the items and a token
            return json(200, {
              deployments: body.deployments.slice(0, 2),
              nextPageToken: 'opaque-page-token',
            });
          }
          const match =
            /\/environments\/([^/]+)\/deployments(\?sharedFlows=true)?$/.exec(
              key,
            );
          if (match) {
            const file = match[2]
              ? 'raw/organizations/my-org/deployments.sharedflows.json'
              : 'raw/organizations/my-org/deployments.json';
            const body = JSON.parse(perEnvironment(file, match[1]));
            if (perEnvToken) body.nextPageToken = 'another-opaque-token';
            return json(200, body);
          }
          return undefined;
        },
      });
    }

    it('does not follow it and falls back to the per-environment call, for proxies and for shared flows', async () => {
      const fixtures = truncatedOrganizationLevel();
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      const urls = fixtures.requests.map(r => r.url);
      expect(
        urls.some(
          u => u.includes('pageToken') || u.includes('opaque-page-token'),
        ),
      ).toBe(false);
      for (const env of ENVS) {
        const base = `${STUB_BASE_URL}/v1/organizations/${ORG}/environments/${env}/deployments`;
        expect(urls).toContain(base);
        expect(urls).toContain(`${base}?sharedFlows=true`);
      }
      expect(result.snapshot.deployments).toEqual(expectedSnapshot.deployments);
      // A truncated proxy listing is never reported complete (coverage.truncated-listing, ADR 0003 decision 2).
      expect(result.snapshot).toEqual({
        ...expectedSnapshot,
        coverage: 'partial',
      });
      expect(result.warnings.map(w => w.code)).toEqual(
        expect.arrayContaining(['deployments-truncated', 'inventory-partial']),
      );
    });

    it('reports partial coverage when a proxy deployed only in an unconfigured environment is beyond the cut', async () => {
      const fixtures = truncatedOrganizationLevel();
      const configured = [ENVS[0]];
      const full = JSON.parse(
        readFixture('raw/organizations/my-org/deployments.json'),
      ).deployments as Json[];
      // a proxy that only an unconfigured environment deploys, and that the cut organisation-level page left out
      const cutPage = new Set(full.slice(0, 2).map(d => d.apiProxy));
      const onlyElsewhere = full.filter(
        d =>
          d.environment !== configured[0] &&
          !cutPage.has(d.apiProxy) &&
          !full.some(
            o => o.apiProxy === d.apiProxy && o.environment === configured[0],
          ),
      );
      expect(onlyElsewhere.length).toBeGreaterThan(0);
      const result = await makeClient(fixtures).collectInventory(
        ORG,
        configured,
      );
      // the per-environment calls are made for the configured environment only
      expect(
        fixtures.requests
          .map(r => r.url)
          .filter(u => /\/environments\/[^/]+\/deployments/.test(u))
          .every(u => u.includes(`/environments/${configured[0]}/`)),
      ).toBe(true);
      // the proxy beyond the cut is not in the snapshot, which says so instead of passing for complete
      expect(
        result.snapshot.deployments.some(
          d => d.name === onlyElsewhere[0].apiProxy,
        ),
      ).toBe(false);
      expect(result.snapshot.coverage).toBe('partial');
      const partial = result.warnings.find(w => w.code === 'inventory-partial');
      expect(partial?.message).toContain('truncated');
    });

    it('says so, and still does not follow a token, when the per-environment answer carries one too', async () => {
      const fixtures = truncatedOrganizationLevel(true);
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(fixtures.requests.some(r => r.url.includes('pageToken'))).toBe(
        false,
      );
      const truncated = result.warnings.filter(
        w => w.code === 'deployments-truncated',
      );
      expect(truncated.length).toBeGreaterThanOrEqual(2);
      expect(truncated.some(w => w.message.includes('env-dev'))).toBe(true);
    });
  });

  describe('when only one of the two organisation-level listings carries a page token', () => {
    const base = `${STUB_BASE_URL}/v1/organizations/${ORG}`;
    const perEnvironmentKey =
      /\/environments\/([^/]+)\/deployments(\?sharedFlows=true)?$/;

    function onlySharedFlowsTruncated() {
      return fixtureTransport({
        respond: (_request, key) => {
          if (key === `/v1/organizations/${ORG}/deployments?sharedFlows=true`) {
            const body = JSON.parse(
              readFixture(
                'raw/organizations/my-org/deployments.sharedflows.json',
              ),
            );
            return json(200, {
              deployments: body.deployments.slice(0, 1),
              nextPageToken: 'opaque-page-token',
            });
          }
          const match = perEnvironmentKey.exec(key);
          if (match && !match[2]) {
            // the per-environment proxy call, were it made, would omit every row
            return json(200, { deployments: [] });
          }
          if (match) {
            return json(
              200,
              JSON.parse(
                perEnvironment(
                  'raw/organizations/my-org/deployments.sharedflows.json',
                  match[1],
                ),
              ),
            );
          }
          return undefined;
        },
      });
    }

    it('keeps the complete listing of the other kind and reads per environment only the kind that was truncated', async () => {
      const fixtures = onlySharedFlowsTruncated();
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      const urls = fixtures.requests.map(r => r.url);
      for (const env of ENVS) {
        expect(urls).toContain(
          `${base}/environments/${env}/deployments?sharedFlows=true`,
        );
        expect(urls).not.toContain(`${base}/environments/${env}/deployments`);
      }
      expect(result.snapshot.deployments).toEqual(expectedSnapshot.deployments);
      // A truncated shared flow listing is never reported complete either (coverage.truncated-listing, 2026-12-16).
      expect(result.snapshot).toEqual({
        ...expectedSnapshot,
        coverage: 'partial',
      });
      expect(result.warnings.map(w => w.code)).toEqual(
        expect.arrayContaining(['deployments-truncated', 'inventory-partial']),
      );
      expect(
        result.warnings.find(w => w.code === 'inventory-partial')?.message,
      ).toContain('shared flow');
    });

    it('is partial when the per-environment shared flow answer carries a token too', async () => {
      const fixtures = fixtureTransport({
        respond: (_request, key) => {
          if (key === `/v1/organizations/${ORG}/deployments?sharedFlows=true`) {
            return json(200, {
              deployments: [],
              nextPageToken: 'opaque-page-token',
            });
          }
          const match = perEnvironmentKey.exec(key);
          if (match?.[2]) {
            return json(200, {
              deployments: [],
              nextPageToken: 'opaque-env-token',
            });
          }
          return undefined;
        },
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(result.snapshot.coverage).toBe('partial');
      expect(
        result.warnings.filter(w => w.code === 'deployments-truncated').length,
      ).toBeGreaterThanOrEqual(2);
    });

    it('names both kinds in the inventory-partial warning when both listings are truncated (#106)', async () => {
      const fixtures = fixtureTransport({
        respond: (_request, key) =>
          key === `/v1/organizations/${ORG}/deployments` ||
          key === `/v1/organizations/${ORG}/deployments?sharedFlows=true`
            ? json(200, { deployments: [], nextPageToken: 'opaque-page-token' })
            : undefined,
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(result.snapshot.coverage).toBe('partial');
      const message =
        result.warnings.find(w => w.code === 'inventory-partial')?.message ??
        '';
      expect(message).toMatch(/API proxy/);
      expect(message).toMatch(/shared flow/);
    });

    it('does the same the other way round: only the proxy listing truncated', async () => {
      const fixtures = fixtureTransport({
        respond: (_request, key) => {
          if (key === `/v1/organizations/${ORG}/deployments`) {
            const body = JSON.parse(
              readFixture('raw/organizations/my-org/deployments.json'),
            );
            return json(200, {
              deployments: body.deployments.slice(0, 1),
              nextPageToken: 'opaque-page-token',
            });
          }
          const match = perEnvironmentKey.exec(key);
          if (match && !match[2]) {
            return json(
              200,
              JSON.parse(
                perEnvironment(
                  'raw/organizations/my-org/deployments.json',
                  match[1],
                ),
              ),
            );
          }
          if (match) return json(200, { deployments: [] });
          return undefined;
        },
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      const urls = fixtures.requests.map(r => r.url);
      for (const env of ENVS) {
        expect(urls).toContain(`${base}/environments/${env}/deployments`);
        expect(urls).not.toContain(
          `${base}/environments/${env}/deployments?sharedFlows=true`,
        );
      }
      expect(result.snapshot).toEqual({
        ...expectedSnapshot,
        coverage: 'partial',
      });
    });
  });

  it('does not read an empty page token as a truncation (an empty token ends a listing)', async () => {
    const fixtures = fixtureTransport({
      respond: (_request, key) => {
        if (key === ORG_DEPLOYMENTS || key.startsWith(`${ORG_DEPLOYMENTS}?`)) {
          const file = key.includes('sharedFlows=true')
            ? 'raw/organizations/my-org/deployments.sharedflows.json'
            : 'raw/organizations/my-org/deployments.json';
          return json(200, {
            ...JSON.parse(readFixture(file)),
            nextPageToken: '',
          });
        }
        return undefined;
      },
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot).toEqual(expectedSnapshot);
    expect(result.warnings).toEqual([]);
    expect(
      fixtures.requests.some(r =>
        /\/environments\/[^/]+\/deployments/.test(r.url),
      ),
    ).toBe(false);
  });

  it('raises ApigeeResponseError, naming the path, for a deployment without its identity fields', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key === `/v1/organizations/${ORG}/deployments`
          ? json(200, {
              deployments: [{ apiProxy: 'orders-api', revision: '1' }],
            })
          : undefined,
    });
    const error: any = await makeClient(fixtures)
      .collectInventory(ORG, ENVS)
      .catch((e): any => e);
    expect(error).toBeInstanceOf(ApigeeResponseError);
    expect(error.issues).toContain(
      '$.deployments[0].environment: required field is missing',
    );
  });
});

describe('degraded and failing runs', () => {
  const envPath = (env: string, what: string) =>
    `/v1/organizations/${ORG}/environments/${env}/${what}`;

  it.each([
    ['a 403 on a list', 403, 'flowhooks', ApigeeAuthError],
    ['a 500 on a list', 500, 'targetservers', ApigeeRequestError],
    ['a 403 on the key value maps', 403, 'keyvaluemaps', ApigeeAuthError],
  ])(
    'stores the other environments when one answers %s, and marks that one not checked',
    async (_name, status, what, errorClass) => {
      const fixtures = fixtureTransport({
        respond: (_r, key) =>
          key === envPath('env-test', what) ? json(status, {}) : undefined,
      });

      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);

      expect(result.snapshot.environments.map(e => e.environment)).toEqual(
        ENVS.filter(e => e !== 'env-test'),
      );
      expect(result.snapshot.notCheckedEnvironments).toEqual(['env-test']);
      expect(result.snapshot.coverage).toBe('partial');
      expect(
        result.snapshot.deployments.some(d => d.environment === 'env-test'),
      ).toBe(false);
      expect(result.environmentErrors).toEqual([
        { environment: 'env-test', error: expect.any(errorClass) },
      ]);
    },
  );

  it('stores the others when one environment times out', async () => {
    const fixtures = fixtureTransport();
    const slow = envPath('env-test', 'flowhooks');
    const result = await makeClient(fixtures, {
      requestTimeoutMs: 50,
      transport: request =>
        request.url.endsWith(slow)
          ? new Promise((_resolve, reject) => {
              request.signal?.addEventListener('abort', () =>
                reject(request.signal?.reason),
              );
            })
          : fixtures.transport(request),
    }).collectInventory(ORG, ENVS);

    expect(result.environmentErrors).toEqual([
      { environment: 'env-test', error: expect.any(ApigeeTimeoutError) },
    ]);
    expect(result.snapshot.environments).toHaveLength(ENVS.length - 1);
  });

  it('fails the run, never an empty one, when every environment is refused', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        /\/environments\/[^/]+\/flowhooks$/.test(key)
          ? json(403, {})
          : undefined,
    });

    await expect(
      makeClient(fixtures).collectInventory(ORG, ENVS),
    ).rejects.toBeInstanceOf(ApigeeAuthError);
  });
  it('names an environment the organisation does not have, and still collects the others', async () => {
    const fixtures = fixtureTransport();
    const result = await makeClient(fixtures).collectInventory(ORG, [
      'env-dev',
      'env-gone',
      'env-test',
      'env-prod',
    ]);
    expect(result.snapshot).toEqual(expectedSnapshot);
    expect(result.environmentErrors).toHaveLength(1);
    expect(result.environmentErrors[0].environment).toBe('env-gone');
    expect(result.environmentErrors[0].error).toBeInstanceOf(
      ApigeeNotFoundError,
    );
    expect(result.environmentErrors[0].error.message).toContain('"env-gone"');
  });

  it('fails with a typed error naming the organisation when the organisation is not found', async () => {
    const fixtures = fixtureTransport({
      respond: () => json(404, { error: { status: 'NOT_FOUND' } }),
    });
    const error: any = await makeClient(fixtures)
      .collectInventory('no-such-org', ENVS)
      .catch((e): any => e);
    expect(error).toBeInstanceOf(ApigeeNotFoundError);
    expect(error).toMatchObject({
      organization: 'no-such-org',
      environment: undefined,
    });
    expect(error.message).toContain('organization "no-such-org"');
  });

  it.each([
    ['a target server', 'environments/env-dev/targetservers/orders-backend'],
    ['a flow hook', 'environments/env-dev/flowhooks/PreProxyFlowHook'],
  ])(
    'a 404 on %s does not make the environment missing: it is a vanished-resource warning',
    async (_what, tail) => {
      const fixtures = fixtureTransport({
        respond: (_r, key) =>
          key === `/v1/organizations/${ORG}/${tail}`
            ? json(404, {})
            : undefined,
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(result.environmentErrors).toEqual([]);
      expect(result.snapshot.environments.map(e => e.environment)).toEqual(
        ENVS,
      );
      const vanished = result.warnings.filter(
        w => w.code === 'resource-vanished',
      );
      expect(vanished).toHaveLength(1);
      expect(vanished[0].message).toContain(tail.split('/').pop() as string);
      // everything else of env-dev is still collected
      const dev = result.snapshot.environments[0];
      expect(dev.targetServers.length + dev.flowHooks.length).toBe(
        expectedSnapshot.environments[0].targetServers.length +
          expectedSnapshot.environments[0].flowHooks.length -
          1,
      );
    },
  );

  it('on the per-environment fallback, a ghost proxy deployed in a non-configured environment still makes the snapshot partial', async () => {
    const ORG_DEPLOYMENTS = `/v1/organizations/${ORG}/deployments`;
    const fixtures = fixtureTransport({
      respond: (_request, key) => {
        if (key === ORG_DEPLOYMENTS) {
          // a truncated page: it carries a token, and names a proxy that only env-prod deploys
          return json(200, {
            deployments: [
              { apiProxy: 'orders-api', revision: '7', environment: 'env-dev' },
              {
                apiProxy: 'ghost-proxy',
                revision: '1',
                environment: 'env-prod',
              },
            ],
            nextPageToken: 'opaque-page-token',
          });
        }
        const match =
          /\/environments\/env-dev\/deployments(\?sharedFlows=true)?$/.exec(
            key,
          );
        if (match) {
          const file = match[1]
            ? 'raw/organizations/my-org/deployments.sharedflows.json'
            : 'raw/organizations/my-org/deployments.json';
          return json(200, perEnvironment(file, 'env-dev'));
        }
        return undefined;
      },
    });
    const result = await makeClient(fixtures).collectInventory(ORG, [
      'env-dev',
    ]);
    expect(result.warnings.map(w => w.code)).toContain('deployments-truncated');
    expect(result.snapshot.unlisted).toEqual(['ghost-proxy']);
    expect(result.snapshot.coverage).toBe('partial');
    expect(
      result.warnings.find(w => w.code === 'inventory-partial')?.message,
    ).toContain('ghost-proxy');
    // not configured, so not read
    expect(
      fixtures.requests.some(r => r.url.includes('/apis/ghost-proxy/')),
    ).toBe(false);
  });

  it('a 404 on an environment list call still makes the environment missing', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key === `/v1/organizations/${ORG}/environments/env-dev/flowhooks`
          ? json(404, {})
          : undefined,
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.environmentErrors.map(e => e.environment)).toEqual([
      'env-dev',
    ]);
  });

  it('counts a proxy deployed only in a non-configured environment that apis.list omitted', async () => {
    // inventory-api is deployed in env-dev and env-test only; the configuration asks for env-prod
    const fixtures = fixtureTransport({ variant: 'partial-inventory' });
    const result = await makeClient(fixtures).collectInventory(ORG, [
      'env-prod',
    ]);
    expect(result.snapshot.unlisted).toEqual(['inventory-api']);
    expect(result.snapshot.coverage).toBe('partial');
    const warning = result.warnings.find(w => w.code === 'inventory-partial');
    expect(warning?.message).toContain('inventory-api');
    expect(warning?.message).toContain('docs/iam-permissions.md');
    // it is not read: nothing configured deploys it
    expect(
      fixtures.requests.some(r => r.url.includes('/apis/inventory-api/')),
    ).toBe(false);
  });

  describe('a 403 on a per-proxy read (unverified: #77, LOT-027)', () => {
    const forbid = (tail: string) =>
      fixtureTransport({
        variant: 'partial-inventory',
        respond: (_r, key) =>
          key === `/v1/organizations/${ORG}/apis/${tail}`
            ? json(403, { error: { status: 'PERMISSION_DENIED' } })
            : undefined,
      });

    it.each(['inventory-api/revisions/2', 'inventory-api/keyvaluemaps'])(
      'for a proxy apis.list omitted (%s) skips the proxy with a warning and keeps coverage partial',
      async tail => {
        const result = await makeClient(forbid(tail)).collectInventory(
          ORG,
          ENVS,
        );
        expect(result.snapshot.coverage).toBe('partial');
        expect(result.snapshot.unlisted).toEqual(['inventory-api']);
        const unreadable = result.warnings.filter(
          w => w.code === 'proxy-unreadable',
        );
        expect(unreadable).toHaveLength(1);
        expect(unreadable[0].message).toContain('inventory-api');
        expect(unreadable[0].message).toContain('docs/iam-permissions.md');
        // it names the read that was refused, and says that the rest of the proxy is kept
        expect(unreadable[0].message).toContain(
          tail.endsWith('keyvaluemaps')
            ? 'key value map names'
            : 'revision metadata',
        );
        expect(unreadable[0].message).toContain('kept');
        expect(unreadable[0].message).not.toContain(
          'left out of this snapshot',
        );
        // what the identity could read stays in the snapshot
        expect(
          result.snapshot.deployments.some(d => d.name === 'inventory-api'),
        ).toBe(true);
        expect(
          result.snapshot.revisionInfo.some(r => r.proxy === 'inventory-api'),
        ).toBe(tail.endsWith('keyvaluemaps'));
      },
    );

    it('keeps a non-empty key value map names answer when the revision read of that proxy is refused', async () => {
      const fixtures = fixtureTransport({
        variant: 'partial-inventory',
        respond: (_r, key) => {
          if (
            key === `/v1/organizations/${ORG}/apis/inventory-api/revisions/2`
          ) {
            return json(403, { error: { status: 'PERMISSION_DENIED' } });
          }
          if (
            key === `/v1/organizations/${ORG}/apis/inventory-api/keyvaluemaps`
          ) {
            return json(200, ['inventory-map']);
          }
          return undefined;
        },
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(result.snapshot.proxyKeyValueMaps).toContainEqual({
        proxy: 'inventory-api',
        name: 'inventory-map',
      });
      expect(
        result.snapshot.revisionInfo.some(r => r.proxy === 'inventory-api'),
      ).toBe(false);
      expect(
        result.warnings.filter(w => w.code === 'proxy-unreadable'),
      ).toHaveLength(1);
    });

    it('for a proxy apis.list returned stays fatal', async () => {
      const fixtures = fixtureTransport({
        respond: (_r, key) =>
          key === `/v1/organizations/${ORG}/apis/orders-api/revisions/7`
            ? json(403, {})
            : undefined,
      });
      const error: any = await makeClient(fixtures)
        .collectInventory(ORG, ENVS)
        .catch((e): any => e);
      expect(error).toBeInstanceOf(ApigeeAuthError);
    });

    it.each(['inventory-api/revisions/2', 'inventory-api/keyvaluemaps'])(
      'only a 403 is skipped: a 401 on %s stays fatal',
      async tail => {
        const fixtures = fixtureTransport({
          variant: 'partial-inventory',
          respond: (_r, key) =>
            key === `/v1/organizations/${ORG}/apis/${tail}`
              ? json(401, {})
              : undefined,
        });
        const error: any = await makeClient(fixtures)
          .collectInventory(ORG, ENVS)
          .catch((e): any => e);
        expect(error).toBeInstanceOf(ApigeeAuthError);
        expect(error.status).toBe(401);
      },
    );

    it('on a target server, costs its environment only', async () => {
      const fixtures = fixtureTransport({
        variant: 'partial-inventory',
        respond: (_r, key) =>
          key ===
          `/v1/organizations/${ORG}/environments/env-dev/targetservers/orders-backend`
            ? json(403, {})
            : undefined,
      });
      const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
      expect(result.environmentErrors).toEqual([
        { environment: 'env-dev', error: expect.any(ApigeeAuthError) },
      ]);
    });
  });

  it('skips a proxy revision or a proxy KVM list that vanished during the run, with a warning', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key === `/v1/organizations/${ORG}/apis/orders-api/revisions/7` ||
        key === `/v1/organizations/${ORG}/apis/payments-api/keyvaluemaps`
          ? json(404, {})
          : undefined,
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(
      result.snapshot.revisionInfo.some(
        r => r.proxy === 'orders-api' && r.revision === '7',
      ),
    ).toBe(false);
    expect(
      result.snapshot.proxyKeyValueMaps.some(k => k.proxy === 'payments-api'),
    ).toBe(false);
    expect(result.snapshot.revisionInfo.length).toBe(
      expectedSnapshot.revisionInfo.length - 1,
    );
    const vanished = result.warnings.filter(
      w => w.code === 'resource-vanished',
    );
    expect(vanished).toHaveLength(2);
    expect(vanished.map(w => w.message).join(' ')).toContain('orders-api');
    expect(vanished.map(w => w.message).join(' ')).toContain('payments-api');
  });

  it('keeps a revision whose payload has a field named like an internal outcome (only an explicit tag decides)', async () => {
    const revision = JSON.parse(
      readFixture('raw/organizations/my-org/apis/orders-api/revisions/7.json'),
    );
    revision.vanished = false;
    revision.unreadable = 'orders-api';
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key === `/v1/organizations/${ORG}/apis/orders-api/revisions/7`
          ? json(200, revision)
          : undefined,
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot).toEqual(expectedSnapshot);
    expect(result.warnings).toEqual([]);
  });

  it('fails the run with ApigeeAuthError on a 403 and starts no further work', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key ===
        `/v1/organizations/${ORG}/apis?includeMetaData=true&includeRevisions=true`
          ? json(403, { error: { status: 'PERMISSION_DENIED' } })
          : undefined,
    });
    const error: any = await makeClient(fixtures, { concurrency: 1 })
      .collectInventory(ORG, ENVS)
      .catch((e): any => e);
    expect(error).toBeInstanceOf(ApigeeAuthError);
    expect(error).toMatchObject({
      method: 'organizations.apis.list',
      permission: 'apigee.proxies.list',
      status: 403,
    });
    // with one read at a time, nothing else was started once the first one failed
    expect(fixtures.requests).toHaveLength(1);
    expect(error.message + error.stack).not.toContain(TOKEN);
  });

  it('fails with ApigeeResponseError, and the path, when a response does not have the expected shape', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key ===
        `/v1/organizations/${ORG}/environments/env-dev/targetservers/orders-backend`
          ? json(200, {
              name: 'orders-backend',
              host: 'h.example',
              port: '443',
            })
          : undefined,
    });
    const error: any = await makeClient(fixtures)
      .collectInventory(ORG, ENVS)
      .catch((e): any => e);
    expect(error).toBeInstanceOf(ApigeeResponseError);
    expect(error.issues).toContain('$.port: expected an integer');
  });

  it('ignores unknown extra fields and values of an enum a later API release adds', async () => {
    const apisFile = JSON.parse(
      readFixture('raw/organizations/my-org/apis.json'),
    );
    apisFile.futureField = { anything: true };
    apisFile.proxies[0].anotherNewField = 1;
    apisFile.proxies[0].apiProxyType = 'A_TYPE_ADDED_LATER';
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key ===
        `/v1/organizations/${ORG}/apis?includeMetaData=true&includeRevisions=true`
          ? json(200, apisFile)
          : undefined,
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot.proxies.map(p => p.name)).toEqual(
      expectedSnapshot.proxies.map((p: Json) => p.name),
    );
  });

  it.each([{}, ['STANDARD'], 3, null, true])(
    'still fails when a field of an enum holds a %j instead of a string: only an unknown string is tolerated',
    async value => {
      const apisFile = JSON.parse(
        readFixture('raw/organizations/my-org/apis.json'),
      );
      apisFile.proxies[0].apiProxyType = value;
      const targetServer = JSON.parse(
        readFixture(
          'raw/organizations/my-org/environments/env-dev/targetservers/orders-backend.json',
        ),
      );
      targetServer.protocol = value;
      for (const [key, body, field] of [
        [
          `/v1/organizations/${ORG}/apis?includeMetaData=true&includeRevisions=true`,
          apisFile,
          '$.proxies[0].apiProxyType',
        ],
        [
          `/v1/organizations/${ORG}/environments/env-dev/targetservers/orders-backend`,
          targetServer,
          '$.protocol',
        ],
      ] as Array<[string, unknown, string]>) {
        const fixtures = fixtureTransport({
          respond: (_r, k) => (k === key ? json(200, body) : undefined),
        });
        const error: any = await makeClient(fixtures)
          .collectInventory(ORG, ENVS)
          .catch((e): any => e);
        expect(error).toBeInstanceOf(ApigeeResponseError);
        expect(
          error.issues.some((i: string) => i.startsWith(`${field}:`)),
        ).toBe(true);
      }
    },
  );

  it('accepts a string value of a target server protocol that a later release adds', async () => {
    const targetServer = JSON.parse(
      readFixture(
        'raw/organizations/my-org/environments/env-dev/targetservers/orders-backend.json',
      ),
    );
    targetServer.protocol = 'A_PROTOCOL_ADDED_LATER';
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key ===
        `/v1/organizations/${ORG}/environments/env-dev/targetservers/orders-backend`
          ? json(200, targetServer)
          : undefined,
    });
    await expect(
      makeClient(fixtures).collectInventory(ORG, ENVS),
    ).resolves.toBeDefined();
  });

  it('fails the run with a typed timeout when it exceeds its time limit', async () => {
    jest.useFakeTimers();
    try {
      const hanging = createApigeeInventoryClient({
        baseUrl: STUB_BASE_URL,
        transport: request =>
          new Promise((_, reject) => {
            request.signal.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          }),
        tokenProvider: async () => TOKEN,
        now: () => NOW,
      });
      const result = hanging
        .collectInventory(ORG, ENVS, { timeoutMs: 5_000 })
        .catch((e): any => e);
      await jest.advanceTimersByTimeAsync(6_000);
      const error: any = await result;
      expect(error).toBeInstanceOf(ApigeeTimeoutError);
      expect(error).toMatchObject({ scope: 'run', timeoutMs: 5_000 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('can be cancelled by its caller', async () => {
    const controller = new AbortController();
    const fixtures = fixtureTransport({
      respond: () => {
        controller.abort(new Error('caller gave up'));
        return undefined;
      },
    });
    const error: any = await makeClient(fixtures, { concurrency: 1 })
      .collectInventory(ORG, ENVS, { signal: controller.signal })
      .catch((e): any => e);
    expect(error.message).toBe('caller gave up');
    expect(fixtures.requests.length).toBeLessThan(10);
  });
});

describe('the read methods', () => {
  it('every request the client can emit is a GET on the allow-list, none for an entry', async () => {
    const fixtures = fixtureTransport();
    const client = makeClient(fixtures);
    await client.listEnvironments(ORG);
    await client.listProxies(ORG);
    await client.listSharedFlows(ORG);
    await client.getProxyRevision(ORG, 'orders-api', '7');
    await client.listDeployments(ORG, false);
    await client.listDeployments(ORG, true);
    await client.listTargetServerNames(ORG, 'env-dev');
    await client.getTargetServer(ORG, 'env-dev', 'orders-backend');
    await client.listFlowHookPoints(ORG, 'env-dev');
    await client.getFlowHook(ORG, 'env-dev', 'PreProxyFlowHook');
    await client.listKeyValueMaps({ organization: ORG });
    await client.listKeyValueMaps({
      organization: ORG,
      environment: 'env-dev',
    });
    await client.listKeyValueMaps({ organization: ORG, proxy: 'orders-api' });
    // the per-environment deployments are not recorded: they are answered 404 by the fixtures, and both calls must
    // have reached the transport, each with its own selector
    for (const [shared, query] of [
      [false, ''],
      [true, '?sharedFlows=true'],
    ] as const) {
      const before = fixtures.requests.length;
      await expect(
        client.listEnvironmentDeployments(ORG, 'env-dev', shared),
      ).rejects.toBeInstanceOf(ApigeeNotFoundError);
      expect(fixtures.requests.slice(before).map(r => r.url)).toEqual([
        `${STUB_BASE_URL}/v1/organizations/${ORG}/environments/env-dev/deployments${query}`,
      ]);
    }
    await client.collectInventory(ORG, ENVS);

    const allowed = [
      /^\/v1\/organizations\/[^/]+\/(environments|apis|sharedflows|deployments|keyvaluemaps)$/,
      /^\/v1\/organizations\/[^/]+\/apis\/[^/]+\/revisions\/[^/]+$/,
      /^\/v1\/organizations\/[^/]+\/apis\/[^/]+\/keyvaluemaps$/,
      /^\/v1\/organizations\/[^/]+\/environments\/[^/]+\/(targetservers|flowhooks|keyvaluemaps|deployments)$/,
      /^\/v1\/organizations\/[^/]+\/environments\/[^/]+\/(targetservers|flowhooks)\/[^/]+$/,
    ];
    expect(fixtures.requests.length).toBeGreaterThan(100);
    for (const r of fixtures.requests) {
      const url = new URL(r.url);
      expect(r.method).toBe('GET');
      expect(allowed.some(re => re.test(url.pathname))).toBe(true);
      expect(url.pathname).not.toContain('/entries');
    }
  });

  it('has no generic request method and no write method', () => {
    const client = makeClient(fixtureTransport()) as unknown as Record<
      string,
      unknown
    >;
    const names = Object.keys(client);
    expect(names).toEqual(
      expect.arrayContaining([
        'collectInventory',
        'listProxies',
        'getProxyRevision',
      ]),
    );
    for (const name of names) {
      expect(name).not.toMatch(
        /^(request|send|fetch|get|post|put|patch|delete|create|update|remove|set|write)$/i,
      );
      expect(name).not.toMatch(
        /^(create|update|delete|remove|set|write|post|put|patch|deploy|undeploy)/i,
      );
    }
  });

  it('takes the hook point of a flow hook from the request when the answer omits it', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key ===
        `/v1/organizations/${ORG}/environments/env-dev/flowhooks/PreProxyFlowHook`
          ? json(200, { sharedFlow: 'dev-debug' })
          : undefined,
    });
    const client = makeClient(fixtures);
    expect(
      await client.getFlowHook(ORG, 'env-dev', 'PreProxyFlowHook'),
    ).toEqual({
      flowHookPoint: 'PreProxyFlowHook',
      sharedFlow: 'dev-debug',
    });
    const result = await makeClient(fixtures).collectInventory(ORG, ENVS);
    expect(result.snapshot.environments[0].flowHooks[0]).toEqual({
      hookPoint: 'PreProxyFlowHook',
      sharedFlow: 'dev-debug',
    });
  });

  it('returns what the recorded responses hold, validated', async () => {
    const client = makeClient(fixtureTransport());
    expect(await client.listEnvironments(ORG)).toEqual(
      JSON.parse(readFixture('raw/organizations/my-org/environments.json')),
    );
    const revision = await client.getProxyRevision(ORG, 'orders-api', '7');
    expect(revision.name).toBe('orders-api');
    expect(revision.revision).toBe('7');
  });

  it('fills the identity of a revision from the request when the answer omits it (HttpBody: unverified)', async () => {
    const fixtures = fixtureTransport({
      respond: (_r, key) =>
        key === `/v1/organizations/${ORG}/apis/orders-api/revisions/7`
          ? json(200, { basepaths: ['/orders'] })
          : undefined,
    });
    const revision = await makeClient(fixtures).getProxyRevision(
      ORG,
      'orders-api',
      '7',
    );
    expect(revision).toMatchObject({
      name: 'orders-api',
      revision: '7',
      basepaths: ['/orders'],
    });
  });
});

describe('configuration', () => {
  it('takes the documented endpoint and the Management limit from the LOT-006 defaults when nothing is set', () => {
    const resolved = resolveClientOptions({});
    expect(resolved.baseUrl).toBe(
      APIGEE_EXPLORER_CONFIG_DEFAULTS.apigee.baseUrl,
    );
    expect(resolved.baseUrl).toBe('https://apigee.googleapis.com');
    expect(resolved.managementPerMinute).toBe(
      APIGEE_EXPLORER_CONFIG_DEFAULTS.apigee.rateLimits.managementPerMinute,
    );
    expect(resolved.managementPerMinute).toBe(600);
    expect(resolved.maxAttempts).toBe(3);
    expect(resolved.requestTimeoutMs).toBe(30_000);
    expect(resolved.runTimeoutMs).toBe(
      APIGEE_EXPLORER_CONFIG_DEFAULTS.schedules.inventory.timeoutMinutes *
        60_000,
    );
  });

  it('keeps what is configured', () => {
    const resolved = resolveClientOptions({
      baseUrl: 'http://127.0.0.1:9',
      managementPerMinute: 12,
      requestTimeoutMs: 5,
    });
    expect(resolved).toMatchObject({
      baseUrl: 'http://127.0.0.1:9',
      managementPerMinute: 12,
      requestTimeoutMs: 5,
    });
  });

  it('sends the first request to the documented endpoint when no base URL is set', async () => {
    const fixtures = fixtureTransport();
    const client = createApigeeInventoryClient({
      transport: fixtures.transport,
      tokenProvider: async () => TOKEN,
    });
    await client.listEnvironments(ORG);
    expect(fixtures.requests[0].url).toBe(
      `https://apigee.googleapis.com/v1/organizations/${ORG}/environments`,
    );
  });

  it('sends every request to the configured base URL', async () => {
    const fixtures = fixtureTransport();
    await makeClient(fixtures, {
      baseUrl: 'http://127.0.0.1:8123',
    }).collectInventory(ORG, ENVS);
    expect(
      fixtures.requests.every(r =>
        r.url.startsWith('http://127.0.0.1:8123/v1/'),
      ),
    ).toBe(true);
  });

  it('spends the Management limit: no window of one minute sees more requests than configured (fake timers)', async () => {
    jest.useFakeTimers();
    try {
      const limit = 20;
      const starts: number[] = [];
      const fixtures = fixtureTransport();
      const client = createApigeeInventoryClient({
        baseUrl: STUB_BASE_URL,
        managementPerMinute: limit,
        tokenProvider: async () => TOKEN,
        transport: async request => {
          starts.push(Date.now());
          return fixtures.transport(request);
        },
        now: () => NOW,
      });
      const run = client.collectInventory(ORG, ENVS);
      await jest.advanceTimersByTimeAsync(20 * 60_000);
      await run;
      expect(starts.length).toBeGreaterThan(3 * limit);
      const worst = Math.max(
        ...starts.map(
          t => starts.filter(x => x >= t && x <= t + 60_000).length,
        ),
      );
      expect(worst).toBeLessThanOrEqual(limit);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the source of the client', () => {
  const dir = __dirname;
  const sources = fs
    .readdirSync(dir)
    .filter(
      f =>
        f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testSupport.ts',
    );

  it('names no organisation, environment, host or project of the fixtures or of anyone', () => {
    expect(sources.length).toBeGreaterThan(5);
    const forbidden = new RegExp(
      [
        ...ENVS,
        ORG,
        'orders-api',
        'payments-api',
        '\\.example',
        'env-(dev|test|prod)',
      ].join('|'),
    );
    for (const file of sources) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect({ file, hit: forbidden.exec(text)?.[0] }).toEqual({
        file,
        hit: undefined,
      });
    }
  });

  it('keeps the fixtures where the tests read them', () => {
    expect(fs.existsSync(path.join(FIXTURES_DIR, 'dataset.json'))).toBe(true);
  });
});
