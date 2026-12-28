import {
  computeDrift,
  GENERATED_AT_FUTURE_SKEW_MS,
  countDriftFindings,
  DriftDesiredState,
  DriftFinding,
  DriftOptions,
  DriftReport,
} from './drift';
import {
  DESIRED_STATE_COMPARED_RESOURCES,
  DesiredStateDocument,
  FLOW_HOOK_POINTS,
} from '../contracts';
import type { DriftExclusion } from '../config';
import type { ObservedSnapshot, TargetServer } from '../model';

// ADR 0004 section 5 under the standing decision `drift.policy`: exact comparison, nothing tolerated, nothing silently
// skipped. Every attribute of the table is tested in turn, from DESIRED_STATE_COMPARED_RESOURCES.

const NOW = '2026-11-30T12:00:00Z';
const ENV = 'env-a';

type Json = any; // test builders: arbitrary documents, typed where they cross into the engine

const snap = (o: Partial<ObservedSnapshot> = {}): ObservedSnapshot => ({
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
  environments: [
    { environment: ENV, targetServers: [], flowHooks: [], keyValueMaps: [] },
  ],
  ...o,
});

const withEnv = (
  patch: Json,
  extra: Partial<ObservedSnapshot> = {},
): ObservedSnapshot =>
  snap({
    environments: [
      {
        environment: ENV,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
        ...patch,
      },
    ],
    ...extra,
  });

const dep = (
  name: string,
  revision: string,
  environment = ENV,
  kind: 'proxy' | 'sharedFlow' = 'proxy',
) => ({ kind, name, environment, revision });

const doc = (
  envs: Record<string, Json> = {},
  extra: Json = {},
): DesiredStateDocument =>
  ({
    schemaVersion: '1.0',
    generatedAt: '2026-11-30T06:00:00Z',
    generator: 'test-export',
    organization: 'my-org',
    environments: Object.entries(envs).map(([name, v]) => ({ name, ...v })),
    ...extra,
  } as DesiredStateDocument);

const loaded = (document: DesiredStateDocument): DriftDesiredState => ({
  status: 'loaded',
  document,
});

const OPTIONS: DriftOptions = {
  now: NOW,
  maxDesiredAgeHours: 48,
  exclusions: [],
};

const run = (
  d: DesiredStateDocument,
  o: ObservedSnapshot,
  options: Partial<DriftOptions> = {},
): DriftReport => computeDrift(loaded(d), o, { ...OPTIONS, ...options });

function one(
  report: DriftReport,
  resourceType: string,
  name: string,
  environment: string | null = ENV,
  scope?: string,
): DriftFinding {
  const found = report.findings.filter(
    f =>
      f.resourceType === resourceType &&
      f.name === name &&
      f.environment === environment &&
      (scope === undefined || f.scope === scope),
  );
  expect(found).toHaveLength(1);
  return found[0];
}

const kinds = (r: DriftReport) => r.findings.map(f => f.kind);

// ---------------------------------------------------------------------------------------------------------------------

