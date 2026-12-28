import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'node:fs';
import path from 'node:path';
import { parseDesiredState } from '../contracts';
import { validateRaw } from './rawSchemas';
import {
  normalizeSnapshot,
  normalizeUsage,
  RawOrganization,
} from './normalize';
import type { ObservedSnapshot, TargetServer } from './types';

// Self-test of fixtures/apigee (issue #11): every raw response parses with the strict schemas written from the REST
// reference, the dataset index covers every finding and status of ADR 0004, the expected results are consistent with
// the raw responses, and nothing depends on the wall clock or looks like a real value.

const ROOT = path.resolve(__dirname, '../../../../fixtures/apigee');
const DAY = 86_400_000;

const KIND_NAMES =
  /^(environments|apiproducts|apis|sharedflows|deployments|keyvaluemaps|targetservers|flowhooks|stats)\.(revisions\.)?(list|get)$/;

type Json = any; // fixture files are arbitrary JSON, checked by the schemas below

const read = (rel: string): Json =>
  JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

function listFiles(dir: string): string[] {
  return fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap(e => {
      const rel = path.posix.join(dir, e.name);
      return e.isDirectory() ? listFiles(rel) : [rel];
    });
}

const dataset: Json = read('dataset.json');
const NOW = Date.parse(dataset.now);

function rawOrganization(
  overrides: Record<string, string> = {},
): RawOrganization {
  const byKind = (kind: string, pred: (f: Json) => boolean = () => true) =>
    dataset.files.filter((f: Json) => f.kind === kind && !f.variant && pred(f));
  const one = (kind: string, pred?: (f: Json) => boolean): Json => {
    const f = byKind(kind, pred)[0];
    return read(overrides[kind] ?? f.path);
  };
  const proxyKvms: Record<string, string[]> = {};
  for (const f of byKind('keyvaluemaps.list', x => x.scope === 'proxy')) {
    proxyKvms[f.proxy] = read(f.path);
  }
  return {
    organization: dataset.organization,
    apisList: one('apis.list'),
    sharedFlowsList: one('sharedflows.list'),
    deploymentsList: one('deployments.list', f => !f.sharedFlows),
    sharedFlowDeploymentsList: one('deployments.list', f => f.sharedFlows),
    revisions: byKind('apis.revisions.get').map((f: Json) => read(f.path)),
    organizationKeyValueMaps: one(
      'keyvaluemaps.list',
      f => f.scope === 'organization',
    ),
    proxyKeyValueMaps: proxyKvms,
    environments: dataset.environments.map((env: string) => ({
      environment: env,
      targetServers: read(
        byKind('targetservers.list', f => f.environment === env)[0].path,
      ).map((name: string) =>
        read(
          byKind(
            'targetservers.get',
            f => f.environment === env && f.path.endsWith(`/${name}.json`),
          )[0].path,
        ),
      ),
      flowHooks: read(
        byKind('flowhooks.list', f => f.environment === env)[0].path,
      ).map((pt: string) =>
        read(
          byKind(
            'flowhooks.get',
            f => f.environment === env && f.path.endsWith(`/${pt}.json`),
          )[0].path,
        ),
      ),
      keyValueMaps: read(
        byKind(
          'keyvaluemaps.list',
          f => f.scope === 'environment' && f.environment === env,
        )[0].path,
      ),
    })),
  };
}

// ---------------------------------------------------------------------------------------------- checks

