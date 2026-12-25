/** When "nothing differs" may be said, and where each finding belongs. Pure: no database. */
import type {
  DriftFinding,
  MatrixRow,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ClearInput, driftStatus, placeFindings, whyNotClear } from './drift';

const sound = (): ClearInput => ({
  status: 'ok',
  outdated: false,
  failed: false,
  desired: { status: 'loaded', lastRead: 'ok' },
  report: {
    deviations: [],
    warnings: [],
    notCheckedEnvironments: [],
  },
  freshness: { coverage: 'complete', warnings: [] },
});

type Change = (input: ClearInput) => void;

/** The table: each condition of "all clear", removed alone. */
const CONDITIONS: Array<[string, Change]> = [
  ['not-ok', i => (i.status = 'unavailable')],
  ['nothing-compared', i => (i.report = undefined)],
  ['evaluation-failed', i => (i.failed = true)],
  ['outdated', i => (i.outdated = true)],
  ['desired-not-current', i => (i.desired.status = 'stale')],
  ['desired-not-read-again', i => (i.desired.lastRead = 'invalid-update')],
  ['report-deviation', i => i.report!.deviations.push('desired-state-stale')],
  [
    'environment-not-checked',
    i => i.report!.notCheckedEnvironments.push('env-x'),
  ],
  ['inventory-partial', i => (i.freshness!.coverage = 'partial')],
  ['products-partial', i => (i.report!.apiProducts = { coverage: 'partial' })],
  [
    'products-not-compared',
    i => i.report!.warnings!.push('api-products-not-compared'),
  ],
  ['inventory-not-current', i => i.freshness!.warnings.push('collector-off')],
  ['no-freshness', i => (i.freshness = undefined)],
];

describe('whyNotClear', () => {
  it('finds nothing against a whole and current comparison', () => {
    expect(whyNotClear(sound())).toEqual([]);
  });

  it.each(CONDITIONS)('says %s alone', (reason, change) => {
    const input = sound();
    change(input);
    expect(whyNotClear(input)).toContain(reason);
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