describe('computeDrift: compared attributes', () => {
  // The single list of the contract and the engine; this table must grow with it.
  const BASE: Json = {
    host: 'backend.example',
    port: 443,
    enabled: true,
    protocol: 'HTTP',
    tls: {
      enabled: true,
      clientAuthEnabled: false,
      ignoreValidationErrors: false,
      enforce: true,
      protocols: ['TLSv1.2', 'TLSv1.3'],
      ciphers: ['CIPHER_A', 'CIPHER_B'],
      keyStore: 'my-keystore',
      keyAlias: 'my-alias',
      trustStore: 'my-truststore',
      commonName: { value: 'backend.example', wildcardMatch: false },
    },
  };
  const ALTERNATIVE: Record<string, unknown> = {
    host: 'other.example',
    port: 8443,
    enabled: false,
    protocol: 'GRPC',
    'tls.enabled': false,
    'tls.clientAuthEnabled': true,
    'tls.ignoreValidationErrors': true,
    'tls.enforce': false,
    'tls.protocols': ['TLSv1.3'],
    'tls.ciphers': ['CIPHER_A'],
    'tls.keyStore': 'other-keystore',
    'tls.keyAlias': 'other-alias',
    'tls.trustStore': 'other-truststore',
    'tls.commonName.value': 'other.example',
    'tls.commonName.wildcardMatch': true,
  };
  const TS_ATTRIBUTES = [
    ...DESIRED_STATE_COMPARED_RESOURCES.targetServer.attributes,
  ];

  const get = (o: Json, path: string) =>
    path.split('.').reduce((v, k) => (v === undefined ? v : v[k]), o);
  const set = (o: Json, path: string, value: unknown): Json => {
    const copy = JSON.parse(JSON.stringify(o));
    const keys = path.split('.');
    let at = copy;
    for (const k of keys.slice(0, -1)) at = at[k] ??= {};
    if (value === undefined) delete at[keys[keys.length - 1]];
    else at[keys[keys.length - 1]] = value;
    return copy;
  };
  const observedTs = (ts: Json): TargetServer => ({ name: 'ts', ...ts });
  const declaredTs = (ts: Json) => ({ name: 'ts', ...ts });

  it('the table covers exactly the attributes of the shared constant', () => {
    expect(Object.keys(ALTERNATIVE)).toEqual(TS_ATTRIBUTES);
    for (const a of TS_ATTRIBUTES) {
      expect(get(BASE, a)).not.toEqual(ALTERNATIVE[a]);
    }
  });

  it.each(TS_ATTRIBUTES)(
    'target server %s: one differing attribute gives exactly one changed entry',
    attribute => {
      const observed = set(BASE, attribute, ALTERNATIVE[attribute]);
      const report = run(
        doc({ [ENV]: { targetServers: [declaredTs(BASE)] } }),
        withEnv({ targetServers: [observedTs(observed)] }),
      );
      const f = one(report, 'targetServer', 'ts');
      expect(f.kind).toBe('changed');
      expect(f.attributes).toEqual([
        {
          attribute,
          expected: get(BASE, attribute),
          actual: ALTERNATIVE[attribute],
        },
      ]);
      expect(f.notDeclared).toEqual([]);
      expect(report.counts.findingDeviations).toBe(1);
    },
  );

  it.each(TS_ATTRIBUTES)(
    'target server %s: an omitted attribute is not managed, whatever Apigee holds',
    attribute => {
      const observed = set(BASE, attribute, ALTERNATIVE[attribute]);
      const report = run(
        doc({
          [ENV]: {
            targetServers: [declaredTs(set(BASE, attribute, undefined))],
          },
        }),
        withEnv({ targetServers: [observedTs(observed)] }),
      );
      const f = one(report, 'targetServer', 'ts');
      expect(f.kind).toBe('in-sync');
      expect(f.attributes).toEqual([]);
      expect(f.notDeclared).toEqual([attribute]);
      expect(report.counts.deviations).toBe(0);
    },
  );

  it('a target server declaring only its identity is in sync and lists every attribute as not declared', () => {
    const report = run(
      doc({ [ENV]: { targetServers: [{ name: 'ts' }] } }),
      withEnv({ targetServers: [observedTs(BASE)] }),
    );
    const f = one(report, 'targetServer', 'ts');
    expect(f.kind).toBe('in-sync');
    expect(f.notDeclared).toEqual(TS_ATTRIBUTES);
    expect(report.counts.deviations).toBe(0);
  });

  it('an empty tls object declares nothing', () => {
    const report = run(
      doc({
        [ENV]: { targetServers: [{ name: 'ts', tls: { commonName: {} } }] },
      }),
      withEnv({ targetServers: [observedTs(BASE)] }),
    );
    expect(one(report, 'targetServer', 'ts').notDeclared).toEqual(
      TS_ATTRIBUTES,
    );
  });

  it('a declared attribute Apigee does not report is a difference with actual undefined, never a default', () => {
    const observed = { name: 'ts', host: 'backend.example', port: 443 };
    const report = run(
      doc({
        [ENV]: {
          targetServers: [
            {
              name: 'ts',
              enabled: true,
              tls: { enabled: false, protocols: [] },
            },
          ],
        },
      }),
      withEnv({ targetServers: [observed] }),
    );
    const f = one(report, 'targetServer', 'ts');
    expect(f.kind).toBe('changed');
    expect(f.attributes).toEqual([
      { attribute: 'enabled', expected: true, actual: undefined },
      { attribute: 'tls.enabled', expected: false, actual: undefined },
      { attribute: 'tls.protocols', expected: [], actual: undefined },
    ]);
  });

  it('two differing attributes give two entries, in the order of the shared list', () => {
    const observed = set(set(BASE, 'enabled', false), 'port', 8443);
    const report = run(
      doc({ [ENV]: { targetServers: [declaredTs(BASE)] } }),
      withEnv({ targetServers: [observedTs(observed)] }),
    );
    expect(
      one(report, 'targetServer', 'ts').attributes.map(a => a.attribute),
    ).toEqual(['port', 'enabled']);
  });

  const withTls = (attribute: string, declared: string[], actual: string[]) =>
    one(
      run(
        doc({
          [ENV]: {
            targetServers: [declaredTs(set(BASE, attribute, declared))],
          },
        }),
        withEnv({
          targetServers: [observedTs(set(BASE, attribute, actual))],
        }),
      ),
      'targetServer',
      'ts',
    );

  it('the order of the TLS protocols is ignored', () => {
    const f = withTls(
      'tls.protocols',
      ['TLSv1.2', 'TLSv1.3'],
      ['TLSv1.3', 'TLSv1.2'],
    );
    expect(f.kind).toBe('in-sync');
    expect(f.attributes).toEqual([]);
  });

  it.each([
    ['one missing', ['TLSv1.2']],
    ['another one', ['TLSv1.1', 'TLSv1.3']],
    ['one repeated', ['TLSv1.3', 'TLSv1.2', 'TLSv1.3']],
  ])('TLS protocols with %s differ, shown as written', (_n, actual) => {
    const declared = ['TLSv1.3', 'TLSv1.2'];
    const f = withTls('tls.protocols', declared, actual);
    expect(f.attributes).toEqual([
      { attribute: 'tls.protocols', expected: declared, actual },
    ]);
  });

  it('the order of the TLS ciphers is kept', () => {
    const declared = ['CIPHER_A', 'CIPHER_B'];
    const actual = ['CIPHER_B', 'CIPHER_A'];
    const f = withTls('tls.ciphers', declared, actual);
    expect(f.kind).toBe('changed');
    expect(f.attributes).toEqual([
      { attribute: 'tls.ciphers', expected: declared, actual },
    ]);
  });

  it('a type difference is a difference (port 443 against "443")', () => {
    const report = run(
      doc({ [ENV]: { targetServers: [declaredTs(BASE)] } }),
      withEnv({ targetServers: [observedTs(set(BASE, 'port', '443'))] }),
    );
    expect(one(report, 'targetServer', 'ts').kind).toBe('changed');
  });

  it.each([
    ['case only', 'Backend.example', 'case'],
    ['whitespace only', 'backend.example ', 'whitespace'],
    ['case and whitespace', ' Backend.example', 'case and whitespace'],
  ])(
    'a %s difference of a value is a change with a hint',
    (_n, actual, word) => {
      const report = run(
        doc({ [ENV]: { targetServers: [declaredTs(BASE)] } }),
        withEnv({ targetServers: [observedTs(set(BASE, 'host', actual))] }),
      );
      const f = one(report, 'targetServer', 'ts');
      expect(f.kind).toBe('changed');
      // test: word comes from the table above
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
      expect(f.attributes[0].hint).toMatch(new RegExp(`only in ${word}`));
    },
  );

  it('a genuine value difference carries no hint', () => {
    const report = run(
      doc({ [ENV]: { targetServers: [declaredTs(BASE)] } }),
      withEnv({
        targetServers: [observedTs(set(BASE, 'host', 'other.example'))],
      }),
    );
    expect(one(report, 'targetServer', 'ts').attributes[0]).not.toHaveProperty(
      'hint',
    );
  });

  it.each([
    ['proxy', 'proxies', 'proxy'],
    ['sharedFlow', 'sharedFlows', 'sharedFlow'],
  ] as const)(
    '%s revision: exact, "3" against "03" is a change; equal is in sync',
    (resourceType, collection, kind) => {
      const observed = withEnv({}, { deployments: [dep('x', '3', ENV, kind)] });
      const equal = run(
        doc({ [ENV]: { [collection]: [{ name: 'x', revision: '3' }] } }),
        observed,
      );
      expect(one(equal, resourceType, 'x').kind).toBe('in-sync');
      const changed = run(
        doc({ [ENV]: { [collection]: [{ name: 'x', revision: '03' }] } }),
        observed,
      );
      const f = one(changed, resourceType, 'x');
      expect(f.kind).toBe('changed');
      expect(f.attributes).toEqual([
        { attribute: 'revision', expected: '03', actual: '3' },
      ]);
    },
  );

  it.each([
    ['proxy', 'proxies', 'proxy'],
    ['sharedFlow', 'sharedFlows', 'sharedFlow'],
  ] as const)(
    '%s declared without revision is in sync on presence and lists revision as not declared',
    (resourceType, collection, kind) => {
      const report = run(
        doc({ [ENV]: { [collection]: [{ name: 'x' }] } }),
        withEnv({}, { deployments: [dep('x', '9', ENV, kind)] }),
      );
      const f = one(report, resourceType, 'x');
      expect(f.kind).toBe('in-sync');
      expect(f.notDeclared).toEqual(['revision', 'serviceAccount']);
      expect(report.counts.deviations).toBe(0);
    },
  );

  it('a proxy and a shared flow of the same name are two resources', () => {
    const report = run(
      doc({ [ENV]: { proxies: [{ name: 'x', revision: '1' }] } }),
      withEnv(
        {},
        { deployments: [dep('x', '1'), dep('x', '1', ENV, 'sharedFlow')] },
      ),
    );
    expect(one(report, 'proxy', 'x').kind).toBe('in-sync');
    expect(one(report, 'sharedFlow', 'x').kind).toBe('unmanaged');
  });

  it('a proxy declared in one environment is compared there only', () => {
    const observed = snap({
      deployments: [dep('x', '1', 'env-a'), dep('x', '1', 'env-b')],
      environments: ['env-a', 'env-b'].map(environment => ({
        environment,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      })),
    });
    const report = run(
      doc({
        'env-a': { proxies: [{ name: 'x', revision: '1' }] },
        'env-b': {},
      }),
      observed,
    );
    expect(one(report, 'proxy', 'x', 'env-a').kind).toBe('in-sync');
    expect(one(report, 'proxy', 'x', 'env-b').kind).toBe('unmanaged');
  });

  it('sourceUrl of a declared proxy is carried on its finding (IaC source link)', () => {
    const url = 'https://git.example/my-org/iac/proxies/x';
    const report = run(
      doc({
        [ENV]: { proxies: [{ name: 'x', revision: '2', sourceUrl: url }] },
      }),
      withEnv({}, { deployments: [dep('x', '1')] }),
    );
    expect(one(report, 'proxy', 'x').sourceUrl).toBe(url);
    const absent = run(
      doc({
        [ENV]: { proxies: [{ name: 'x', revision: '1', sourceUrl: url }] },
      }),
      withEnv({}),
    );
    expect(one(absent, 'proxy', 'x')).toMatchObject({
      kind: 'missing',
      sourceUrl: url,
    });
  });
});

