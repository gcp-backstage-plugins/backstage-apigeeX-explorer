/* eslint-disable jest/no-standalone-expect, jest/valid-title, jest/expect-expect --
   `forSeeds` registers one `it` and runs the body once per seed inside it: the expectations are in a test. */
import { computeDrift, DriftFinding } from './drift';
import {
  DESIRED_STATE_COMPARED_RESOURCES,
  DesiredStateDocument,
  FLOW_HOOK_POINTS,
} from '../contracts';
import type { DriftExclusion } from '../config';
import type { ObservedSnapshot } from '../model';

// Property checks of ADR 0004 section 7 over generated inputs. A seeded generator (no dependency): a failure prints
// the seed, and the same seed gives the same input.

type Json = any; // generated documents
type Rnd = () => number;

function mulberry32(seed: number): Rnd {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: Rnd, lo: number, hi: number) =>
  lo + Math.floor(r() * (hi - lo + 1));
const chance = (r: Rnd, p: number) => r() < p;
const pick = <T>(r: Rnd, xs: readonly T[]): T => xs[int(r, 0, xs.length - 1)];
const subset = <T>(r: Rnd, xs: readonly T[], p = 0.5): T[] =>
  xs.filter(() => chance(r, p));
function shuffle<T>(r: Rnd, xs: readonly T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = int(r, 0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const NOW = '2026-11-30T12:00:00Z';
const ITERATIONS = 150;
const ENVS = ['env-a', 'env-b', 'env-c'];
const PROXIES = ['p1', 'p2', 'p3', 'p4', 'p5'];
const FLOWS = ['f1', 'f2', 'f3'];
const TARGETS = ['t1', 't2', 't3'];
const KVMS = ['k1', 'k2', 'k3'];

function genTargetServer(r: Rnd, name: string): Json {
  const ts: Json = {
    name,
    host: `${pick(r, ['a', 'b', 'c'])}.example`,
    port: pick(r, [80, 443, 8443]),
  };
  if (chance(r, 0.7)) ts.enabled = chance(r, 0.5);
  if (chance(r, 0.7)) ts.protocol = pick(r, ['HTTP', 'GRPC']);
  if (chance(r, 0.8)) {
    const tls: Json = {};
    if (chance(r, 0.7)) tls.enabled = chance(r, 0.5);
    if (chance(r, 0.5)) tls.clientAuthEnabled = chance(r, 0.5);
    if (chance(r, 0.5)) tls.ignoreValidationErrors = chance(r, 0.5);
    if (chance(r, 0.5)) tls.enforce = chance(r, 0.5);
    if (chance(r, 0.5))
      tls.protocols = shuffle(r, ['TLSv1.2', 'TLSv1.3']).slice(0, int(r, 1, 2));
    if (chance(r, 0.5)) tls.ciphers = subset(r, ['C1', 'C2', 'C3'], 0.7);
    if (chance(r, 0.5)) tls.keyStore = pick(r, ['ks1', 'ks2']);
    if (chance(r, 0.5)) tls.keyAlias = pick(r, ['al1', 'al2']);
    if (chance(r, 0.5)) tls.trustStore = pick(r, ['ts1', 'ts2']);
    if (chance(r, 0.5)) {
      const cn: Json = {};
      if (chance(r, 0.7)) cn.value = pick(r, ['n1.example', 'n2.example']);
      if (chance(r, 0.7)) cn.wildcardMatch = chance(r, 0.5);
      tls.commonName = cn;
    }
    ts.tls = tls;
  }
  return ts;
}

const genServiceAccount = (r: Rnd) =>
  chance(r, 0.6) ? { serviceAccount: pick(r, ['sa-a', 'sa-b']) } : {};

function genSnapshot(r: Rnd): ObservedSnapshot {
  const envs = ENVS.slice(0, int(r, 1, 3));
  const deployments: ObservedSnapshot['deployments'] = [];
  const proxyKeyValueMaps: ObservedSnapshot['proxyKeyValueMaps'] = [];
  for (const p of PROXIES) {
    for (const e of envs)
      if (chance(r, 0.5))
        deployments.push({
          kind: 'proxy',
          name: p,
          environment: e,
          revision: String(int(r, 1, 5)),
          ...genServiceAccount(r),
        });
    if (chance(r, 0.4))
      proxyKeyValueMaps.push({ proxy: p, name: pick(r, KVMS) });
  }
  for (const f of FLOWS)
    for (const e of envs)
      if (chance(r, 0.5))
        deployments.push({
          kind: 'sharedFlow',
          name: f,
          environment: e,
          revision: String(int(r, 1, 5)),
          ...genServiceAccount(r),
        });
  return {
    organization: 'my-org',
    collectedAt: NOW,
    coverage: chance(r, 0.3) ? 'partial' : 'complete',
    unlisted: [],
    proxies: [],
    sharedFlows: [],
    deployments,
    revisionInfo: [],
    organizationKeyValueMaps: subset(r, KVMS),
    // only proxies that are deployed: the ones deployed nowhere have their own property
    proxyKeyValueMaps: [
      ...new Map(
        proxyKeyValueMaps
          .filter(m =>
            deployments.some(d => d.kind === 'proxy' && d.name === m.proxy),
          )
          .map(m => [m.proxy + m.name, m]),
      ).values(),
    ],
    environments: envs.map(environment => ({
      environment,
      targetServers: subset(r, TARGETS).map(n => genTargetServer(r, n)),
      flowHooks: FLOW_HOOK_POINTS.map(p => ({
        hookPoint: p,
        ...(chance(r, 0.5) ? { sharedFlow: pick(r, FLOWS) } : {}),
      })),
      keyValueMaps: subset(r, KVMS),
    })),
  };
}

/** Declares every observed item with every attribute Apigee reports (the "everything managed" document). */
function desiredFrom(
  o: ObservedSnapshot,
  coverage?: Json,
): DesiredStateDocument {
  const environments = o.environments.map(e => {
    const proxies = o.deployments.filter(
      d => d.kind === 'proxy' && d.environment === e.environment,
    );
    return {
      name: e.environment,
      proxies: proxies.map(d => ({
        name: d.name,
        revision: d.revision,
        ...(d.serviceAccount ? { serviceAccount: d.serviceAccount } : {}),
        keyValueMaps: o.proxyKeyValueMaps
          .filter(m => m.proxy === d.name)
          .map(m => ({ name: m.name })),
      })),
      sharedFlows: o.deployments
        .filter(d => d.kind === 'sharedFlow' && d.environment === e.environment)
        .map(d => ({
          name: d.name,
          revision: d.revision,
          ...(d.serviceAccount ? { serviceAccount: d.serviceAccount } : {}),
        })),
      targetServers: e.targetServers.map(t => JSON.parse(JSON.stringify(t))),
      flowHooks: e.flowHooks
        .filter(h => h.sharedFlow)
        .map(h => ({ point: h.hookPoint, sharedFlow: h.sharedFlow })),
      keyValueMaps: e.keyValueMaps.map(name => ({ name })),
    };
  });
  return {
    schemaVersion: '1.0',
    generatedAt: '2026-11-30T06:00:00Z',
    generator: 'property-test',
    organization: 'my-org',
    keyValueMaps: o.organizationKeyValueMaps.map(name => ({ name })),
    environments,
    ...(coverage ? { coverage } : {}),
  } as DesiredStateDocument;
}

const OPTIONS = { now: NOW, maxDesiredAgeHours: 48 };
const run = (
  d: DesiredStateDocument,
  o: ObservedSnapshot,
  exclusions: DriftExclusion[] = [],
) =>
  computeDrift({ status: 'loaded', document: d }, o, {
    ...OPTIONS,
    exclusions,
  });

/** A value of the same type that differs from `v`. */
function mutate(v: unknown): unknown {
  if (typeof v === 'boolean') return !v;
  if (typeof v === 'number') return v + 1;
  if (Array.isArray(v)) return [...v, 'extra'];
  return `${v}x`;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Runs a property over seeds; the failing seed is in the message. */
function forSeeds(name: string, body: (r: Rnd, seed: number) => void) {
  it(name, () => {
    for (let seed = 1; seed <= ITERATIONS; seed++) {
      try {
        body(mulberry32(seed), seed);
      } catch (error) {
        (error as Error).message = `seed ${seed}: ${(error as Error).message}`;
        throw error;
      }
    }
  });
}

const key = (f: DriftFinding) =>
  [f.resourceType, f.scope ?? '', f.environment ?? '', f.name].join('|');

describe('computeDrift: properties', () => {
  forSeeds(
    'desired == observed on every attribute: every finding in sync, 0 deviations',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const report = run(desiredFrom(o), o);
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings.every(f => f.kind === 'in-sync')).toBe(true);
      expect(report.counts.deviations).toBe(0);
      expect(report.deviations).toEqual([]);
    },
  );

  forSeeds(
    'declaring fewer attributes never creates a deviation (not managed)',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const d: Json = desiredFrom(o);
      for (const env of d.environments) {
        for (const p of env.proxies) if (chance(r, 0.5)) delete p.revision;
        for (const s of env.sharedFlows) if (chance(r, 0.5)) delete s.revision;
        for (const h of env.flowHooks) if (chance(r, 0.5)) delete h.sharedFlow;
        for (const t of env.targetServers)
          for (const k of ['host', 'port', 'enabled', 'protocol', 'tls'])
            if (chance(r, 0.4)) delete t[k];
      }
      const report = run(d, o);
      expect(report.findings.every(f => f.kind === 'in-sync')).toBe(true);
      expect(report.counts.deviations).toBe(0);
    },
  );

  forSeeds(
    'every observed item that is neither declared nor excluded is unmanaged, coverage and partiality notwithstanding',
    r => {
      const o = genSnapshot(r);
      const d: Json = desiredFrom(o, {
        environments: subset(r, ENVS),
        resourceTypes: subset(r, Object.keys(DESIRED_STATE_COMPARED_RESOURCES)),
      });
      // drop declarations at random, whole arrays included
      const dropped = new Set<string>();
      for (const env of d.environments) {
        const e = env.name;
        for (const [coll, type] of [
          ['proxies', 'proxy'],
          ['sharedFlows', 'sharedFlow'],
          ['targetServers', 'targetServer'],
        ] as const) {
          if (chance(r, 0.2)) {
            for (const x of env[coll])
              dropped.add([type, '', e, x.name].join('|'));
            delete env[coll];
          } else {
            env[coll] = env[coll].filter((x: Json) => {
              const keep = chance(r, 0.6);
              if (!keep) dropped.add([type, '', e, x.name].join('|'));
              return keep;
            });
          }
        }
        if (chance(r, 0.3)) {
          for (const h of env.flowHooks)
            dropped.add(['flowHook', '', e, h.point].join('|'));
          delete env.flowHooks;
        }
      }
      const report = run(d, o);
      const byKey = new Map(report.findings.map(f => [key(f), f]));
      for (const k of dropped) {
        const f = byKey.get(k);
        expect(f).toBeDefined();
        expect(f!.kind).toBe('unmanaged');
      }
      // and nothing is missing or silently skipped: one finding per distinct item
      expect(byKey.size).toBe(report.findings.length);
    },
  );

  forSeeds(
    'every observed key value map, at every scope, that is not declared is unmanaged (a declared one is in sync)',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      // proxies whose maps are listed although they are deployed nowhere, as well
      for (const p of ['ghost-1', 'ghost-2'])
        if (chance(r, 0.5))
          o.proxyKeyValueMaps.push({ proxy: p, name: pick(r, KVMS) });
      const d: Json = desiredFrom(o);
      const keep = (xs: Json[]) => xs.filter(() => chance(r, 0.5));
      d.keyValueMaps = keep(d.keyValueMaps);
      for (const env of d.environments) {
        env.keyValueMaps = keep(env.keyValueMaps);
        for (const p of env.proxies) p.keyValueMaps = keep(p.keyValueMaps);
      }
      // a declared map of a proxy deployed nowhere
      const ghostMaps = o.proxyKeyValueMaps.filter(m =>
        m.proxy.startsWith('ghost'),
      );
      if (ghostMaps.length && d.environments.length && chance(r, 0.5)) {
        d.environments[0].proxies.push({
          name: ghostMaps[0].proxy,
          keyValueMaps: [{ name: ghostMaps[0].name }],
        });
      }
      const deployedIn = (p: string) =>
        o.deployments
          .filter(x => x.kind === 'proxy' && x.name === p)
          .map(x => x.environment);
      const proxyKey = (p: string, name: string, env: string) =>
        ['keyValueMap', 'proxy', env, `${p}/${name}`].join('|');
      const observedKeys = new Set<string>();
      const declaredKeys = new Set<string>();
      for (const m of o.organizationKeyValueMaps)
        observedKeys.add(['keyValueMap', 'organization', '', m].join('|'));
      for (const e of o.environments)
        for (const m of e.keyValueMaps)
          observedKeys.add(
            ['keyValueMap', 'environment', e.environment, m].join('|'),
          );
      for (const m of o.proxyKeyValueMaps) {
        const where = deployedIn(m.proxy);
        for (const e of where.length ? where : [''])
          observedKeys.add(proxyKey(m.proxy, m.name, e));
      }
      for (const m of d.keyValueMaps)
        declaredKeys.add(['keyValueMap', 'organization', '', m.name].join('|'));
      for (const env of d.environments) {
        for (const m of env.keyValueMaps)
          declaredKeys.add(
            ['keyValueMap', 'environment', env.name, m.name].join('|'),
          );
        for (const p of env.proxies)
          for (const m of p.keyValueMaps ?? []) {
            const where = deployedIn(p.name);
            if (where.includes(env.name))
              declaredKeys.add(proxyKey(p.name, m.name, env.name));
            else if (!where.length)
              declaredKeys.add(proxyKey(p.name, m.name, ''));
          }
      }
      const report = run(d, o);
      const byKey = new Map(report.findings.map(f => [key(f), f]));
      for (const k of observedKeys) {
        expect(byKey.get(k)?.kind).toBe(
          declaredKeys.has(k) ? 'in-sync' : 'unmanaged',
        );
      }
      // no finding for a declared map that is not observed where its proxy is not deployed
      const kvm = report.findings.filter(f => f.resourceType === 'keyValueMap');
      expect(
        kvm.every(f => observedKeys.has(key(f)) || f.kind === 'missing'),
      ).toBe(true);
    },
  );

  forSeeds(
    'an exclusion by name turns exactly the unmanaged it names into excluded, which is no deviation',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const d: Json = desiredFrom(o);
      for (const env of d.environments) env.proxies = env.proxies.slice(0, 1);
      const before = run(d, o);
      const unmanaged = before.findings.filter(
        f => f.kind === 'unmanaged' && f.resourceType === 'proxy',
      );
      if (!unmanaged.length) return;
      const target = pick(r, unmanaged);
      const ex: DriftExclusion = {
        resourceType: 'proxy',
        environment: target.environment!,
        name: target.name,
        reason: 'reason',
      };
      const after = run(d, o, [ex]);
      const changed = after.findings.filter(
        (f, i) => f.kind !== before.findings[i].kind,
      );
      expect(changed.map(key)).toEqual([key(target)]);
      expect(changed[0].kind).toBe('excluded');
      expect(changed[0].reason).toBe('reason');
      expect(after.counts.deviations).toBe(before.counts.deviations - 1);
      expect(after.unusedExclusions).toEqual([]);
    },
  );

  forSeeds(
    'changing exactly one compared attribute of one target server gives exactly one changed entry for it',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const withTs = o.environments.filter(e => e.targetServers.length);
      if (!withTs.length) return;
      const env = pick(r, withTs);
      const ts = pick(r, env.targetServers);
      const d: Json = desiredFrom(o);
      const dts = d.environments
        .find((e: Json) => e.name === env.environment)
        .targetServers.find((t: Json) => t.name === ts.name);
      const attrs =
        DESIRED_STATE_COMPARED_RESOURCES.targetServer.attributes.filter(a => {
          const v = a.split('.').reduce((x: Json, k) => x?.[k], dts);
          return v !== undefined;
        });
      const attribute = pick(r, attrs);
      const path = attribute.split('.');
      const holder = path.slice(0, -1).reduce((x: Json, k) => x[k], dts);
      const last = path[path.length - 1];
      const original = holder[last];
      holder[last] = mutate(original);
      const report = run(d, o);
      const changed = report.findings.filter(f => f.kind === 'changed');
      expect(changed).toHaveLength(1);
      expect(changed[0].name).toBe(ts.name);
      expect(changed[0].environment).toBe(env.environment);
      expect(changed[0].attributes).toEqual([
        { attribute, expected: holder[last], actual: original },
      ]);
      expect(
        report.findings
          .filter(f => f.kind !== 'changed')
          .every(f => f.kind === 'in-sync'),
      ).toBe(true);
      expect(report.counts.deviations).toBe(1);
    },
  );

  forSeeds(
    'changing one proxy, shared flow revision or flow hook gives exactly one changed entry',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const d: Json = desiredFrom(o);
      const candidates: Array<{ item: Json; attribute: string }> = [];
      for (const env of d.environments) {
        for (const p of env.proxies)
          candidates.push({ item: p, attribute: 'revision' });
        for (const s of env.sharedFlows)
          candidates.push({ item: s, attribute: 'revision' });
        for (const h of env.flowHooks)
          candidates.push({ item: h, attribute: 'sharedFlow' });
      }
      if (!candidates.length) return;
      const { item, attribute } = pick(r, candidates);
      const original = item[attribute];
      item[attribute] = `${original}x`;
      const report = run(d, o);
      const changed = report.findings.filter(f => f.kind === 'changed');
      expect(changed).toHaveLength(1);
      expect(changed[0].attributes).toEqual([
        { attribute, expected: `${original}x`, actual: original },
      ]);
      expect(report.counts.deviations).toBe(1);
    },
  );

  forSeeds('the report does not depend on the order of the input arrays', r => {
    const o = genSnapshot(r);
    const d: Json = desiredFrom(o);
    for (const env of d.environments) env.proxies = env.proxies.slice(1);
    const exclusions: DriftExclusion[] = [
      { resourceType: 'proxy', pattern: 'p1', reason: 'a' },
      { resourceType: 'sharedFlow', name: 'nothing', reason: 'b' },
    ];
    const expected = run(d, o, exclusions);
    const o2 = clone(o);
    o2.deployments = shuffle(r, o2.deployments);
    o2.proxyKeyValueMaps = shuffle(r, o2.proxyKeyValueMaps);
    o2.organizationKeyValueMaps = shuffle(r, o2.organizationKeyValueMaps);
    for (const e of o2.environments) {
      e.targetServers = shuffle(r, e.targetServers);
      e.flowHooks = shuffle(r, e.flowHooks);
      e.keyValueMaps = shuffle(r, e.keyValueMaps);
    }
    const d2: Json = clone(d);
    for (const env of d2.environments) {
      env.proxies = shuffle(r, env.proxies);
      env.sharedFlows = shuffle(r, env.sharedFlows);
      env.targetServers = shuffle(r, env.targetServers);
      env.flowHooks = shuffle(r, env.flowHooks);
      env.keyValueMaps = shuffle(r, env.keyValueMaps);
    }
    expect(run(d2, o2, exclusions)).toEqual(expected);
  });

  forSeeds(
    'with a partial snapshot no declared item is missing, and no observed item is lost',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'partial';
      const d: Json = desiredFrom(o);
      for (const env of d.environments) {
        env.proxies.push({ name: 'declared-only' });
        env.targetServers.push({ name: 'declared-only-target' });
      }
      const report = run(d, o);
      expect(report.deviations).toContain('inventory-incomplete');
      expect(report.findings.some(f => f.kind === 'missing')).toBe(false);
      expect(
        report.findings.filter(f => f.kind === 'unknown').length,
      ).toBeGreaterThanOrEqual(d.environments.length * 2);
    },
  );

  forSeeds(
    'a stale, invalid or absent desired state: every finding unknown, a deviation, nothing else',
    r => {
      const o = genSnapshot(r);
      o.coverage = 'complete';
      const d = desiredFrom(o);
      const stale = computeDrift({ status: 'loaded', document: d }, o, {
        ...OPTIONS,
        maxDesiredAgeHours: 1,
      });
      const invalid = computeDrift({ status: 'invalid' }, o, OPTIONS);
      const absent = computeDrift({ status: 'absent' }, o, OPTIONS);
      for (const [rep, dev] of [
        [stale, 'desired-state-stale'],
        [invalid, 'desired-state-invalid'],
        [absent, 'desired-state-absent'],
      ] as const) {
        expect(rep.deviations).toEqual([dev]);
        expect(rep.findings.every(f => f.kind === 'unknown')).toBe(true);
        expect(rep.counts.findingDeviations).toBe(0);
        expect(rep.counts.deviations).toBe(1);
      }
    },
  );
});
