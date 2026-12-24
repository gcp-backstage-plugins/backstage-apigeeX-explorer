import { parseDesiredState } from '../contracts';
import type { ApiProductInfo, ObservedSnapshot } from '../model';
import { computeDrift, DriftOptions } from './drift';

// Issue #127, decision `drift.api-products`: API products are compared only when the switch is on (off by default).

const NOW = '2026-11-30T12:00:00Z';

const snapshot = (
  items: ApiProductInfo[] | undefined,
  coverage: 'complete' | 'partial' = 'complete',
): ObservedSnapshot => ({
  organization: 'my-org',
  collectedAt: NOW,
  coverage: 'complete',
  unlisted: [],
  proxies: [],
  sharedFlows: [],
  deployments: [],
  revisionInfo: [],
  organizationKeyValueMaps: [],
  proxyKeyValueMaps: [],
  environments: [],
  ...(items ? { apiProducts: { coverage, items } } : {}),
});

const product = (
  name: string,
  extra: Partial<ApiProductInfo> = {},
): ApiProductInfo => ({
  name,
  environments: [],
  proxies: [],
  ...extra,
});

const FULL = {
  name: 'product-a',
  displayName: 'Product A',
  approvalType: 'manual',
  environments: ['env-a', 'env-b'],
  proxies: ['proxy-a'],
  quota: { limit: '100', interval: '1', timeUnit: 'minute' },
};

const document = (apiProducts?: object[], extra: object = {}) => {
  const parsed = parseDesiredState({
    schemaVersion: '1.1',
    generatedAt: '2026-11-30T06:00:00Z',
    generator: 'test-export',
    organization: 'my-org',
    environments: [],
    ...(apiProducts ? { apiProducts } : {}),
    ...extra,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.data;
};

const run = (
  declared: object[] | undefined,
  observed: ObservedSnapshot,
  options: Partial<DriftOptions> = {},
  extra: object = {},
) =>
  computeDrift(
    { status: 'loaded', document: document(declared, extra) },
    observed,
    {
      now: NOW,
      maxDesiredAgeHours: 48,
      compareApiProducts: true,
      ...options,
    },
  );

const OFF = { compareApiProducts: false };

describe('computeDrift: API products, switch off', () => {
  const observed = snapshot([product('unmanaged-product')], 'partial');

  it('is off by default: nothing is reported and the report is the one without products', () => {
    const report = computeDrift(
      { status: 'loaded', document: document() },
      observed,
      {
        now: NOW,
        maxDesiredAgeHours: 48,
      },
    );
    const without = computeDrift(
      { status: 'loaded', document: document() },
      snapshot(undefined),
      {
        now: NOW,
        maxDesiredAgeHours: 48,
      },
    );
    expect(report).toEqual(without);
    expect(report.findings).toEqual([]);
    expect(report.deviations).toEqual([]);
    expect(report).not.toHaveProperty('warnings');
    expect(report).not.toHaveProperty('apiProducts');
  });

  it('warns that declared products are not compared', () => {
    const report = run([FULL], observed, OFF);
    expect(report.warnings).toEqual(['api-products-not-compared']);
    expect(report.findings).toEqual([]);
    expect(report.counts.deviations).toBe(0);
  });
});

describe('computeDrift: API products, switch on', () => {
  it('is in sync when every declared attribute is equal', () => {
    const report = run([FULL], snapshot([product('product-a', FULL)]));
    expect(report.findings).toEqual([
      {
        kind: 'in-sync',
        resourceType: 'apiProduct',
        environment: null,
        name: 'product-a',
        attributes: [],
        notDeclared: [],
      },
    ]);
    expect(report.apiProducts).toEqual({ coverage: 'complete' });
    expect(report).not.toHaveProperty('warnings');
  });

  it.each([
    ['displayName', { displayName: 'Other' }, 'Other'],
    ['approvalType', { approvalType: 'auto' }, 'auto'],
    ['environments', { environments: ['env-a'] }, ['env-a']],
    ['proxies', { proxies: [] }, []],
    ['quota.limit', { quota: { ...FULL.quota, limit: '1000' } }, '1000'],
    ['quota.interval', { quota: { ...FULL.quota, interval: '2' } }, '2'],
    ['quota.timeUnit', { quota: { ...FULL.quota, timeUnit: 'hour' } }, 'hour'],
  ])(
    '%s differing gives exactly that changed entry',
    (attribute, change, actual) => {
      const report = run(
        [FULL],
        snapshot([product('product-a', { ...FULL, ...change })]),
      );
      expect(report.findings[0].kind).toBe('changed');
      expect(
        report.findings[0].attributes.map(a => [a.attribute, a.actual]),
      ).toEqual([[attribute, actual]]);
    },
  );

  it('compares lists in order, and says when only the order differs', () => {
    const report = run(
      [FULL],
      snapshot([
        product('product-a', { ...FULL, environments: ['env-b', 'env-a'] }),
      ]),
    );
    expect(report.findings[0].attributes).toEqual([
      {
        attribute: 'environments',
        expected: ['env-a', 'env-b'],
        actual: ['env-b', 'env-a'],
        hint: 'differs only in order from the observed value',
      },
    ]);
  });

  it('reports observed and not declared as unmanaged whatever coverage says, declared and not observed as missing', () => {
    const report = run(
      [{ name: 'product-b' }],
      snapshot([product('product-a')]),
      {},
      { coverage: { resourceTypes: ['proxy'] } },
    );
    expect(report.findings.map(f => [f.name, f.kind])).toEqual([
      ['product-a', 'unmanaged'],
      ['product-b', 'missing'],
    ]);
  });

  it('reports every observed product as unmanaged when the document has no apiProducts', () => {
    const report = run(undefined, snapshot([product('product-a')]));
    expect(report.findings.map(f => f.kind)).toEqual(['unmanaged']);
  });

  it('lists what the document omits under notDeclared', () => {
    const report = run(
      [{ name: 'product-a' }],
      snapshot([product('product-a', FULL)]),
    );
    expect(report.findings[0]).toMatchObject({
      kind: 'in-sync',
      notDeclared: [
        'displayName',
        'approvalType',
        'environments',
        'proxies',
        'quota.limit',
        'quota.interval',
        'quota.timeUnit',
      ],
    });
  });

  it.each([
    ['the read was refused or truncated', snapshot([], 'partial')],
    ['no product was read', snapshot(undefined)],
  ])(
    'is partial, never complete, when %s: a declared product is unknown',
    (_label, observed) => {
      const report = run([FULL], observed);
      expect(report.apiProducts).toEqual({ coverage: 'partial' });
      expect(report.deviations).toEqual(['inventory-incomplete']);
      expect(report.findings).toMatchObject([
        { kind: 'unknown', reason: 'inventory-incomplete' },
      ]);
    },
  );

  it('keeps the other resources unaffected by a partial product read', () => {
    const report = run(
      undefined,
      snapshot([], 'partial'),
      {},
      { keyValueMaps: [{ name: 'k' }] },
    );
    expect(report.findings).toMatchObject([
      { resourceType: 'keyValueMap', kind: 'missing' },
    ]);
  });

  it('can be excluded like any other item', () => {
    const report = run(undefined, snapshot([product('product-a')]), {
      exclusions: [
        { resourceType: 'apiProduct', name: 'product-a', reason: 'r' },
      ],
    });
    expect(report.findings.map(f => f.kind)).toEqual(['excluded']);
  });
});