describe('computeDrift: flow hooks', () => {
  const hook = (point: string, sharedFlow?: string) => ({
    hookPoint: point,
    ...(sharedFlow === undefined ? {} : { sharedFlow }),
  });
  const observedHooks = (...hooks: Json[]) =>
    withEnv({
      flowHooks: FLOW_HOOK_POINTS.map(
        p => hooks.find(h => h.hookPoint === p) ?? hook(p),
      ),
    });

  it('the compared attribute is the attached shared flow, exactly', () => {
    const o = observedHooks(hook('PreProxyFlowHook', 'common-auth'));
    const sync = run(
      doc({
        [ENV]: {
          flowHooks: [{ point: 'PreProxyFlowHook', sharedFlow: 'common-auth' }],
        },
      }),
      o,
    );
    expect(one(sync, 'flowHook', 'PreProxyFlowHook').kind).toBe('in-sync');
    const changed = run(
      doc({
        [ENV]: {
          flowHooks: [{ point: 'PreProxyFlowHook', sharedFlow: 'Common-Auth' }],
        },
      }),
      o,
    );
    expect(one(changed, 'flowHook', 'PreProxyFlowHook')).toMatchObject({
      kind: 'changed',
      attributes: [
        {
          attribute: 'sharedFlow',
          expected: 'Common-Auth',
          actual: 'common-auth',
        },
      ],
    });
  });

  it('a hook with a shared flow attached and no flowHooks[] in the document is unmanaged', () => {
    const report = run(
      doc({ [ENV]: {} }),
      observedHooks(hook('PostTargetFlowHook', 'trace-tail')),
    );
    expect(one(report, 'flowHook', 'PostTargetFlowHook').kind).toBe(
      'unmanaged',
    );
    expect(report.findings).toHaveLength(1);
  });

  it('a hook point with nothing attached and nothing declared is not an item', () => {
    const report = run(doc({ [ENV]: { flowHooks: [] } }), observedHooks());
    expect(report.findings).toEqual([]);
  });

  it('a hook declared with a shared flow and nothing attached is missing', () => {
    const report = run(
      doc({
        [ENV]: { flowHooks: [{ point: 'PreTargetFlowHook', sharedFlow: 'x' }] },
      }),
      observedHooks(),
    );
    expect(one(report, 'flowHook', 'PreTargetFlowHook').kind).toBe('missing');
  });

  it('a hook declared without sharedFlow has its attachment not managed', () => {
    const attached = run(
      doc({ [ENV]: { flowHooks: [{ point: 'PreTargetFlowHook' }] } }),
      observedHooks(hook('PreTargetFlowHook', 'x')),
    );
    expect(one(attached, 'flowHook', 'PreTargetFlowHook')).toMatchObject({
      kind: 'in-sync',
      notDeclared: ['sharedFlow'],
    });
    const detached = run(
      doc({ [ENV]: { flowHooks: [{ point: 'PreTargetFlowHook' }] } }),
      observedHooks(),
    );
    expect(one(detached, 'flowHook', 'PreTargetFlowHook')).toMatchObject({
      kind: 'in-sync',
      notDeclared: ['sharedFlow'],
    });
    expect(detached.counts.deviations).toBe(0);
  });
});