/** Every problem found in the dataset, as `file: message`; empty when the fixtures are consistent. */
function selfTest(): string[] {
  const problems: string[] = [];
  const listed = new Set<string>(dataset.files.map((f: Json) => f.path));

  // 1. every raw response parses with its schema, naming file and path
  for (const f of dataset.files) {
    if (!fs.existsSync(path.join(ROOT, f.path))) {
      problems.push(`${f.path}: listed in dataset.json but missing`);
      continue;
    }
    for (const e of validateRaw(f.kind, read(f.path)))
      problems.push(`${f.path}: ${e}`);
  }
  // 2. no raw file is missing from the index
  for (const rel of listFiles('raw')) {
    if (!listed.has(rel)) problems.push(`${rel}: not listed in dataset.json`);
  }
  // 3. requests: read-only, never the dimensions of ADR 0004 section 2, never more than 92 days
  const prefix = `/v1/organizations/${dataset.organization}`;
  for (const f of dataset.files) {
    const { method, path: p, query = {} } = f.request;
    if (method !== 'GET')
      problems.push(`${f.path}: request method ${method} is not GET`);
    if (!p.startsWith(prefix))
      problems.push(`${f.path}: request path ${p} is outside ${prefix}`);
    if (/keyvaluemaps\/.+\/entries|\/entries/.test(p))
      problems.push(`${f.path}: reads KVM entries`);
    if (f.kind === 'stats.get') {
      // the one dimension, or none: the total of the environment
      if (!p.endsWith('/stats/apiproxy') && !p.endsWith('/stats/'))
        problems.push(`${f.path}: stats dimension must be apiproxy or none`);
      if (query.timeUnit !== 'day')
        problems.push(`${f.path}: timeUnit must be day`);
      if (query.select !== 'sum(message_count),sum(is_error)')
        problems.push(`${f.path}: unexpected select`);
      const m =
        /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)~(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)$/.exec(
          query.timeRange ?? '',
        );
      if (!m) {
        problems.push(
          `${f.path}: timeRange is not "MM/dd/yyyy HH:mm~MM/dd/yyyy HH:mm"`,
        );
      } else {
        const start = Date.UTC(+m[3], +m[1] - 1, +m[2], +m[4], +m[5]);
        const end = Date.UTC(+m[8], +m[6] - 1, +m[7], +m[9], +m[10]);
        if (end - start > 92 * DAY)
          problems.push(`${f.path}: range spans more than 92 days`);
        if (end > NOW) problems.push(`${f.path}: range ends after dataset.now`);
      }
    }
  }
  const all = [...listFiles('raw'), 'dataset.json', ...listFiles('expected')];
  for (const rel of all) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (/proxy_pathsuffix|proxy_basepath/.test(text))
      problems.push(`${rel}: names a dimension ADR 0004 section 2 forbids`);
    // 4. nothing that looks like a secret or a real value (independent of the genericity guard)
    if (
      /-----BEGIN|AIza[0-9A-Za-z_-]{10}|ya29\.|private_key|gserviceaccount|Bearer |client_secret/.test(
        text,
      )
    ) {
      problems.push(`${rel}: looks like a secret`);
    }
    for (const h of text.match(/\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\b/g) ??
      []) {
      if (/^\d+(\.\d+)*$/.test(h)) continue; // numbers such as 1234.0
      if (/^v?\d+\.\d+/.test(h)) continue;
      if (
        !/(^|\.)example(\.com|\.org)?$/.test(h) &&
        !/\.json$/.test(h) &&
        !KIND_NAMES.test(h) &&
        h !== 'tls.enabled' &&
        !h.startsWith('tls.') &&
        !h.startsWith('sum')
      ) {
        problems.push(
          `${rel}: host-like value "${h}" is not under a reserved example domain`,
        );
      }
    }
    if (/@[a-z0-9-]+\./i.test(text))
      problems.push(`${rel}: contains an e-mail address`);
  }
  // 5. dates are relative to dataset.now: nothing after it, every usage bucket inside the 92-day range
  const stats = dataset.files.filter((f: Json) => f.kind === 'stats.get');
  for (const f of stats) {
    for (const env of read(f.path).environments) {
      for (const dim of env.dimensions) {
        for (const metric of dim.metrics) {
          for (const v of metric.values) {
            if (v.timestamp > NOW)
              problems.push(`${f.path}: bucket after now (${dim.name})`);
            if (v.timestamp < NOW - 92 * DAY)
              problems.push(
                `${f.path}: bucket older than 92 days (${dim.name})`,
              );
          }
        }
      }
    }
  }
  for (const f of dataset.files.filter(
    (x: Json) => x.kind === 'deployments.list',
  )) {
    for (const d of read(f.path).deployments) {
      if (Number(d.deployStartTime) > NOW)
        problems.push(`${f.path}: deployStartTime after now (${d.apiProxy})`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------- tests

describe('fixtures/apigee', () => {
  it('passes the self-test, whatever the wall clock says', () => {
    jest.useFakeTimers({ now: new Date('2001-01-01T00:00:00Z') });
    const early = selfTest();
    jest.setSystemTime(new Date('2090-01-01T00:00:00Z'));
    const late = selfTest();
    jest.useRealTimers();
    expect(early).toEqual([]);
    expect(late).toEqual(early);
  });

  it('is a synthetic organisation of the size the issue asks for', () => {
    expect(dataset.organization).toBe('my-org');
    expect(dataset.environments).toEqual(['env-dev', 'env-test', 'env-prod']);
    const apis = read(
      dataset.files.find((f: Json) => f.kind === 'apis.list' && !f.variant)
        .path,
    );
    expect(apis.proxies.length).toBeGreaterThanOrEqual(40);
    expect(
      read('expected/snapshot.json').sharedFlows.length,
    ).toBeGreaterThanOrEqual(5);
    expect(Number.isNaN(NOW)).toBe(false);
  });

  describe('dataset index', () => {
    const KINDS = [
      'missing',
      'unmanaged',
      'changed',
      'in-sync',
      'excluded',
      'unknown',
    ];
    const rules: string[] = dataset.illustrativeConfig.dormancy.rules.map(
      (r: Json) => r.id,
    );
    const STATUSES = [...rules, 'active', 'exempt', 'unknown'];
    const casesOf = (category: string) =>
      dataset.cases.filter((c: Json) => c.category === category);

    it('has at least one case for every drift finding kind of ADR 0004', () => {
      expect(new Set(casesOf('drift').map((c: Json) => c.value))).toEqual(
        new Set(KINDS),
      );
    });

    it('has at least one case for every dormancy status of ADR 0004', () => {
      expect(new Set(casesOf('dormancy').map((c: Json) => c.value))).toEqual(
        new Set(STATUSES),
      );
    });

    it('has a case for each configuration warning and the stale-run variant of ADR 0004', () => {
      expect(new Set(casesOf('config').map((c: Json) => c.value))).toEqual(
        new Set([
          'unused-exclusion',
          'undefined-exception-class',
          'usage-run-stale',
        ]),
      );
    });

    it('has a proxy deployed nowhere and a shared-flow deployment', () => {
      const raw = rawOrganization();
      const deployed = new Set(
        raw.deploymentsList.deployments?.map(d => d.apiProxy),
      );
      expect(deployed.has('undeployed-api')).toBe(false);
      expect(raw.apisList.proxies?.some(p => p.name === 'undeployed-api')).toBe(
        true,
      );
      expect(raw.sharedFlowDeploymentsList.deployments?.length).toBeGreaterThan(
        0,
      );
    });

    it('proves each drift case against the findings and each dormancy case against the verdicts', () => {
      const findings: Json[] = read('expected/drift.json');
      const usage: Json[] = read('expected/usage.json');
      const partial = dataset.variants.find(
        (v: Json) => v.id === 'partial-inventory',
      );
      const problems: string[] = [];
      for (const c of dataset.cases) {
        if (c.category === 'drift') {
          // an unknown comes from the partial inventory, or from a value Apigee does not report
          const pool =
            c.value === 'unknown'
              ? [...partial.expectedFindings, ...findings]
              : findings;
          const hit = pool.find(
            (f: Json) =>
              f.kind === c.value &&
              f.resourceType === c.resourceType &&
              f.environment === c.environment &&
              (f.name === c.name || f.name.endsWith(`/${c.name}`)),
          );
          if (!hit)
            problems.push(`${c.id}: no ${c.value} finding for ${c.name}`);
        }
        if (c.category === 'config') {
          const known = [
            'unused-exclusion',
            'undefined-exception-class',
            'usage-run-stale',
          ];
          if (!known.includes(c.value))
            problems.push(`${c.id}: unknown configuration case ${c.value}`);
        }
        if (c.category === 'dormancy') {
          const hit = usage.find(
            u => u.environment === c.environment && u.proxy === c.name,
          );
          if (hit?.status !== c.value) {
            problems.push(
              `${c.id}: verdict ${hit?.status}, case says ${c.value}`,
            );
          }
        }
      }
      expect(problems).toEqual([]);
    });
  });

  describe('expected normalised results', () => {
    it('the expected snapshot is what the raw responses normalise to', () => {
      const snapshot = normalizeSnapshot(rawOrganization(), dataset.now);
      expect(snapshot).toEqual(read('expected/snapshot.json'));
      expect(snapshot.coverage).toBe('complete');
    });

    // Read only behind `drift.compareApiProducts`: the snapshot above has none.
    it('the expected API products are what the list normalises to', () => {
      const file = dataset.files.find(
        (f: Json) => f.kind === 'apiproducts.list',
      );
      const snapshot = normalizeSnapshot(
        {
          ...rawOrganization(),
          apiProducts: { response: read(file.path), complete: true },
        },
        dataset.now,
      );
      expect(snapshot.apiProducts).toEqual(read('expected/api-products.json'));
    });

    it('a list that omits a proxy named by a deployment gives a partial snapshot', () => {
      const v = dataset.variants.find(
        (x: Json) => x.id === 'partial-inventory',
      );
      const snapshot = normalizeSnapshot(
        rawOrganization({ 'apis.list': v.rawOverride['apis.list'] }),
        dataset.now,
      );
      expect(snapshot.coverage).toBe(v.expectedCoverage);
      expect(snapshot.unlisted).toEqual(v.expectedUnlisted);
    });

    it('the expected usage series are what the stats responses normalise to', () => {
      const series = dataset.environments.flatMap((env: string) => {
        const f = dataset.files.find(
          (x: Json) => x.kind === 'stats.get' && x.environment === env,
        );
        return f ? normalizeUsage(env, read(f.path)) : [];
      });
      expect(series).toEqual(read('expected/usage-series.json').series);
    });
  });

  describe('expected verdicts', () => {
    const usage: Json[] = read('expected/usage.json');
    const usageFile: Json = read('expected/usage-series.json');
    const series: Json[] = usageFile.series;
    const snapshot: ObservedSnapshot = read('expected/snapshot.json');
    const config = dataset.illustrativeConfig;
    const classes: Record<string, Json> = config.dormancy.exceptions;
    const dayOf = (iso: string) =>
      Math.floor((NOW - Date.parse(`${iso}T00:00:00Z`)) / DAY);
    const who = (u: Json) => `${u.environment}/${u.proxy}`;
    /** Age of the deployment in whole days, from the snapshot and `dataset.now`; undefined without a start time. */
    const deployedDays = (u: Json): number | undefined => {
      const start = snapshot.deployments.find(
        d =>
          d.kind === 'proxy' &&
          d.name === u.proxy &&
          d.environment === u.environment,
      )?.deployStartTime;
      return start === undefined
        ? undefined
        : Math.floor((NOW - Date.parse(start)) / DAY);
    };

    it('window sums, last call date and coverage follow from the daily buckets', () => {
      for (const u of usage) {
        const s = series.find(
          x => x.environment === u.environment && x.proxy === u.proxy,
        );
        const coverage = u.dataCoverageDays;
        for (const w of dataset.windows) {
          const days = (s?.days ?? []).filter(
            (d: Json) => dayOf(d.date) < w && dayOf(d.date) < coverage,
          );
          expect({ who: `${who(u)}/${w}`, ...u.windows[String(w)] }).toEqual({
            who: `${who(u)}/${w}`,
            requests: days.reduce((a: number, d: Json) => a + d.requests, 0),
            errors: days.reduce((a: number, d: Json) => a + d.errors, 0),
          });
        }
        // the last call is the last day with traffic: a zero bucket is not a call
        const lastBucket = (s?.days ?? []).find(
          (d: Json) => d.requests > 0,
        )?.date;
        const persisted = dataset.lastSeen.find(
          (l: Json) => l.environment === u.environment && l.proxy === u.proxy,
        )?.date;
        expect({ who: who(u), last: u.lastCallDate }).toEqual({
          who: who(u),
          last: lastBucket ?? persisted ?? null,
        });
        const run = usageFile.runs.find(
          (r: Json) => r.environment === u.environment,
        );
        expect(run.dataCoverageDays).toBe(coverage);
      }
    });

    it('each status is the one the rules of ADR 0004 section 6 give (independent re-derivation)', () => {
      const problems: string[] = [];
      for (const u of usage) {
        const exc = config.exceptionAssignments.find(
          (e: Json) => e.proxy === u.proxy,
        );
        const cls = exc ? classes[exc.lifecycleException] : undefined;
        const expired = Boolean(exc?.expiresAt && exc.expiresAt < dataset.now);
        const applied = cls && !expired ? cls : undefined;
        const run = usageFile.runs.find(
          (r: Json) => r.environment === u.environment,
        );
        const age = deployedDays(u);
        const total = (w: number) => u.windows[String(w)];
        /** Does rule r match over window w (its own, or the override)? undefined: the data cannot say. */
        const matches = (r: Json, w: number): boolean | undefined => {
          if (u.dataCoverageDays >= w) {
            const { requests, errors } = total(w);
            if (r.maxRequests !== undefined) return requests <= r.maxRequests;
            return (
              requests > 0 &&
              requests >= r.minRequests &&
              errors / requests >= r.minErrorRate
            );
          }
          if (r.maxRequests === undefined) return undefined;
          const seen = u.lastCallDate && dayOf(u.lastCallDate) < w;
          // evidence that it cannot match: more requests than allowed, or (zero allowed) a last call in the window
          return total(w).requests > r.maxRequests ||
            (r.maxRequests === 0 && seen)
            ? false
            : undefined;
        };
        const evaluate = (
          skip: string[] | 'all',
          override?: number,
        ): { status: string; rule?: string } => {
          if (run.status === 'failed') return { status: 'unknown' };
          let held = false;
          for (const r of config.dormancy.rules) {
            if (
              skip === 'all' ||
              skip.includes(r.id) ||
              (r.environments && !r.environments.includes(u.environment))
            ) {
              continue;
            }
            const own = matches(r, r.windowDays);
            // an override window the data does not cover makes the rule not match, never unknown
            const extra =
              override === undefined
                ? true
                : u.dataCoverageDays >= override &&
                  matches(r, override) === true;
            // a grace period that cannot be checked (no deploy start time) leaves the rule undecided, never matched
            let grace: boolean | undefined = true;
            // a "no call" rule also wants the proxy deployed for its whole window (dormancy.too-recent)
            const needed =
              r.maxRequests === undefined
                ? r.minDeployedDays
                : Math.max(r.windowDays, r.minDeployedDays ?? 0);
            if (needed !== undefined)
              grace = age === undefined ? undefined : age >= needed;
            if (own && extra && grace === false) held = true;
            if (own === undefined) return { status: 'unknown', rule: r.id };
            if (own && extra && grace === undefined)
              return { status: 'unknown', rule: r.id };
            if (own && extra && grace) return { status: r.id };
          }
          return { status: held ? 'unknown' : 'active' };
        };
        const base = evaluate([]);
        const withExc = applied
          ? evaluate(applied.skipRules ?? [], applied.windowDaysOverride)
          : base;
        let status = withExc.status;
        if (
          applied &&
          !['active', 'unknown'].includes(base.status) &&
          base.status !== withExc.status
        ) {
          status = 'exempt';
        }
        if (status !== u.status)
          problems.push(`${who(u)}: ${u.status}, re-derived ${status}`);
        const silenced = status === 'exempt' ? base.status : undefined;
        if (silenced !== u.silencedRule)
          problems.push(
            `${who(u)}: silenced ${u.silencedRule}, re-derived ${silenced}`,
          );
      }
      expect(problems).toEqual([]);
    });

    it('derives the deploy age from the snapshot: the grace period is not read from the expected verdicts', () => {
      const entry = usage.find(
        u => u.proxy === 'new-api' && u.environment === 'env-prod',
      );
      expect(entry).toBeDefined();
      expect(deployedDays(entry!)).toBe(10);
      expect(Object.keys(entry!)).not.toContain('deployedDays');
    });

    it('proves the configuration cases: undefined exception class, unused exclusion, stale usage run', () => {
      const warnings = dataset.expectedConfigWarnings;
      const undefinedClasses = config.exceptionAssignments
        .filter((e: Json) => !classes[e.lifecycleException])
        .map((e: Json) => `${e.proxy}:${e.lifecycleException}`);
      expect(undefinedClasses).toEqual(
        warnings.undefinedExceptionClasses.map(
          (w: Json) => `${w.proxy}:${w.class}`,
        ),
      );
      const excluded: Json[] = read('expected/drift.json').filter(
        (f: Json) => f.kind === 'excluded',
      );
      const unused = config.driftExclusions.filter(
        (x: Json) =>
          !excluded.some(
            f =>
              f.resourceType === x.resourceType &&
              f.name === x.name &&
              f.environment === x.environment,
          ),
      );
      expect(
        unused.map((x: Json) => `${x.resourceType}:${x.environment}:${x.name}`),
      ).toEqual(
        warnings.unusedExclusions.map(
          (x: Json) => `${x.resourceType}:${x.environment}:${x.name}`,
        ),
      );
      const stale = dataset.variants.find(
        (v: Json) => v.id === 'usage-run-stale',
      );
      const run = usageFile.runs.find(
        (r: Json) => r.environment === stale.environment,
      );
      const hours = (iso: string) => (NOW - Date.parse(iso)) / 3_600_000;
      expect(hours(run.lastRunAt)).toBeLessThanOrEqual(
        config.usageToleranceHours,
      );
      expect(hours(stale.lastRunAt)).toBeGreaterThan(
        config.usageToleranceHours,
      );
      expect(stale.allItems).toBe('unknown');
    });
  });

  describe('expected drift findings', () => {
    const findings: Json[] = read('expected/drift.json');
    const declared: Json = read('expected/declared.json');
    const snapshot: ObservedSnapshot = read('expected/snapshot.json');
    const exclusions: Json[] = dataset.illustrativeConfig.driftExclusions;
    const TS_ATTRS = [
      'host',
      'port',
      'enabled',
      'protocol',
      'tls.enabled',
      'tls.clientAuthEnabled',
      'tls.ignoreValidationErrors',
      'tls.enforce',
      'tls.protocols',
      'tls.ciphers',
      'tls.keyStore',
      'tls.keyAlias',
      'tls.trustStore',
      'tls.commonName.value',
      'tls.commonName.wildcardMatch',
    ];
    const flat = (t: TargetServer | Json): Record<string, unknown> => {
      const out: Record<string, unknown> = { host: t.host, port: t.port };
      if (t.enabled !== undefined) out.enabled = t.enabled;
      if (t.protocol !== undefined) out.protocol = t.protocol;
      for (const [k, v] of Object.entries(t.tls ?? {})) {
        if (k === 'commonName') {
          const cn = v as Json;
          if (cn.value !== undefined) out['tls.commonName.value'] = cn.value;
          if (cn.wildcardMatch !== undefined)
            out['tls.commonName.wildcardMatch'] = cn.wildcardMatch;
        } else {
          out[`tls.${k}`] = v;
        }
      }
      return out;
    };
    const keyOf = (f: Json) =>
      [f.resourceType, f.scope ?? '', f.environment ?? '', f.name].join('|');

    const deploymentAttributes = (d: Json): Record<string, unknown> =>
      JSON.parse(
        JSON.stringify({
          revision: d.revision,
          serviceAccount: d.serviceAccount,
        }),
      );

    /** What each side holds, as `key -> attributes`, derived from the snapshot and the declared state only. */
    function sides() {
      const obs = new Map<string, Record<string, unknown>>();
      const dec = new Map<string, Record<string, unknown>>();
      const k = (rt: string, scope: string, env: string | null, name: string) =>
        [rt, scope, env ?? '', name].join('|');
      for (const d of snapshot.deployments) {
        obs.set(k(d.kind, '', d.environment, d.name), {
          revision: d.revision,
          ...(d.serviceAccount
            ? { serviceAccount: d.serviceAccount }
            : undefined),
        });
      }
      for (const e of snapshot.environments) {
        for (const t of e.targetServers)
          obs.set(k('targetServer', '', e.environment, t.name), flat(t));
        for (const h of e.flowHooks) {
          if (h.sharedFlow)
            obs.set(k('flowHook', '', e.environment, h.hookPoint), {
              sharedFlow: h.sharedFlow,
            });
        }
        for (const m of e.keyValueMaps)
          obs.set(k('keyValueMap', 'environment', e.environment, m), {});
        for (const p of snapshot.proxyKeyValueMaps) {
          if (
            snapshot.deployments.some(
              d =>
                d.kind === 'proxy' &&
                d.name === p.proxy &&
                d.environment === e.environment,
            )
          ) {
            obs.set(
              k('keyValueMap', 'proxy', e.environment, `${p.proxy}/${p.name}`),
              {},
            );
          }
        }
      }
      for (const m of snapshot.organizationKeyValueMaps)
        obs.set(k('keyValueMap', 'organization', null, m), {});
      for (const m of declared.keyValueMaps)
        dec.set(k('keyValueMap', 'organization', null, m.name), {});
      for (const e of declared.environments as Json[]) {
        const env: string = e.name;
        for (const p of e.proxies) {
          dec.set(k('proxy', '', env, p.name), deploymentAttributes(p));
          for (const m of p.keyValueMaps ?? [])
            dec.set(k('keyValueMap', 'proxy', env, `${p.name}/${m.name}`), {});
        }
        for (const s of e.sharedFlows)
          dec.set(k('sharedFlow', '', env, s.name), deploymentAttributes(s));
        for (const t of e.targetServers)
          dec.set(k('targetServer', '', env, t.name), flat(t));
        for (const h of e.flowHooks ?? [])
          dec.set(k('flowHook', '', env, h.point), {
            sharedFlow: h.sharedFlow,
          });
        for (const m of e.keyValueMaps)
          dec.set(k('keyValueMap', 'environment', env, m.name), {});
      }
      return { obs, dec };
    }

    it('has exactly one finding per observed or declared item, none twice', () => {
      const { obs, dec } = sides();
      const keys = findings.map(keyOf);
      expect(new Set(keys).size).toBe(keys.length);
      expect([...keys].sort()).toEqual(
        [...new Set([...obs.keys(), ...dec.keys()])].sort(),
      );
    });

    it('every finding is what the two sides say', () => {
      const { obs, dec } = sides();
      const problems: string[] = [];
      for (const f of findings) {
        const o = obs.get(keyOf(f));
        const d = dec.get(keyOf(f));
        const label = keyOf(f);
        const compared =
          f.resourceType === 'targetServer'
            ? TS_ATTRS
            : ['revision', 'serviceAccount', 'sharedFlow'];
        const declaredAttrs = d ? compared.filter(a => a in d) : [];
        // a declared service account the deployment does not report cannot be compared
        const unobserved =
          o && d
            ? declaredAttrs.filter(a => a === 'serviceAccount' && !(a in o))
            : [];
        // the order of the TLS protocols does not count (docs/DECISIONS.md, drift.tls-lists)
        const written = (a: string, value: any) =>
          JSON.stringify(a === 'tls.protocols' ? [...value].sort() : value);
        const differing =
          o && d
            ? declaredAttrs.filter(
                a =>
                  !unobserved.includes(a) &&
                  written(a, o[a]) !== written(a, d[a]),
              )
            : [];
        const comparedOf: Record<string, string[]> = {
          targetServer: TS_ATTRS,
          proxy: ['revision', 'serviceAccount'],
          sharedFlow: ['revision', 'serviceAccount'],
          flowHook: ['sharedFlow'],
        };
        const notDeclared =
          o && d
            ? (comparedOf[f.resourceType] ?? []).filter(a => !(a in d))
            : [];
        const state = `${Boolean(o)}/${Boolean(d)}`;
        const expectedState: Record<string, string> = {
          missing: 'false/true',
          unmanaged: 'true/false',
          excluded: 'true/false',
          'in-sync': 'true/true',
          changed: 'true/true',
          unknown: 'true/true',
        };
        if (
          JSON.stringify(f.unobserved ?? []) !== JSON.stringify(unobserved) ||
          (f.kind === 'unknown' && !unobserved.length)
        ) {
          problems.push(
            `${label}: unobserved is ${f.unobserved}, not ${unobserved}`,
          );
        }
        if (state !== expectedState[f.kind]) {
          problems.push(
            `${label}: ${f.kind} but observed/declared is ${state}`,
          );
        }
        if (
          f.kind === 'excluded' &&
          !exclusions.some(
            x =>
              x.resourceType === f.resourceType &&
              x.name === f.name &&
              (!x.environment || x.environment === f.environment) &&
              x.reason === f.reason,
          )
        ) {
          problems.push(`${label}: no exclusion with that reason`);
        }
        if (
          o &&
          d &&
          JSON.stringify(f.notDeclared) !== JSON.stringify(notDeclared)
        ) {
          problems.push(
            `${label}: notDeclared is ${f.notDeclared}, not ${notDeclared}`,
          );
        }
        if (f.kind === 'in-sync' && differing.length)
          problems.push(`${label}: in-sync but ${differing.join(',')} differ`);
        if (f.kind === 'changed') {
          const entries = f.attributes.map((a: Json) => a.attribute);
          if (JSON.stringify(entries) !== JSON.stringify(differing))
            problems.push(
              `${label}: entries ${entries} but ${differing} differ`,
            );
          for (const a of f.attributes) {
            if (
              JSON.stringify(a.expected) !== JSON.stringify(d?.[a.attribute]) ||
              JSON.stringify(a.actual) !== JSON.stringify(o?.[a.attribute])
            ) {
              problems.push(
                `${label}: ${a.attribute} expected/actual do not match the sides`,
              );
            }
          }
        }
        if (!expectedState[f.kind])
          problems.push(
            `${label}: unexpected kind ${f.kind} in the main dataset`,
          );
      }
      expect(problems).toEqual([]);
    });

    it('a declared item that no exclusion covers never ends up excluded, and exclusions have a reason', () => {
      for (const x of exclusions) expect(x.reason).toBeTruthy();
    });
  });

  describe('expected/declared.json is the published desired-state contract (issue #78)', () => {
    // The independent validator loaded with the COMMITTED schema file, as the conformance tests of the contract do.
    const validate = addFormats(
      new Ajv2020({ strict: true, allErrors: true }),
    ).compile(
      JSON.parse(
        fs.readFileSync(
          path.resolve(ROOT, '../../schemas/desired-state.schema.json'),
          'utf8',
        ),
      ),
    );

    it('is accepted by the reader and by the JSON Schema, with no warning', () => {
      const doc = read('expected/declared.json');
      // one matcher: on failure the printed result lists the located errors
      expect(parseDesiredState(doc)).toMatchObject({ ok: true, warnings: [] });
      expect(validate(doc)).toBe(true);
    });

    it('describes the dataset organisation and its environments, each once', () => {
      const doc = parseDesiredState(read('expected/declared.json'));
      if (!doc.ok) throw new Error('declared.json is not a valid document');
      expect(doc.data.organization).toBe(dataset.organization);
      expect(doc.data.environments.map(e => e.name)).toEqual(
        dataset.environments,
      );
      expect(doc.data.coverage?.environments).toEqual(dataset.environments);
    });

    it('the invalid variant is rejected by both, for the identity fields only', () => {
      const doc = read('expected/declared.invalid.json');
      expect(validate(doc)).toBe(false);
      const parsed = parseDesiredState(doc);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? [] : parsed.errors.map(e => e.path).sort()).toEqual([
        '/environments/0/proxies/0/name',
        '/generatedAt',
        '/organization',
      ]);
      // the independent validator must name the same places as the reader
      const ajvPaths = (validate.errors ?? [])
        .map(e =>
          e.keyword === 'required'
            ? `${e.instancePath}/${e.params.missingProperty}`
            : e.instancePath,
        )
        .sort();
      expect(ajvPaths).toEqual([
        '/environments/0/proxies/0/name',
        '/generatedAt',
        '/organization',
      ]);
    });
  });
});
