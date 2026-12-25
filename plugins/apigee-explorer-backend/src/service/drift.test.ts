/** When "nothing differs" may be said, and where each finding belongs. Pure: no database. */
import type {
  DriftFinding,
  MatrixRow,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import {
  ClearInput,
  driftStatus,
  findingReasons,
  placedFor,
  placeFindings,
  whyNotClear,
} from './drift';

const NOW = Date.parse('2026-03-10T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const sound = (): ClearInput => ({
  status: 'ok',
  now: NOW,
  result: {
    outdated: false,
    evaluation: {
      report: {
        deviations: [],
        warnings: [],
        notCheckedEnvironments: [],
      } as any,
      evaluatedAt: ago(1),
      observedAt: ago(1),
    },
  },
  desired: { status: 'loaded', lastRead: 'ok', fetchedAt: ago(1) },
  freshness: { coverage: 'complete', warnings: [] },
  sources: {
    spaces: { status: 'ok', fetchedAt: ago(1) },
    annotations: { status: 'ok', fetchedAt: ago(1) },
  },
  invalidSections: [],
  schedules: {
    spaces: { frequencyMinutes: 15, timeoutMinutes: 5 },
    desiredState: { frequencyMinutes: 30, timeoutMinutes: 10 },
  },
});

type Change = (input: ClearInput) => void;
const report = (i: ClearInput) => i.result!.evaluation!.report;

/** The table: each condition of "all clear", removed alone. */
const CONDITIONS: Array<[string, string, Change]> = [
  ['not-ok', 'status', i => (i.status = 'unavailable')],
  ['drift-unavailable', 'no result', i => (i.result = undefined)],
  ['nothing-compared', 'no report', i => (i.result!.evaluation = undefined)],
  ['evaluation-failed', 'failed', i => (i.result!.failedAt = ago(1))],
  ['outdated', 'outdated', i => (i.result!.outdated = true)],
  ['desired-not-current', 'stale', i => (i.desired.status = 'stale')],
  [
    'desired-not-read-again',
    'read failed',
    i => (i.desired.lastRead = 'invalid-update'),
  ],
  ['desired-not-read-again', 'read old', i => (i.desired.fetchedAt = ago(71))],
  [
    'spaces-not-current',
    'read failed',
    i => (i.sources.spaces.status = 'stale'),
  ],
  [
    'spaces-not-current',
    'refused update',
    i => (i.sources.spaces.status = 'invalid-update'),
  ],
  [
    'spaces-not-current',
    'read old',
    i => (i.sources.spaces.fetchedAt = ago(36)),
  ],
  [
    'annotations-not-current',
    'read failed',
    i => (i.sources.annotations.status = 'stale'),
  ],
  [
    'annotations-not-current',
    'read old',
    i => (i.sources.annotations.fetchedAt = ago(36)),
  ],
  ['configuration-invalid', 'a section', i => i.invalidSections.push('drift')],
  [
    'report-deviation',
    'deviation',
    i => report(i).deviations.push('desired-state-stale'),
  ],
  [
    'environment-not-checked',
    'environment',
    i => report(i).notCheckedEnvironments.push('env-x'),
  ],
  ['inventory-partial', 'partial', i => (i.freshness!.coverage = 'partial')],
  [
    'products-partial',
    'partial',
    i => (report(i).apiProducts = { coverage: 'partial' }),
  ],
  [
    'products-not-compared',
    'switch off',
    i => report(i).warnings!.push('api-products-not-compared'),
  ],
  [
    'inventory-not-current',
    'warning',
    i => i.freshness!.warnings.push('last-run-failed'),
  ],
  ['collector-off', 'off', i => i.freshness!.warnings.push('collector-off')],
  ['inventory-partial', 'warned', i => i.freshness!.warnings.push('partial')],
  [
    'environment-not-checked',
    'by the inventory',
    i => i.freshness!.warnings.push('environments-not-checked'),
  ],
  [
    'inventory-not-current',
    'outdated',
    i => i.freshness!.warnings.push('outdated'),
  ],
  [
    'inventory-not-current',
    'stale environment',
    i => i.freshness!.warnings.push('environments-stale'),
  ],
  ...['annotations', 'organizations', 'schedules', 'sources'].map(
    (section): [string, string, Change] => [
      'configuration-invalid',
      section,
      i => i.invalidSections.push(section),
    ],
  ),
  ...['unavailable', 'loading'].map((status): [string, string, Change] => [
    'annotations-not-current',
    status,
    i => (i.sources.annotations.status = status),
  ]),
  ['no-freshness', 'none', i => (i.freshness = undefined)],
];

describe('whyNotClear', () => {
  it('finds nothing against a whole and current comparison', () => {
    expect(whyNotClear(sound())).toEqual([]);
    const without = sound();
    without.sources.spaces = { status: 'not-configured' };
    without.sources.annotations = { status: 'off' };
    without.invalidSections = ['dormancy'];
    expect(whyNotClear(without)).toEqual([]);
  });

  it.each(CONDITIONS)('says %s alone (%s)', (reason, _case, change) => {
    const input = sound();
    change(input);
    expect(whyNotClear(input)).toContain(reason);
  });
});

describe('the freshness reasons', () => {
  it('say old or failed only for an inventory that is', () => {
    const input = sound();
    input.freshness!.warnings = [
      'partial',
      'environments-not-checked',
      'collector-off',
    ];
    expect(whyNotClear(input)).not.toContain('inventory-not-current');
  });

  it('count a source old only past two periods and one run', () => {
    const input = sound();
    input.sources.spaces.fetchedAt = ago(33);
    input.sources.annotations.fetchedAt = ago(33);
    input.desired.fetchedAt = ago(65);
    expect(whyNotClear(input)).toEqual([]);
  });
});