describe('computeDrift: finding kinds', () => {
  it('missing, unmanaged, changed, in-sync on proxies', () => {
    const report = run(
      doc({
        [ENV]: {
          proxies: [
            { name: 'in-sync', revision: '1' },
            { name: 'changed', revision: '1' },
            { name: 'missing', revision: '1' },
          ],
        },
      }),
      withEnv(
        {},
        {
          deployments: [
            dep('in-sync', '1'),
            dep('changed', '2'),
            dep('unmanaged', '1'),
          ],
        },
      ),
    );
    expect(report.findings.map(f => [f.name, f.kind])).toEqual([
      ['changed', 'changed'],
      ['in-sync', 'in-sync'],
      ['missing', 'missing'],
      ['unmanaged', 'unmanaged'],
    ]);
    expect(report.counts.byKind).toMatchObject({
      changed: 1,
      inSync: 1,
      missing: 1,
      unmanaged: 1,
      deviations: 3,
    });
    expect(report.counts.deviations).toBe(3);
  });

  it('desired equal to observed on every declared attribute: every finding in sync, no deviation', () => {
    const report = run(
      doc({
        [ENV]: {
          proxies: [{ name: 'p', revision: '1' }],
          sharedFlows: [{ name: 's', revision: '2' }],
          targetServers: [{ name: 't', host: 'h.example', port: 443 }],
          keyValueMaps: [{ name: 'k' }],
        },
      }),
      withEnv(
        {
          targetServers: [{ name: 't', host: 'h.example', port: 443 }],
          keyValueMaps: ['k'],
        },
        { deployments: [dep('p', '1'), dep('s', '2', ENV, 'sharedFlow')] },
      ),
    );
    expect(kinds(report)).toEqual(['in-sync', 'in-sync', 'in-sync', 'in-sync']);
    expect(report.counts.deviations).toBe(0);
    expect(report.deviations).toEqual([]);
  });

  it('names are exact: a case-only or whitespace-only difference is missing + unmanaged, each with a hint', () => {
    const report = run(
      doc({ [ENV]: { proxies: [{ name: 'Orders-API', revision: '1' }] } }),
      withEnv({}, { deployments: [dep('orders-api', '1')] }),
    );
    const missing = one(report, 'proxy', 'Orders-API');
    const unmanaged = one(report, 'proxy', 'orders-api');
    expect(missing.kind).toBe('missing');
    expect(unmanaged.kind).toBe('unmanaged');
    expect(missing.hint).toMatch(/only in case/);
    expect(missing.hint).toContain('orders-api');
    expect(unmanaged.hint).toMatch(/only in case/);
    expect(unmanaged.hint).toContain('Orders-API');
    const spaced = run(
      doc({ [ENV]: { proxies: [{ name: 'orders-api ' }] } }),
      withEnv({}, { deployments: [dep('orders-api', '1')] }),
    );
    expect(one(spaced, 'proxy', 'orders-api ').hint).toMatch(
      /only in whitespace/,
    );
  });

  it('a hint is given only to a missing and an unmanaged item of the same kind and environment', () => {
    const report = run(
      doc({ 'env-a': { proxies: [{ name: 'Orders-API' }] } }),
      snap({
        deployments: [
          dep('orders-api', '1', 'env-b'),
          dep('orders-api', '1', ENV, 'sharedFlow'),
        ],
        environments: ['env-a', 'env-b'].map(environment => ({
          environment,
          targetServers: [],
          flowHooks: [],
          keyValueMaps: [],
        })),
      }),
    );
    for (const f of report.findings) expect(f).not.toHaveProperty('hint');
  });

  it('key value maps: names only, at organisation, environment and proxy scope, presence compared', () => {
    const report = run(
      doc(
        {
          [ENV]: {
            keyValueMaps: [{ name: 'env-kvm' }, { name: 'env-missing' }],
            proxies: [
              {
                name: 'p',
                keyValueMaps: [
                  { name: 'proxy-kvm' },
                  { name: 'proxy-missing' },
                ],
              },
            ],
          },
        },
        { keyValueMaps: [{ name: 'org-kvm' }, { name: 'org-missing' }] },
      ),
      withEnv(
        { keyValueMaps: ['env-kvm', 'env-extra'] },
        {
          deployments: [dep('p', '1')],
          organizationKeyValueMaps: ['org-kvm', 'org-extra'],
          proxyKeyValueMaps: [
            { proxy: 'p', name: 'proxy-kvm' },
            { proxy: 'p', name: 'proxy-extra' },
          ],
        },
      ),
    );
    const kv = report.findings.filter(f => f.resourceType === 'keyValueMap');
    expect(kv.map(f => [f.scope, f.environment, f.name, f.kind])).toEqual([
      ['environment', ENV, 'env-extra', 'unmanaged'],
      ['environment', ENV, 'env-kvm', 'in-sync'],
      ['environment', ENV, 'env-missing', 'missing'],
      ['proxy', ENV, 'p/proxy-extra', 'unmanaged'],
      ['proxy', ENV, 'p/proxy-kvm', 'in-sync'],
      ['proxy', ENV, 'p/proxy-missing', 'missing'],
      ['organization', null, 'org-extra', 'unmanaged'],
      ['organization', null, 'org-kvm', 'in-sync'],
      ['organization', null, 'org-missing', 'missing'],
    ]);
  });

  it('a proxy key value map is observed in each environment where its proxy is deployed', () => {
    const report = run(
      doc({}),
      snap({
        deployments: [dep('p', '1', 'env-a'), dep('p', '1', 'env-b')],
        proxyKeyValueMaps: [{ proxy: 'p', name: 'm' }],
        environments: ['env-a', 'env-b', 'env-c'].map(environment => ({
          environment,
          targetServers: [],
          flowHooks: [],
          keyValueMaps: [],
        })),
      }),
    );
    expect(
      report.findings
        .filter(f => f.resourceType === 'keyValueMap')
        .map(f => f.environment),
    ).toEqual(['env-a', 'env-b']);
  });

  it('a proxy key value map of a proxy deployed nowhere is unmanaged, with no environment, unless excluded', () => {
    const o = withEnv(
      {},
      { proxyKeyValueMaps: [{ proxy: 'ghost', name: 'm' }] },
    );
    const report = run(doc({ [ENV]: {} }), o);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'unmanaged',
      resourceType: 'keyValueMap',
      scope: 'proxy',
      environment: null,
      name: 'ghost/m',
    });
    const excluded = run(doc({ [ENV]: {} }), o, {
      exclusions: [
        { resourceType: 'keyValueMap', name: 'ghost/m', reason: 'r' },
      ],
    });
    expect(excluded.findings[0].kind).toBe('excluded');
  });

  it('a declared proxy key value map is compared only where its proxy is deployed: no finding elsewhere, no double count', () => {
    const two = (extra: Json) =>
      snap({
        environments: ['env-a', 'env-b'].map(environment => ({
          environment,
          targetServers: [],
          flowHooks: [],
          keyValueMaps: [],
        })),
        ...extra,
      });
    const declared = doc({
      'env-a': { proxies: [{ name: 'p', keyValueMaps: [{ name: 'm' }] }] },
      'env-b': { proxies: [{ name: 'p', keyValueMaps: [{ name: 'm' }] }] },
    });
    const report = run(
      declared,
      two({ deployments: [dep('p', '1', 'env-a')] }),
    );
    expect(
      report.findings
        .filter(f => f.resourceType === 'keyValueMap')
        .map(f => [f.environment, f.kind]),
    ).toEqual([['env-a', 'missing']]);
    // the missing map in env-a and the missing proxy in env-b; the map is not counted again for env-b
    expect(report.counts.deviations).toBe(2);
  });

  it('a declared proxy key value map of a proxy deployed nowhere matches the observed one, and says nothing otherwise', () => {
    const declared = doc({
      [ENV]: { proxies: [{ name: 'p', keyValueMaps: [{ name: 'm' }] }] },
    });
    const seen = run(
      declared,
      withEnv({}, { proxyKeyValueMaps: [{ proxy: 'p', name: 'm' }] }),
    );
    expect(
      seen.findings
        .filter(f => f.resourceType === 'keyValueMap')
        .map(f => [f.environment, f.name, f.kind]),
    ).toEqual([[null, 'p/m', 'in-sync']]);
    const unseen = run(declared, withEnv({}));
    expect(
      unseen.findings.filter(f => f.resourceType === 'keyValueMap'),
    ).toEqual([]);
    expect(unseen.findings.map(f => [f.resourceType, f.kind])).toEqual([
      ['proxy', 'missing'],
    ]);
  });

  it('an omitted array compares nothing but observed items stay unmanaged, in every resource kind', () => {
    const report = run(
      doc({ [ENV]: {} }),
      withEnv(
        {
          targetServers: [{ name: 't', host: 'h.example', port: 1 }],
          keyValueMaps: ['k'],
          flowHooks: [{ hookPoint: 'PreProxyFlowHook', sharedFlow: 'f' }],
        },
        {
          deployments: [dep('p', '1'), dep('s', '1', ENV, 'sharedFlow')],
          organizationKeyValueMaps: ['o'],
        },
      ),
    );
    expect(report.findings.every(f => f.kind === 'unmanaged')).toBe(true);
    expect(report.findings.map(f => f.resourceType).sort()).toEqual([
      'flowHook',
      'keyValueMap',
      'keyValueMap',
      'proxy',
      'sharedFlow',
      'targetServer',
    ]);
    expect(report.counts.deviations).toBe(6);
  });

  it('an environment the document does not list holds only unmanaged items', () => {
    const report = run(doc({}), withEnv({}, { deployments: [dep('p', '1')] }));
    expect(one(report, 'proxy', 'p').kind).toBe('unmanaged');
  });

  it('coverage of the document is metadata: it never suppresses a finding', () => {
    const base = doc({ [ENV]: { proxies: [{ name: 'p', revision: '1' }] } });
    const covered = doc(
      { [ENV]: { proxies: [{ name: 'p', revision: '1' }] } },
      { coverage: { environments: [ENV], resourceTypes: ['proxy'] } },
    );
    const nothing = doc(
      { [ENV]: { proxies: [{ name: 'p', revision: '1' }] } },
      { coverage: { environments: [], resourceTypes: [] } },
    );
    const observed = withEnv(
      { targetServers: [{ name: 't', host: 'h.example', port: 1 }] },
      { deployments: [dep('p', '2'), dep('q', '1')] },
    );
    const expected = run(base, observed).findings;
    expect(run(covered, observed).findings).toEqual(expected);
    expect(run(nothing, observed).findings).toEqual(expected);
    expect(expected.map(f => f.kind)).toEqual([
      'changed',
      'unmanaged',
      'unmanaged',
    ]);
  });

  it('the report echoes the coverage of the export, for display', () => {
    const report = run(
      doc(
        {},
        { coverage: { environments: [ENV] }, source: { revision: 'abc' } },
      ),
      snap(),
    );
    expect(report.desiredState).toMatchObject({
      status: 'loaded',
      generatedAt: '2026-11-30T06:00:00Z',
      coverage: { environments: [ENV] },
    });
  });
});

