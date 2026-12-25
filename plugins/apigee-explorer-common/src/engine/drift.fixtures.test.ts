import fs from 'node:fs';
import path from 'node:path';
import { parseDesiredState } from '../contracts';
import type { DesiredStateDocument } from '../contracts';
import type { DriftExclusion } from '../config';
import type { ObservedSnapshot } from '../model';
import { computeDrift } from './drift';

// The synthetic organisation of fixtures/apigee (LOT-005) through the real engine: every finding of
// `expected/drift.json` must be reproduced exactly, and the four variants of `dataset.json` behave as ADR 0004
// section 5 says.

const ROOT = path.resolve(__dirname, '../../../../fixtures/apigee');
type Json = any; // fixture files are arbitrary JSON
const read = (rel: string): Json =>
  JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const dataset = read('dataset.json');
const snapshot: ObservedSnapshot = read('expected/snapshot.json');
const expectedDrift: Json[] = read('expected/drift.json');
const exclusions: DriftExclusion[] = dataset.illustrativeConfig.driftExclusions;
const NOW: string = dataset.now;
const MAX_AGE_HOURS = 48;

/**
 * `expected/declared.json` is dataset-internal (issue #78): `environments` is an object keyed by name and the header
 * `schemaVersion` and `generator` is missing. Until the fixture itself is converted, this helper gives it the shape
 * of the `desired-state` contract and nothing else; every attribute is passed through untouched. When #78 lands the
 * file is already in contract shape and the helper leaves it alone.
 */
function toContract(declared: Json): Json {
  if (Array.isArray(declared.environments)) return declared;
  return {
    schemaVersion: '1.0',
    generator: 'fixture-export',
    ...declared,
    environments: Object.entries<Json>(declared.environments).map(
      ([name, env]) => ({ name, ...env }),
    ),
  };
}

const declaredRaw = read('expected/declared.json');
const parsed = parseDesiredState(toContract(declaredRaw));
if (!parsed.ok) {
  throw new Error(
    `declared.json does not read as a desired-state document: ${JSON.stringify(
      parsed.errors,
    )}`,
  );
}
const declared: DesiredStateDocument = parsed.data;

const options = {
  now: NOW,
  maxDesiredAgeHours: MAX_AGE_HOURS,
  exclusions,
};
const run = (
  snap: ObservedSnapshot = snapshot,
  doc: DesiredStateDocument = declared,
  o = options,
) => computeDrift({ status: 'loaded', document: doc }, snap, o);

const keyOf = (f: {
  resourceType: string;
  scope?: string;
  environment: string | null;
  name: string;
}) => [f.resourceType, f.scope ?? '', f.environment ?? '', f.name].join('|');

describe('fixtures/apigee: the converted declared.json', () => {
  it('reads as a desired-state document of the contract', () => {
    expect(parsed.ok).toBe(true);
  });

  it('a stale desired state is detected from dataset.variants, not hard-coded', () => {
    const v = dataset.variants.find(
      (x: Json) => x.id === 'desired-state-stale',
    );
    expect(v.maxDesiredAgeHours).toBe(48);
    expect(v.declaredOverride.generatedAt).toBe('2026-11-20T12:00:00Z');
  });
});

describe('fixtures/apigee: computeDrift reproduces expected/drift.json', () => {
  const report = run();

  it('every finding equals the golden finding, in the golden order', () => {
    expect(report.findings).toEqual(expectedDrift);
  });

  it('has the same number of findings and one per kind and resource of the dataset cases', () => {
    expect(report.findings).toHaveLength(expectedDrift.length);
    const have = new Set(
      report.findings.map(f => `${f.kind}|${f.resourceType}`),
    );
    for (const c of dataset.cases.filter(
      (x: Json) => x.category === 'drift' && x.value !== 'unknown',
    )) {
      expect(have.has(`${c.value}|${c.resourceType}`)).toBe(true);
    }
  });

  it('each case of the dataset is found with its finding kind', () => {
    for (const c of dataset.cases.filter(
      (x: Json) => x.category === 'drift' && x.value !== 'unknown',
    )) {
      const f = report.findings.find(
        x =>
          x.resourceType === c.resourceType &&
          x.environment === c.environment &&
          x.name === c.name,
      );
      expect({ case: c.id, kind: f?.kind }).toEqual({
        case: c.id,
        kind: c.value,
      });
    }
  });

  it('carries the sourceUrl the document gives, on proxies only', () => {
    const urls = report.findings.filter(f => f.sourceUrl);
    expect(urls.length).toBeGreaterThan(0);
    for (const f of urls) {
      expect(f.resourceType).toBe('proxy');
      expect(f.sourceUrl).toBe(
        `https://git.example/my-org/iac/proxies/${f.name}`,
      );
    }
  });

  it('has no report-level deviation, the unused exclusions of expectedConfigWarnings, and the deviation counts', () => {
    expect(report.deviations).toEqual([]);
    expect(report.desiredState.status).toBe('loaded');
    expect(
      report.unusedExclusions.map(
        x => `${x.resourceType}:${x.environment}:${x.name}`,
      ),
    ).toEqual(
      dataset.expectedConfigWarnings.unusedExclusions.map(
        (x: Json) => `${x.resourceType}:${x.environment}:${x.name}`,
      ),
    );
    const deviations = expectedDrift.filter(f =>
      ['missing', 'unmanaged', 'changed'].includes(f.kind),
    ).length;
    expect(report.counts.deviations).toBe(deviations);
    expect(report.counts.byKind.deviations).toBe(deviations);
  });

  it('the notDeclared lists are in the golden findings (revision of tracking-api, the TLS attributes)', () => {
    const tracking = report.findings.find(
      f => f.name === 'tracking-api' && f.environment === 'env-dev',
    );
    expect(tracking).toMatchObject({
      kind: 'in-sync',
      notDeclared: ['revision', 'serviceAccount'],
    });
    const withLists = report.findings.filter(f => f.notDeclared.length);
    expect(withLists.length).toBe(
      expectedDrift.filter(f => f.notDeclared.length).length,
    );
  });
});

