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
    // Proved through the day before the read, wherever something was read.
    const read_ = new Set(['env-dev', 'env-prod']);
    expect(byKey(verdicts)).toEqual(
      byKey(
        golden.map(v =>
          read_.has(v.environment) ? { ...v, through: isoDay(1) } : v,
        ),
      ),
    );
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

  it('ends its windows where the data ends, and its staleness at the read', () => {
    // Read now, proved through yesterday only.
    const input = one({
      covered: 7,
      days: [{ date: isoDay(7), requests: 3, errors: 0 }],
    });
    input.runs[0].dataThrough = ago(1).toISOString();
    expect(verdict(input).windows['7']).toEqual({ requests: 3, errors: 0 });
    expect(verdict(input).reason).not.toBe('usage-run-stale');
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

  // "Unused" needs every source to agree: any trace of a call prevents it.
  describe('any trace of a call', () => {
    const call = (back: number, requests = 1) => ({
      date: isoDay(back),
      requests,
      errors: 0,
    });

    it.each([0, 1, 29, 89])(
      'a call %i days ago keeps the proxy from being called dead',
      back => {
        expect(verdict(one({ days: [call(back)] })).status).not.toBe('dead');
      },
    );

    it('cannot tell when the remembered call and the sums disagree', () => {
      expect(verdict(one({ lastSeen: isoDay(1) }))).toMatchObject({
        status: 'unknown',
        reason: 'contradiction:dead',
      });
      // Older than what was read: it proves a use, and no rule of no call holds over it.
      expect(
        verdict(one({ covered: 20, lastSeen: isoDay(40), age: 400 })).status,
      ).toBe('unknown');
      expect(verdict(one({ lastSeen: isoDay(95) })).status).toBe('dead');
    });

    it('counts errors without calls as a trace', () => {
      expect(
        verdict(one({ days: [{ date: isoDay(1), requests: 0, errors: 1 }] })),
      ).toMatchObject({ status: 'unknown' });
    });

    it('takes a call of a day after the data it proves from, today included', () => {
      const input = one({ days: [call(0)] });
      input.runs[0].dataThrough = ago(1).toISOString();
      expect(verdict(input)).toMatchObject({
        status: 'active',
        lastCallDate: isoDay(0),
        reason: 'called-today-only',
      });
    });

    it('holds a rule with exactly the calls it allows, and not one more', () => {
      const rule = (requests: number) => {
        const input = one({ days: requests ? [call(3, requests)] : [] });
        input.rules = [
          { id: 'few', windowDays: 30, maxRequests: 5, severity: 'low' },
        ];
        return verdict(input).status;
      };
      expect([rule(0), rule(5), rule(6)]).toEqual(['few', 'few', 'active']);
    });

    it('holds an error-rate rule from its thresholds on', () => {
      const of = (requests: number, errors: number) =>
        verdict(one({ days: [{ date: isoDay(1), requests, errors }] })).status;
      const only = (environment: string) => {
        const input = one({
          days: [{ date: isoDay(1), requests: 100, errors: 50 }],
        });
        input.deployments[0].environment = environment;
        input.runs[0].environment = environment;
        input.series[0].environment = environment;
        return verdict(input).status;
      };
      expect([of(100, 50), of(99, 99), of(100, 49)]).toEqual([
        'active',
        'active',
        'active',
      ]);
      expect([only('env-prod'), only('prod')]).toEqual(['failing', 'active']);
    });

    // Whatever else is said, one more call of the period, from any source, never leaves the proxy unused.
    it('never calls unused a proxy with a call in the period, wherever it is told', () => {
      let seed = 11;
      const random = (n: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
      };
      const none = config.dormancy.rules.filter(
        (r: Json) => r.maxRequests === 0,
      );
      const wrong: unknown[] = [];
      let unused = 0;
      for (let round = 0; round < 3000; round++) {
        const covered = random(2) ? 90 : random(95);
        const input = one({ covered, age: random(2) ? 400 : random(100) });
        if (random(3) === 0) {
          input.runs[0].dataThrough = ago(random(3)).toISOString();
        }
        if (none.some((r: Json) => r.id === verdict(input).status)) unused++;
        const back = random(100);
        const source = random(3);
        if (source !== 1) {
          input.series = [
            { environment: 'prod', proxy: 'p', days: [call(back)] },
          ];
        }
        if (source !== 0) {
          input.lastSeen = [
            { environment: 'prod', proxy: 'p', date: isoDay(back) },
          ];
        }
        const got = verdict(input);
        const rule = none.find((r: Json) => r.id === got.status);
        if (rule && back < rule.windowDays) {
          wrong.push({ round, covered, back, source, status: got.status });
        }
      }
      expect(wrong).toEqual([]);
      expect(unused).toBeGreaterThan(100);
    });
  });

  describe('dates that cannot be read, or are of the future', () => {
    it.each(['not a date', '2027-01-01T00:00:00Z'])(
      'says nothing on a reading dated %s',
      lastRunAt => {
        const input = one({});
        input.runs[0].lastRunAt = lastRunAt;
        expect(verdict(input)).toMatchObject({
          status: 'unknown',
          reason: 'read-date-invalid',
        });
      },
    );

    it('says nothing on data said to end at a date nobody can read', () => {
      const input = one({});
      input.runs[0].dataThrough = 'soon';
      expect(verdict(input).reason).toBe('read-date-invalid');
    });

    it.each(['yesterday', '2027-01-01', '2026-02-30', ''])(
      'says nothing on a call dated "%s"',
      date => {
        const series = one({ days: [{ date, requests: 1, errors: 0 }] });
        const seen = one({ lastSeen: date });
        if (!date) seen.lastSeen = [{ environment: 'prod', proxy: 'p', date }];
        for (const input of [series, seen]) {
          expect(verdict(input)).toMatchObject({
            status: 'unknown',
            reason: 'call-date-invalid',
          });
        }
      },
    );

    it.each(['unreadable', '2027-01-01T00:00:00Z', ''])(
      'cannot tell the age of a deployment dated "%s"',
      deployStartTime => {
        const input = one({});
        input.deployments[0].deployStartTime = deployStartTime;
        expect(verdict(input)).toMatchObject({
          status: 'unknown',
          reason: 'deploy-date-unknown:dead',
        });
      },
    );
  });

  it('gives one verdict for two revisions deployed at once, on the newer one', () => {
    const input = one({});
    input.deployments.push({
      environment: 'prod',
      proxy: 'p',
      deployStartTime: ago(5).toISOString(),
    });
    const { verdicts } = classifyUsage(input);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ reason: 'too-recent:dead' });
  });

  describe('several exceptions for one proxy', () => {
    const at = (assignments: UsageInput['assignments']) => {
      const input = one({});
      input.assignments = assignments;
      return verdict(input);
    };
    const batch = { proxy: 'p', lifecycleException: 'batch' };
    const quiet = { proxy: 'p', lifecycleException: 'quiet' };
    const gone = { ...quiet, expiresAt: isoDay(2) };

    it('is protected by any one that is valid, whatever their order', () => {
      for (const list of [
        [quiet, gone],
        [gone, quiet],
      ]) {
        expect(at(list)).toMatchObject({ status: 'exempt' });
      }
    });

    it('adds up what they silence', () => {
      expect(at([batch]).status).toBe('dead');
      expect(at([batch, quiet]).status).toBe('exempt');
    });

    it('protects until the end of the day it ends', () => {
      expect(at([{ ...quiet, expiresAt: isoDay(0) }]).status).toBe('exempt');
      expect(at([{ ...quiet, expiresAt: isoDay(1) }])).toMatchObject({
        status: 'dead',
        reason: 'exception-expired',
      });
    });

    it('cannot tell when an exception has a date nobody can read', () => {
      expect(at([{ ...quiet, expiresAt: 'next spring' }])).toMatchObject({
        status: 'unknown',
        reason: 'exception-date-invalid',
      });
    });
  });

  describe('at the boundaries', () => {
    type Rules = UsageInput['rules'];
    const call = (back: number, requests = 1, errors = 0) => ({
      date: isoDay(back),
      requests,
      errors,
    });
    const few = (window: number, extra: object = {}): Rules => [
      {
        id: 'few',
        windowDays: window,
        maxRequests: 5,
        severity: 'low',
        ...extra,
      },
    ];
    const with_ = (over: Parameters<typeof one>[0], rules: Rules) => {
      const input = one(over);
      input.rules = rules;
      return verdict(input);
    };

    it('counts a window and the covered days up to their last day, not the next', () => {
      expect(with_({ days: [call(7)] }, few(30)).windows['7'].requests).toBe(0);
      expect(with_({ days: [call(6)] }, few(30)).windows['7'].requests).toBe(1);
      expect(
        with_({ covered: 7, days: [call(7)] }, few(30)).windows['90'].requests,
      ).toBe(0);
    });

    it('sees a remembered call up to the last day of the window', () => {
      expect(with_({ lastSeen: isoDay(30) }, few(30)).status).toBe('few');
      expect(with_({ lastSeen: isoDay(29) }, few(30)).reason).toBe(
        'contradiction:few',
      );
    });

    it('takes a remembered call for proof only of a rule of no call, inside its window', () => {
      const none = [{ ...few(30)[0], maxRequests: 0 }];
      expect(with_({ covered: 10, lastSeen: isoDay(29) }, none).status).toBe(
        'active',
      );
      expect(with_({ covered: 10, lastSeen: isoDay(30) }, none).reason).toBe(
        'coverage:few',
      );
      expect(with_({ covered: 10, lastSeen: isoDay(20) }, few(30)).reason).toBe(
        'coverage:few',
      );
      expect(with_({ covered: 10, days: [call(1, 6)] }, few(30)).status).toBe(
        'active',
      );
    });

    it('wants at least the calls a rule names, none for a rate', () => {
      const between = few(30, { minRequests: 3 });
      expect(with_({ days: [call(1, 3)] }, between).status).toBe('few');
      expect(with_({ days: [call(1, 2)] }, between).status).toBe('active');
      const rate: Rules = [
        {
          id: 'broken',
          windowDays: 7,
          minErrorRate: 0,
          severity: 'low',
        },
      ];
      expect(with_({}, rate).status).toBe('active');
      expect(with_({ covered: 7, days: [call(1)] }, rate).status).toBe(
        'broken',
      );
    });

    it('takes a reading of exactly the tolerance, and a clock a few minutes ahead', () => {
      const readAgo = (ms: number) =>
        verdict(one({ lastRunAt: new Date(NOW.getTime() - ms) })).reason;
      expect(readAgo(24 * 3_600_000)).toBeUndefined();
      expect(readAgo(24 * 3_600_000 + 1000)).toBe('usage-run-stale');
      expect(readAgo(-5 * 60_000)).toBeUndefined();
      expect(readAgo(-5 * 60_000 - 1000)).toBe('read-date-invalid');
      expect(verdict(one({ covered: 0 })).reason).toBe('not-read');
    });

    it('asks the longest of the overrides, and takes one the data just covers', () => {
      const input = one({ days: [call(40)] });
      input.rules = [
        {
          id: 'dormant',
          windowDays: 30,
          maxRequests: 0,
          severity: 'low',
        },
      ];
      input.exceptions = {
        month: { skipRules: [], windowDaysOverride: 30 },
        quarter: { skipRules: [], windowDaysOverride: 90 },
      };
      input.assignments = [
        { proxy: 'p', lifecycleException: 'month' },
        { proxy: 'p', lifecycleException: 'quarter' },
      ];
      expect(verdict(input).status).toBe('exempt');
      input.series = [];
      expect(verdict(input).status).toBe('dormant');
    });

    it('never exempts what no rule names, and says the class it does not know', () => {
      const input = one({ covered: 10 });
      input.assignments = [{ proxy: 'p', lifecycleException: 'batch' }];
      expect(verdict(input).status).toBe('unknown');
      // Every rule silenced on an undecided verdict: nothing was silenced to speak of.
      input.assignments = [{ proxy: 'p', lifecycleException: 'quiet' }];
      expect(verdict(input).status).toBe('active');
      input.assignments = [
        { proxy: 'p', lifecycleException: 'nope', expiresAt: isoDay(9) },
      ];
      expect(verdict(input).reason).toBe('coverage:dead');
      const dead = one({});
      dead.assignments = input.assignments;
      expect(verdict(dead).reason).toBe('exception-class-undefined');
    });

    it('ends an exception at the first instant of the next day', () => {
      const input = one({});
      input.now = new Date('2026-11-30T00:00:00Z');
      input.runs[0].lastRunAt = input.now.toISOString();
      input.assignments = [
        { proxy: 'p', lifecycleException: 'quiet', expiresAt: '2026-11-29' },
      ];
      expect(verdict(input).status).toBe('dead');
    });

    it('cannot date two revisions when one has no readable date', () => {
      const input = one({});
      input.deployments.push({
        environment: 'prod',
        proxy: 'p',
        deployStartTime: 'unreadable',
      });
      expect(verdict(input).reason).toBe('deploy-date-unknown:dead');
    });
  });

  describe('the day a verdict is proved through', () => {
    it('is never today', () => {
      expect(verdict(one({})).through).toBe(isoDay(1));
      const input = one({});
      input.runs[0].dataThrough = ago(3).toISOString();
      input.toleranceHours = 100;
      expect(verdict(input).through).toBe(isoDay(3));
      expect(verdict(one({ status: 'failed' })).through).toBeUndefined();
    });

    it('refuses old data behind a fresh reading', () => {
      const input = one({});
      input.runs[0].dataThrough = ago(2).toISOString();
      expect(verdict(input)).toMatchObject({
        status: 'unknown',
        reason: 'usage-run-stale',
      });
    });
  });

  it('adds up two entries for one proxy, whichever comes first', () => {
    const day = (back: number) => ({
      date: isoDay(back),
      requests: 2,
      errors: 0,
    });
    const entry = (days: ReturnType<typeof day>[]) => ({
      environment: 'prod',
      proxy: 'p',
      days,
    });
    for (const series of [
      [entry([day(1)]), entry([])],
      [entry([]), entry([day(1)])],
      [entry([day(1)]), entry([day(1)])],
    ]) {
      const input = { ...one({}), series };
      const got = verdict(input);
      expect(got.status).toBe('active');
      expect(got.windows['7'].requests).toBe(
        series[0].days.length + series[1].days.length > 1 ? 4 : 2,
      );
    }
    const seen = one({});
    seen.lastSeen = [
      { environment: 'prod', proxy: 'p', date: isoDay(1) },
      { environment: 'prod', proxy: 'p', date: isoDay(200) },
    ];
    expect(verdict(seen).lastCallDate).toBe(isoDay(1));
  });

  it('calls an error without a call a contradiction', () => {
    expect(
      verdict(one({ days: [{ date: isoDay(1), requests: 0, errors: 1 }] })),
    ).toMatchObject({ reason: 'contradiction:dead' });
  });

  it('takes a rule as not holding over an override the data does not cover', () => {
    const input = one({ covered: 40 });
    input.rules = [
      { id: 'dormant', windowDays: 30, maxRequests: 0, severity: 'low' },
    ];
    input.assignments = [{ proxy: 'p', lifecycleException: 'longview' }];
    expect(verdict(input)).toMatchObject({
      status: 'exempt',
      silencedRule: 'dormant',
    });
  });

  it('keeps the grace of a rule that is not about silence', () => {
    const input = one({
      age: 5,
      days: [{ date: isoDay(1), requests: 10, errors: 10 }],
    });
    input.rules = [
      {
        id: 'broken',
        windowDays: 7,
        minErrorRate: 0.5,
        minDeployedDays: 30,
        severity: 'low',
      },
    ];
    expect(verdict(input).reason).toBe('too-recent:broken');
  });

  it('counts no covered day of a read that failed, whatever it says', () => {
    expect(verdict(one({ status: 'failed' })).dataCoverageDays).toBe(0);
  });
});