describe('computeDrift: exclusions', () => {
  const ex = (o: Partial<DriftExclusion>): DriftExclusion => ({
    resourceType: 'proxy',
    reason: 'not managed as code',
    ...o,
  });
  const observed = withEnv(
    {},
    { deployments: [dep('sandbox-api', '1'), dep('real-api', '1')] },
  );

  it('an exclusion that names an unmanaged resource: excluded, with its reason, present, not a deviation', () => {
    const report = run(doc({ [ENV]: {} }), observed, {
      exclusions: [
        ex({ name: 'sandbox-api', environment: ENV, reason: 'demo sandbox' }),
      ],
    });
    expect(one(report, 'proxy', 'sandbox-api')).toMatchObject({
      kind: 'excluded',
      reason: 'demo sandbox',
      attributes: [],
      notDeclared: [],
    });
    expect(one(report, 'proxy', 'real-api').kind).toBe('unmanaged');
    expect(report.counts.deviations).toBe(1);
    expect(report.counts.byKind.excluded).toBe(1);
    expect(report.unusedExclusions).toEqual([]);
  });

  it('a pattern matches by "*" wildcard, anchored, case-sensitive; every other character is literal', () => {
    const match = (pattern: string, name: string) =>
      run(doc({ [ENV]: {} }), withEnv({}, { deployments: [dep(name, '1')] }), {
        exclusions: [ex({ pattern })],
      }).findings[0].kind === 'excluded';
    expect(match('sandbox-*', 'sandbox-api')).toBe(true);
    expect(match('sandbox-*', 'sandbox-')).toBe(true);
    expect(match('*-api', 'sandbox-api')).toBe(true);
    expect(match('s*b*i', 'sandbox-api')).toBe(true);
    expect(match('sandbox', 'sandbox-api')).toBe(false);
    expect(match('Sandbox-*', 'sandbox-api')).toBe(false);
    expect(match('sandbox-*', 'my-sandbox-api')).toBe(false);
    expect(match('a.b*', 'axb')).toBe(false);
    expect(match('a.b*', 'a.bc')).toBe(true);
    expect(match('a+', 'aa')).toBe(false);
    expect(match('*', 'anything')).toBe(true);
  });

  it('a name is exact: no case folding and no trimming', () => {
    const report = run(doc({ [ENV]: {} }), observed, {
      exclusions: [ex({ name: 'Sandbox-API' }), ex({ name: 'sandbox-api ' })],
    });
    expect(one(report, 'proxy', 'sandbox-api').kind).toBe('unmanaged');
    expect(report.unusedExclusions).toHaveLength(2);
  });

  it('the resource type and the environment must match; no environment means every environment', () => {
    const two = snap({
      deployments: [dep('x', '1', 'env-a'), dep('x', '1', 'env-b')],
      environments: ['env-a', 'env-b'].map(environment => ({
        environment,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      })),
    });
    const inEnv = run(doc({}), two, {
      exclusions: [ex({ name: 'x', environment: 'env-b' })],
    });
    expect(inEnv.findings.map(f => [f.environment, f.kind])).toEqual([
      ['env-a', 'unmanaged'],
      ['env-b', 'excluded'],
    ]);
    const anyEnv = run(doc({}), two, { exclusions: [ex({ name: 'x' })] });
    expect(kinds(anyEnv)).toEqual(['excluded', 'excluded']);
    const otherType = run(doc({}), two, {
      exclusions: [ex({ name: 'x', resourceType: 'sharedFlow' })],
    });
    expect(kinds(otherType)).toEqual(['unmanaged', 'unmanaged']);
    expect(otherType.unusedExclusions).toHaveLength(1);
  });

  it('an environment-specific exclusion never matches an organisation-scope item', () => {
    const report = run(doc({}), snap({ organizationKeyValueMaps: ['m'] }), {
      exclusions: [
        ex({ resourceType: 'keyValueMap', name: 'm', environment: ENV }),
      ],
    });
    expect(one(report, 'keyValueMap', 'm', null).kind).toBe('unmanaged');
    const anyEnv = run(doc({}), snap({ organizationKeyValueMaps: ['m'] }), {
      exclusions: [ex({ resourceType: 'keyValueMap', name: 'm' })],
    });
    expect(one(anyEnv, 'keyValueMap', 'm', null).kind).toBe('excluded');
  });

  it('the first matching exclusion in configuration order gives the reason', () => {
    const report = run(doc({ [ENV]: {} }), observed, {
      exclusions: [
        ex({ pattern: 'sandbox-*', reason: 'first' }),
        ex({ name: 'sandbox-api', reason: 'second' }),
      ],
    });
    expect(one(report, 'proxy', 'sandbox-api').reason).toBe('first');
    expect(report.unusedExclusions).toEqual([]);
  });

  it('an exclusion that matches nothing is listed as unused, not fatal, not a deviation', () => {
    const unused = ex({
      name: 'ghost',
      environment: ENV,
      reason: 'left by mistake',
    });
    const report = run(doc({ [ENV]: {} }), observed, { exclusions: [unused] });
    expect(report.unusedExclusions).toEqual([unused]);
    expect(report.deviations).toEqual([]);
    expect(report.counts.deviations).toBe(2);
  });

  it('an exclusion also covers a declared item (missing or changed): the only way to silence, still listed', () => {
    const report = run(
      doc({
        [ENV]: {
          proxies: [
            { name: 'declared-only' },
            { name: 'sandbox-api', revision: '9' },
          ],
        },
      }),
      observed,
      { exclusions: [ex({ pattern: '*-only' }), ex({ name: 'sandbox-api' })] },
    );
    expect(one(report, 'proxy', 'declared-only').kind).toBe('excluded');
    expect(one(report, 'proxy', 'sandbox-api').kind).toBe('excluded');
    expect(report.unusedExclusions).toEqual([]);
  });

  it('exclusions are optional', () => {
    const report = computeDrift(loaded(doc({ [ENV]: {} })), observed, {
      now: NOW,
      maxDesiredAgeHours: 48,
    });
    expect(report.unusedExclusions).toEqual([]);
  });
});