describe('fixtures/apigee: variants', () => {
  const mainKeys = expectedDrift.map(keyOf);

  it('desired-state-stale: every item is unknown and the report deviates', () => {
    const v = dataset.variants.find(
      (x: Json) => x.id === 'desired-state-stale',
    );
    const stale = {
      ...declared,
      ...v.declaredOverride,
    } as DesiredStateDocument;
    const report = run(snapshot, stale, {
      ...options,
      maxDesiredAgeHours: v.maxDesiredAgeHours,
    });
    expect(report.deviations).toEqual([v.reportDeviation]);
    expect(report.findings.map(keyOf)).toEqual(mainKeys);
    expect(report.findings.every(f => f.kind === 'unknown')).toBe(true);
    expect(report.counts.deviations).toBeGreaterThanOrEqual(1);
  });

  it('desired-state-invalid: the invalid file is rejected by the contract; every observed item is unknown', () => {
    const v = dataset.variants.find(
      (x: Json) => x.id === 'desired-state-invalid',
    );
    expect(parseDesiredState(read(v.declaredFile)).ok).toBe(false);
    const report = computeDrift({ status: 'invalid' }, snapshot, options);
    expect(report.deviations).toEqual([v.reportDeviation]);
    // what is observed: every golden item that is not a declared-only (missing) one
    expect(report.findings.map(keyOf)).toEqual(
      expectedDrift.filter(f => f.kind !== 'missing').map(keyOf),
    );
    expect(report.findings.every(f => f.kind === 'unknown')).toBe(true);
  });

  it('desired-state-absent: every observed item is unknown', () => {
    const v = dataset.variants.find(
      (x: Json) => x.id === 'desired-state-absent',
    );
    const report = computeDrift({ status: 'absent' }, snapshot, options);
    expect(report.deviations).toEqual([v.reportDeviation]);
    expect(report.findings.map(keyOf)).toEqual(
      expectedDrift.filter(f => f.kind !== 'missing').map(keyOf),
    );
    expect(report.findings.every(f => f.kind === 'unknown')).toBe(true);
  });

  it('partial-inventory: the unlisted proxy is unknown, never missing; the rest compares normally', () => {
    const v = dataset.variants.find((x: Json) => x.id === 'partial-inventory');
    // What the collector gives for the variant (LOT-005 self-test): `apis.list` omits the proxy, which stays named
    // by its deployments.
    const partial: ObservedSnapshot = {
      ...snapshot,
      coverage: v.expectedCoverage,
      unlisted: v.expectedUnlisted,
      proxies: snapshot.proxies.filter(
        p => !v.expectedUnlisted.includes(p.name),
      ),
    };
    const report = run(partial);
    expect(report.deviations).toEqual(['inventory-incomplete']);
    for (const e of v.expectedFindings) {
      const f = report.findings.find(
        x =>
          x.resourceType === e.resourceType &&
          x.environment === e.environment &&
          x.name === e.name,
      );
      expect(f).toMatchObject({ kind: e.kind, reason: e.reason });
    }
    expect(report.findings.some(f => f.kind === 'missing')).toBe(false);
    // observed items are compared exactly as in the complete case
    const golden = new Map(expectedDrift.map(f => [keyOf(f), f]));
    const compared = report.findings.filter(f => f.kind !== 'unknown');
    expect(compared).toEqual(compared.map(f => golden.get(keyOf(f))));
    // what was already unknown (a value Apigee does not report) stays so
    expect(
      report.findings.filter(f => f.kind === 'unknown').map(keyOf),
    ).toEqual(
      expectedDrift
        .filter(f => f.kind === 'missing' || f.kind === 'unknown')
        .map(keyOf),
    );
  });
});

describe('fixtures/apigee: API products', () => {
  const withProducts: ObservedSnapshot = {
    ...snapshot,
    apiProducts: read('expected/api-products.json'),
  };
  const report = run(withProducts, declared, {
    ...options,
    compareApiProducts: true,
  } as typeof options);

  it('switch off (the golden above): the declared products are only warned about', () => {
    const off = run(withProducts);
    expect(off).toEqual(run());
    expect(off.findings).toEqual(expectedDrift);
    expect(off.warnings).toEqual(['api-products-not-compared']);
  });

  it('switch on: the same findings, plus the products', () => {
    expect(
      report.findings.filter(f => f.resourceType !== 'apiProduct'),
    ).toEqual(expectedDrift);
    expect(
      report.findings
        .filter(f => f.resourceType === 'apiProduct')
        .map(f => [f.name, f.kind, f.attributes.map(a => a.attribute)]),
    ).toEqual([
      ['shop-internal', 'unmanaged', []],
      ['shop-partner', 'changed', ['approvalType', 'quota.limit']],
      ['shop-public', 'in-sync', []],
      ['shop-retired', 'missing', []],
    ]);
    expect(report.apiProducts).toEqual({ coverage: 'complete' });
  });
});
