/** The dormancy engine (LOT-022, #33): a proxy is never called unused on traffic that was not read. */
import fs from 'node:fs';
import path from 'node:path';
import { classifyUsage, UsageInput } from './usage';

type Json = any;
const DIR = path.resolve(__dirname, '../../../../fixtures/apigee');
// test: reads fixtures of this repository, names written in the test
// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
const read = (file: string): Json =>
  JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));

const dataset = read('dataset.json');
const usageSeries = read('expected/usage-series.json');
const golden: Json[] = read('expected/usage.json');
const config = dataset.illustrativeConfig;
const NOW = new Date(dataset.now);
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const isoDay = (days: number) => ago(days).toISOString().slice(0, 10);

const fixtureInput = (): UsageInput => ({
  deployments: read('expected/snapshot.json')
    .deployments.filter((d: Json) => d.kind === 'proxy')
    .map((d: Json) => ({
      environment: d.environment,
      proxy: d.name,
      deployStartTime: d.deployStartTime,
    })),
  runs: usageSeries.runs,
  series: usageSeries.series,
  lastSeen: dataset.lastSeen,
  windows: dataset.windows,
  rules: config.dormancy.rules,
  exceptions: config.dormancy.exceptions,
  assignments: config.exceptionAssignments,
  toleranceHours: config.usageToleranceHours,
  now: NOW,
});

const key = (v: Json) => `${v.environment}/${v.proxy}`;
const byKey = (list: Json[]) => Object.fromEntries(list.map(v => [key(v), v]));

/** One proxy, deployed long ago, in an environment read `covered` days back from `now`. */
const one = (over: {
  covered?: number;
  status?: 'ok' | 'failed' | 'partial';
  days?: Array<{ date: string; requests: number; errors: number }>;
  age?: number | null;
  lastRunAt?: Date;
  lastSeen?: string;
}): UsageInput => ({
  deployments: [
    {
      environment: 'prod',
      proxy: 'p',
      ...(over.age === null
        ? {}
        : { deployStartTime: ago(over.age ?? 400).toISOString() }),
    },
  ],
  runs: [
    {
      environment: 'prod',
      status: over.status ?? 'ok',
      dataCoverageDays: over.covered ?? 90,
      lastRunAt: (over.lastRunAt ?? NOW).toISOString(),
    },
  ],
  series: over.days
    ? [{ environment: 'prod', proxy: 'p', days: over.days }]
    : [],
  lastSeen: over.lastSeen
    ? [{ environment: 'prod', proxy: 'p', date: over.lastSeen }]
    : [],
  windows: [7, 30, 90],
  rules: config.dormancy.rules,
  exceptions: config.dormancy.exceptions,
  assignments: [],
  toleranceHours: 24,
  now: NOW,
});
const verdict = (input: UsageInput) => classifyUsage(input).verdicts[0];
const RULE_IDS = config.dormancy.rules.map((r: Json) => r.id);

describe('classifyUsage', () => {
  it('gives the golden verdicts of the fixtures', () => {
    const { verdicts } = classifyUsage(fixtureInput());
    expect(byKey(verdicts)).toEqual(byKey(golden));
  });

  it('warns of an exception class nobody defined', () => {
    expect(classifyUsage(fixtureInput()).undefinedExceptionClasses).toEqual(
      dataset.expectedConfigWarnings.undefinedExceptionClasses,
    );
  });

  it('knows nothing of an environment whose last read is too old', () => {
    const { verdicts } = classifyUsage({
      ...fixtureInput(),
      now: new Date(NOW.getTime() + 25 * 3_600_000),
    });
    expect(
      verdicts.filter(v => v.environment === 'env-prod').map(v => v.status),
    ).not.toContainEqual(expect.not.stringMatching(/^unknown$/));
    expect(verdicts.find(v => v.environment === 'env-prod')!.reason).toBe(
      'usage-run-stale',
    );
  });

  it.each([['nothing was read', { runs: [] }, 'not-read']])(
    'says %s',
    (_n, over, reason) => {
      expect(verdict({ ...one({}), ...over })).toMatchObject({
        status: 'unknown',
        reason,
        dataCoverageDays: 0,
      });
    },
  );

  it.each([
    ['failed', 'analytics-unavailable'],
    ['partial', 'partial-read'],
  ] as const)('never names a rule after a %s read', (status, reason) => {
    expect(verdict(one({ status }))).toMatchObject({
      status: 'unknown',
      reason,
    });
  });

  it('is undecided when fewer days were read than the rule asks', () => {
    expect(verdict(one({ covered: 89 }))).toMatchObject({
      status: 'unknown',
      reason: 'coverage:dead',
    });
    expect(verdict(one({ covered: 90 }))).toMatchObject({ status: 'dead' });
  });

  it('says of a proxy deployed after the start of the period that it is too recent to tell', () => {
    expect(verdict(one({ age: 29 }))).toMatchObject({
      status: 'unknown',
      reason: 'too-recent:dead',
    });
    // Old enough for the month, not for the quarter: the month is what is said.
    expect(verdict(one({ age: 30 }))).toMatchObject({ status: 'dormant' });
  });

  it('wants the whole period after the deployment, whatever grace the rule gives', () => {
    const input = one({ age: 45 });
    input.rules = [
      {
        id: 'quiet',
        windowDays: 90,
        maxRequests: 0,
        minDeployedDays: 1,
        severity: 'low',
      },
    ];
    expect(verdict(input)).toMatchObject({
      status: 'unknown',
      reason: 'too-recent:quiet',
    });
  });

  it('cannot tell when the deployment date is not known', () => {
    expect(verdict(one({ age: null }))).toMatchObject({
      status: 'unknown',
      reason: 'deploy-date-unknown:dead',
    });
  });

  it('counts its windows back from the day of the read, not from today', () => {
    // Read 20 hours ago: today holds nothing and is not one of the days that were read.
    const readAt = new Date(NOW.getTime() - 20 * 3_600_000);
    const input = one({
      lastRunAt: readAt,
      covered: 7,
      days: [{ date: isoDay(7), requests: 3, errors: 0 }],
    });
    expect(verdict(input).windows['7']).toEqual({ requests: 3, errors: 0 });
  });

  it('gives no rule to any proxy without usage data, whatever the rules', () => {
    for (let covered = 0; covered < 7; covered++) {
      expect(RULE_IDS).not.toContain(verdict(one({ covered })).status);
    }
  });

  it('never makes a verdict worse by adding an exception', () => {
    const rank: Record<string, number> = {
      active: 0,
      exempt: 0,
      unknown: 0,
      failing: 2,
      dormant: 2,
      dead: 3,
    };
    const classes = Object.keys(config.dormancy.exceptions);
    for (const covered of [0, 6, 29, 30, 89, 90]) {
      for (const age of [5, 40, 400]) {
        for (const last of [undefined, 1, 20, 60]) {
          const input = one({
            covered,
            age,
            days:
              last === undefined
                ? undefined
                : [{ date: isoDay(last), requests: 1, errors: 1 }],
          });
          const before = verdict(input);
          for (const cls of classes) {
            const after = verdict({
              ...input,
              assignments: [{ proxy: 'p', lifecycleException: cls }],
            });
            const worse =
              rank[after.status] > rank[before.status] ||
              (before.status !== 'unknown' && after.status === 'unknown');
            expect({ covered, age, last, cls, worse }).toMatchObject({
              worse: false,
            });
          }
        }
      }
    }
  });

  it('classifies nothing without a rule', () => {
    expect(verdict({ ...one({}), rules: [] })).toMatchObject({
      status: 'active',
    });
  });
});