describe('findingReasons', () => {
  const counts = (deviations: number, unknown: number) => ({
    deviations,
    unknown,
  });
  it('says what deviates or is unknown, its own and shared apart', () => {
    expect(findingReasons(counts(0, 0), counts(0, 0))).toEqual([]);
    expect(findingReasons(counts(1, 1), counts(0, 0))).toEqual([
      'deviations',
      'unknown-items',
    ]);
    expect(findingReasons(counts(0, 0), counts(1, 1))).toEqual([
      'shared-deviations',
      'shared-unknown-items',
    ]);
  });
});

const finding = (
  name: string,
  extra: Partial<DriftFinding> = {},
): DriftFinding => ({
  kind: 'missing',
  resourceType: 'proxy',
  environment: 'env-a',
  name,
  attributes: [],
  notDeclared: [],
  ...extra,
});

const row = (name: string): MatrixRow => ({
  kind: 'proxy',
  name,
  listed: true,
  revisionSkew: 'no',
  cells: [
    {
      environment: 'env-a',
      status: 'deployed',
      revisions: [{ revision: '1' }],
    },
  ],
});

/** `seen-api` is observed and placed; every other name is only declared. */
const view = {
  document: {
    schemaVersion: '1.1',
    spaces: [
      {
        id: 'by-name',
        title: 'N',
        owner: 'o',
        proxies: [
          { name: 'seen-api' },
          { name: 'gone-api' },
          { name: 'both-api' },
        ],
      },
      {
        id: 'by-pattern',
        title: 'P',
        owner: 'o',
        proxyPatterns: ['pay-*'],
      },
      { id: 'two', title: 'T', owner: 'o', proxyPatterns: ['*-shared'] },
      { id: 'one', title: 'O', owner: 'o', proxyPatterns: ['x-*'] },
    ],
  },
  proxyRows: new Map([['seen-api', row('seen-api')]]),
  spaces: new Map([
    [
      'by-name',
      {
        summary: { id: 'by-name' },
        rows: [
          row('seen-api'),
          { ...row('used-flow'), kind: 'sharedFlow' as const },
        ],
      },
    ],
  ]),
} as any;
const claims = [
  {
    space: 'annotated',
    proxies: ['noted-api', 'both-api'],
    entity: 'system:default/a',
  },
] as any;

describe('placeFindings', () => {
  const findings = [
    finding('seen-api', { kind: 'changed' }),
    finding('gone-api'),
    finding('pay-api'),
    finding('noted-api'),
    finding('both-api'),
    finding('x-shared'),
    finding('orphan-api'),
    finding('pay-api/settings', {
      resourceType: 'keyValueMap',
      scope: 'proxy',
    }),
    finding('used-flow', { resourceType: 'sharedFlow', kind: 'changed' }),
    finding('lost-flow', { resourceType: 'sharedFlow' }),
    finding('unused-flow', {
      resourceType: 'sharedFlow',
      kind: 'unmanaged',
    }),
    finding('backend', { resourceType: 'targetServer' }),
  ];
  const placed = placeFindings(findings, view, claims);
  const of = (id: string) => ({
    own: placed.spaces.get(id)?.own.map(f => f.name),
    shared: placed.spaces.get(id)?.shared.map(f => f.name),
  });

  it('gives a declared proxy that does not exist to the Space its rule names', () => {
    expect(of('by-name').own).toEqual(['seen-api', 'gone-api', 'both-api']);
    expect(of('by-pattern').own).toEqual(['pay-api', 'pay-api/settings']);
    expect(of('annotated').own).toEqual(['noted-api']);
  });

  it('gives a proxy claimed by two Spaces to both', () => {
    expect(of('two').own).toEqual(['x-shared']);
    expect(of('one').own).toEqual(['x-shared']);
  });

  it('shares what a Space runs with, and what no one can be told to use', () => {
    expect(of('by-name').shared).toEqual(['used-flow', 'lost-flow', 'backend']);
    expect(of('by-pattern').shared).toEqual(['lost-flow', 'backend']);
  });

  it('keeps apart what no Space holds', () => {
    expect(placed.outside.map(f => f.name)).toEqual([
      'orphan-api',
      'unused-flow',
    ]);
  });
});

describe('driftStatus', () => {
  const none = { outdated: false };
  it.each([
    ['ok', undefined, 'unavailable'],
    ['ok', none, 'collecting'],
    ['ok', { ...none, failedAt: 'now' }, 'unavailable'],
    ['ok', { ...none, evaluation: {} as any }, 'ok'],
    ['collecting', none, 'collecting'],
  ] as const)('of %s with %j is %s', (loaded, result, expected) => {
    expect(driftStatus(loaded, result)).toBe(expected);
  });
});

describe('placedFor', () => {
  it('places the findings of a report once for one view', () => {
    const held = {
      document: { schemaVersion: '1.1', spaces: [] },
      proxyRows: new Map(),
      spaces: new Map(),
    } as any;
    const made = { findings: [finding('a-api')] } as any;
    const first = placedFor(made, held);
    expect(placedFor(made, held)).toBe(first);
    expect(placedFor({ ...made }, held)).not.toBe(first);
    expect(placedFor(made, { ...held })).not.toBe(first);
  });
});