describe('computeDrift: report-level deviations', () => {
  const d = doc({
    [ENV]: { proxies: [{ name: 'p', revision: '1' }, { name: 'gone' }] },
  });
  const o = withEnv(
    { targetServers: [{ name: 't', host: 'h.example', port: 1 }] },
    { deployments: [dep('p', '1'), dep('extra', '1')] },
  );
  const HOUR = 3_600_000;
  const generatedAt = '2026-11-30T06:00:00Z'; // 6 hours before NOW

  it('stale: older than maxDesiredAgeHours makes every item unknown and the report deviates', () => {
    const report = run(d, o, { maxDesiredAgeHours: 5 });
    expect(report.deviations).toEqual(['desired-state-stale']);
    expect(report.desiredState.status).toBe('stale');
    // declared-only items and observed-only items alike
    expect(report.findings.map(f => [f.name, f.kind, f.reason])).toEqual([
      ['extra', 'unknown', 'desired-state-stale'],
      ['gone', 'unknown', 'desired-state-stale'],
      ['p', 'unknown', 'desired-state-stale'],
      ['t', 'unknown', 'desired-state-stale'],
    ]);
    for (const f of report.findings) {
      expect(f.attributes).toEqual([]);
      expect(f.notDeclared).toEqual([]);
    }
    expect(report.counts.findingDeviations).toBe(0);
    expect(report.counts.deviations).toBeGreaterThanOrEqual(1);
  });

  it('the age limit is inclusive: exactly maxDesiredAgeHours old is not stale, one millisecond more is', () => {
    const at = (ms: number) =>
      run(d, o, {
        maxDesiredAgeHours: 6,
        now: new Date(Date.parse(generatedAt) + 6 * HOUR + ms),
      });
    expect(at(0).deviations).toEqual([]);
    expect(at(1).deviations).toEqual(['desired-state-stale']);
    expect(at(0).desiredState).toMatchObject({ status: 'loaded', ageHours: 6 });
  });

  it('a document generated in the future is invalid, never stale, never fresh, never clamped', () => {
    for (const now of [
      '2026-11-30T05:00:00Z',
      '2026-11-29T12:00:00Z',
      '2026-11-30T05:54:59Z',
    ]) {
      const r = run(d, o, { now });
      expect(r.deviations).toEqual(['desired-state-invalid']);
      expect(r.desiredState).toMatchObject({
        status: 'invalid',
        reason: 'generated-at-in-future',
      });
      expect(r.findings.every(f => f.kind === 'unknown')).toBe(true);
      expect(r.findings[0].reason).toBe('desired-state-invalid');
    }
    // exactly now is not in the future
    expect(run(d, o, { now: generatedAt }).deviations).toEqual([]);
  });

  it('a fixed allowance of 5 minutes for a clock ahead of the plugin: within it the age is 0, beyond it invalid', () => {
    expect(GENERATED_AT_FUTURE_SKEW_MS).toBe(5 * 60 * 1000);
    const at = (offsetMs: number) =>
      run(d, o, { now: new Date(Date.parse(generatedAt) - offsetMs) });
    for (const offset of [4 * 60_000 + 59_000, 5 * 60_000]) {
      const r = at(offset);
      expect(r.deviations).toEqual([]);
      expect(r.desiredState).toMatchObject({ status: 'loaded', ageHours: 0 });
      expect(r.findings.some(f => f.kind === 'unknown')).toBe(false);
    }
    const beyond = at(5 * 60_000 + 1000);
    expect(beyond.deviations).toEqual(['desired-state-invalid']);
    expect(beyond.desiredState.reason).toBe('generated-at-in-future');
    // within the allowance the age is 0, so even a zero age limit does not make it stale
    expect(
      run(d, o, {
        now: new Date(Date.parse(generatedAt) - 60_000),
        maxDesiredAgeHours: 0,
      }).deviations,
    ).toEqual([]);
  });

  it('now is read from the argument, a Date or an RFC 3339 string, never the clock', () => {
    const a = run(d, o, {
      now: new Date('2026-11-30T12:00:00Z'),
      maxDesiredAgeHours: 5,
    });
    const b = run(d, o, { now: '2026-11-30T12:00:00Z', maxDesiredAgeHours: 5 });
    expect(a).toEqual(b);
    const spy = jest.spyOn(Date, 'now').mockReturnValue(0);
    try {
      expect(run(d, o, { maxDesiredAgeHours: 5 }).deviations).toEqual([
        'desired-state-stale',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('an unusable now or age limit is a programming error, not a silent result', () => {
    expect(() => run(d, o, { now: 'yesterday' })).toThrow(RangeError);
    expect(() => run(d, o, { now: new Date(NaN) })).toThrow(RangeError);
    expect(() => run(d, o, { maxDesiredAgeHours: -1 })).toThrow(RangeError);
    expect(() => run(d, o, { maxDesiredAgeHours: NaN })).toThrow(RangeError);
  });

  it.each([
    ['invalid', 'desired-state-invalid'],
    ['absent', 'desired-state-absent'],
  ] as const)(
    '%s: every observed item is unknown and the report deviates',
    (status, deviation) => {
      const report = computeDrift({ status }, o, OPTIONS);
      expect(report.deviations).toEqual([deviation]);
      expect(report.desiredState.status).toBe(status);
      expect(
        report.findings.map(f => [f.resourceType, f.name, f.kind, f.reason]),
      ).toEqual([
        ['proxy', 'extra', 'unknown', deviation],
        ['proxy', 'p', 'unknown', deviation],
        ['targetServer', 't', 'unknown', deviation],
      ]);
      expect(report.counts.findingDeviations).toBe(0);
      expect(report.counts.deviations).toBe(1);
    },
  );

  it('an exclusion does not turn an unknown item into a verdict, and still counts as used', () => {
    const e: DriftExclusion = {
      resourceType: 'proxy',
      name: 'extra',
      reason: 'r',
    };
    const report = computeDrift({ status: 'absent' }, o, {
      ...OPTIONS,
      exclusions: [e],
    });
    expect(one(report, 'proxy', 'extra').kind).toBe('unknown');
    expect(report.unusedExclusions).toEqual([]);
  });

  it('a loaded document whose generatedAt cannot be read is treated as invalid, never as fresh', () => {
    const bad = { ...d, generatedAt: 'not a date' } as DesiredStateDocument;
    const report = run(bad, o);
    expect(report.deviations).toEqual(['desired-state-invalid']);
    expect(report.desiredState.reason).toBe('unreadable-generated-at');
    expect(kinds(report).every(k => k === 'unknown')).toBe(true);
  });

  it('stale and invalid and partial can add up; stale first', () => {
    const partial = { ...o, coverage: 'partial' as const, unlisted: ['extra'] };
    const report = run(d, partial, { maxDesiredAgeHours: 1 });
    expect(report.deviations).toEqual([
      'desired-state-stale',
      'inventory-incomplete',
    ]);
    expect(report.counts.deviations).toBe(2);
  });

  it('coverage partial: a declared item that is not observed is unknown, never missing; observed items compare normally', () => {
    const partial = withEnv(
      { targetServers: [{ name: 't', host: 'h.example', port: 1 }] },
      {
        deployments: [dep('p', '2'), dep('extra', '1')],
        coverage: 'partial',
        unlisted: ['gone'],
      },
    );
    const report = run(d, partial);
    expect(report.deviations).toEqual(['inventory-incomplete']);
    expect(one(report, 'proxy', 'gone')).toMatchObject({
      kind: 'unknown',
      reason: 'inventory-incomplete',
    });
    expect(one(report, 'proxy', 'p').kind).toBe('changed');
    expect(one(report, 'proxy', 'extra').kind).toBe('unmanaged');
    expect(kinds(report)).not.toContain('missing');
    expect(report.counts.findingDeviations).toBe(3); // changed, unmanaged proxy, unmanaged target server
    expect(report.counts.deviations).toBe(4); // and the report-level inventory-incomplete
  });

  it('an environment the document declares but the snapshot did not observe: not missing, inventory incomplete', () => {
    const report = run(
      doc({
        'env-x': {
          proxies: [{ name: 'p', revision: '1' }],
          targetServers: [{ name: 't' }],
          keyValueMaps: [{ name: 'k' }],
        },
      }),
      snap(),
    );
    expect(report.deviations).toEqual(['inventory-incomplete']);
    expect(
      report.findings.map(f => [
        f.environment,
        f.resourceType,
        f.kind,
        f.reason,
      ]),
    ).toEqual([
      ['env-x', 'proxy', 'unknown', 'inventory-incomplete'],
      ['env-x', 'targetServer', 'unknown', 'inventory-incomplete'],
      ['env-x', 'keyValueMap', 'unknown', 'inventory-incomplete'],
    ]);
  });

  it('an unobserved declared environment makes only its own items unknown: missing stays missing elsewhere', () => {
    const report = run(
      doc({
        [ENV]: { proxies: [{ name: 'gone', revision: '1' }] },
        'env-x': { proxies: [{ name: 'p', revision: '1' }] },
      }),
      snap(),
    );
    expect(report.deviations).toEqual(['inventory-incomplete']);
    expect(report.findings.map(f => [f.environment, f.name, f.kind])).toEqual([
      [ENV, 'gone', 'missing'],
      ['env-x', 'p', 'unknown'],
    ]);
  });

  it('partial coverage stays global: unknown in every environment, organisation scope included', () => {
    const report = run(
      doc(
        { [ENV]: { proxies: [{ name: 'gone' }] } },
        { keyValueMaps: [{ name: 'org' }] },
      ),
      { ...snap(), coverage: 'partial', unlisted: ['gone'] },
    );
    expect(report.findings.map(f => [f.environment, f.name, f.kind])).toEqual([
      [ENV, 'gone', 'unknown'],
      [null, 'org', 'unknown'],
    ]);
  });

  it('a complete snapshot, a fresh document: no report-level deviation', () => {
    const report = run(d, o);
    expect(report.deviations).toEqual([]);
    expect(report.desiredState.status).toBe('loaded');
  });
});

describe('countDriftFindings and the report counts', () => {
  const f = (
    kind: DriftFinding['kind'],
    environment: string | null,
  ): DriftFinding => ({
    kind,
    resourceType: 'proxy',
    environment,
    name: `${kind}-${environment}`,
    attributes: [],
    notDeclared: ['revision'],
  });

  it('only missing, unmanaged and changed are deviations; notDeclared never counts', () => {
    expect(
      countDriftFindings([
        f('missing', 'a'),
        f('unmanaged', 'a'),
        f('changed', 'a'),
        f('in-sync', 'a'),
        f('excluded', 'a'),
        f('unknown', 'a'),
      ]),
    ).toEqual({
      missing: 1,
      unmanaged: 1,
      changed: 1,
      inSync: 1,
      excluded: 1,
      unknown: 1,
      deviations: 3,
    });
  });

  it('counts per environment, organisation scope under null; report-level deviations add to the total only', () => {
    const o = snap({
      deployments: [dep('p', '1'), dep('q', '1', 'env-b')],
      organizationKeyValueMaps: ['m'],
      environments: ['env-a', 'env-b'].map(environment => ({
        environment,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      })),
      coverage: 'partial',
      unlisted: ['z'],
    });
    const report = run(doc({ 'env-a': {}, 'env-b': {} }), o);
    expect(report.counts.findingDeviations).toBe(3);
    expect(report.counts.deviations).toBe(4);
    expect(
      report.counts.byEnvironment.map(e => [
        e.environment,
        e.counts.deviations,
      ]),
    ).toEqual([
      ['env-a', 1],
      ['env-b', 1],
      [null, 1],
    ]);
  });
});

describe('computeDrift: order and purity', () => {
  const deepFreeze = <T>(v: T): T => {
    if (typeof v === 'object' && v !== null) {
      Object.values(v).forEach(deepFreeze);
      Object.freeze(v);
    }
    return v;
  };

  it('does not mutate its inputs and returns fresh objects', () => {
    const d = deepFreeze(
      doc({ [ENV]: { proxies: [{ name: 'p', revision: '1' }] } }),
    );
    const o = deepFreeze(withEnv({}, { deployments: [dep('p', '2')] }));
    const exclusions = deepFreeze<DriftExclusion[]>([
      { resourceType: 'proxy', name: 'zzz', reason: 'r' },
    ]);
    const report = run(d, o, { exclusions });
    expect(report.unusedExclusions[0]).toEqual(exclusions[0]);
    expect(run(d, o, { exclusions })).toEqual(report);
  });

  it('orders by environment (as the snapshot lists them, others after), kind of resource, scope, then name', () => {
    const o = snap({
      deployments: [
        dep('b', '1', 'env-z'),
        dep('a', '1', 'env-z'),
        dep('a', '1', 'env-m'),
        dep('s', '1', 'env-z', 'sharedFlow'),
      ],
      organizationKeyValueMaps: ['org'],
      environments: ['env-z', 'env-a'].map(environment => ({
        environment,
        targetServers: [],
        flowHooks: [],
        keyValueMaps: [],
      })),
    });
    const report = run(doc({ 'env-a': { proxies: [{ name: 'c' }] } }), o);
    expect(
      report.findings.map(f => [f.environment, f.resourceType, f.name]),
    ).toEqual([
      ['env-z', 'proxy', 'a'],
      ['env-z', 'proxy', 'b'],
      ['env-z', 'sharedFlow', 's'],
      ['env-a', 'proxy', 'c'],
      ['env-m', 'proxy', 'a'],
      [null, 'keyValueMap', 'org'],
    ]);
  });

  it('orders names by code point, independent of locale', () => {
    const report = run(
      doc({ [ENV]: {} }),
      withEnv(
        {},
        {
          deployments: [
            dep('b', '1'),
            dep('B', '1'),
            dep('a', '1'),
            dep('_', '1'),
          ],
        },
      ),
    );
    expect(report.findings.map(f => f.name)).toEqual(['B', '_', 'a', 'b']);
  });
});

describe('computeDrift, environments that were not checked', () => {
  const drift = (observed: ObservedSnapshot, desired: DriftDesiredState) =>
    computeDrift(desired, observed, { now: NOW, maxDesiredAgeHours: 24 });
  const declaring = (...names: string[]): DriftDesiredState => ({
    status: 'loaded',
    document: {
      schemaVersion: '1.0',
      generatedAt: NOW,
      generator: 'test',
      organization: 'my-org',
      environments: names.map(name => ({ name })),
    },
  });

  it('lists the environments known and not observed, declared or deployed in', () => {
    const report = drift(
      snap({
        notCheckedEnvironments: ['env-prod'],
        deployments: [
          { kind: 'proxy', name: 'p', environment: 'env-x', revision: '1' },
        ],
      }),
      declaring(ENV, 'env-declared'),
    );
    expect(report.notCheckedEnvironments).toEqual([
      'env-declared',
      'env-prod',
      'env-x',
    ]);
  });

  it('lists them when there is no desired state to compare', () => {
    const report = drift(snap({ notCheckedEnvironments: ['env-prod'] }), {
      status: 'absent',
    });
    expect(report.notCheckedEnvironments).toEqual(['env-prod']);
  });

  it('lists none when every known environment was read', () => {
    expect(drift(snap(), declaring(ENV)).notCheckedEnvironments).toEqual([]);
  });
});
