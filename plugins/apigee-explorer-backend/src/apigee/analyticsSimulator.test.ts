/** Against a simulated API that answers badly: a number only when one was read (#32, review of #173). */
import {
  createSimulatedUsageSource,
  SIMULATED_NOTICE,
  SimulatedDay,
  SimulatedFaults,
  SimulatedTraffic,
  simulatedAnalyticsTransport,
} from './analyticsSimulator';
import { createApigeeUsageSource } from './analytics';
import { AnalyticsUnavailable } from './errors';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const range = { from: new Date('2026-11-01T00:00:00Z'), to: NOW };
const day = (n: number, requests = 3, errors = 1): SimulatedDay => ({
  date: `2026-11-${String(n).padStart(2, '0')}`,
  requests,
  errors,
});
const traffic: SimulatedTraffic = {
  prod: { a: [day(3), day(4)], b: [day(5, 7, 0)] },
};

const read = (
  faults: SimulatedFaults = {},
  t: SimulatedTraffic = traffic,
  pageSize?: number,
) =>
  createSimulatedUsageSource(t, faults, { pageSize }).collectUsage(
    'my-org',
    'prod',
    range,
  );
const refused = (reason: string) => ({ name: 'AnalyticsUnavailable', reason });

/** A fault in the first value of the first row, for the metric given. */
const spoil = (metric: number, value: object | null): SimulatedFaults => ({
  rows: rows => {
    const values: any[] = rows[0]?.metrics[metric].values ?? [];
    if (!values.length) return rows;
    if (value === null) values.shift();
    else values[0] = { ...values[0], ...value };
    return rows;
  },
});

const noTotalFault: SimulatedFaults = { total: () => ({}) };

describe('the simulated Analytics', () => {
  it('says that it is simulated', async () => {
    expect(createSimulatedUsageSource(traffic).simulated).toBe(true);
    const answer = await simulatedAnalyticsTransport(traffic)({
      method: 'GET',
      url: 'https://x.invalid/v1/organizations/my-org/environments/prod/stats/apiproxy?timeRange=11/01/2026%2000:00~11/30/2026%2012:00&limit=10&offset=0',
      headers: {},
      signal: new AbortController().signal,
    });
    expect(answer.body).toContain(SIMULATED_NOTICE);
  });

  it('is read whole when nothing is wrong', async () => {
    const got = await read();
    expect(got.complete).toBe(true);
    expect(got.series.map(s => [s.proxy, s.days.length])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    // Proved through yesterday, never today.
    expect([got.from, got.to]).toEqual([
      '2026-11-01',
      '2026-11-29T23:59:00.000Z',
    ]);
  });

  it.each([
    ['a missing count', spoil(0, null)],
    ['errors without their total', spoil(1, null)],
    ['an empty value', spoil(0, { value: '' })],
    ['a blank value', spoil(0, { value: '  ' })],
    ['a word for a value', spoil(0, { value: 'NaN' })],
    ['a number that is no string', spoil(0, { value: 0 })],
    ['half a call', spoil(0, { value: '0.5' })],
    ['a negative count', spoil(0, { value: '-1' })],
    ['a time in seconds', spoil(0, { timestamp: 1_796_083_200 })],
    ['a time in microseconds', spoil(0, { timestamp: 1.796e15 })],
    [
      'a day before the range',
      spoil(0, { timestamp: Date.parse('2026-10-31T00:00:00Z') }),
    ],
    [
      'a day after the range',
      spoil(0, { timestamp: Date.parse('2026-12-01T00:00:00Z') }),
    ],
    [
      'the same day twice',
      spoil(0, { timestamp: Date.parse('2026-11-04T00:00:00Z') }),
    ],
    ['a row twice', { rows: rows => [...rows, ...rows] } as SimulatedFaults],
    [
      'a row without values',
      {
        rows: rows => {
          rows[0].metrics.forEach(m => (m.values = []));
          return rows;
        },
      } as SimulatedFaults,
    ],
  ])('refuses %s', async (_n, faults) => {
    await expect(read(faults)).rejects.toMatchObject(refused('unreadable'));
  });

  it.each([
    ['an empty object', { body: () => ({}) }],
    ['no environment', { body: () => ({ environments: [] }) }],
    [
      'a total without proxies',
      {
        body: () => ({
          environments: [
            { name: 'prod', metrics: [{ name: 'sum(message_count)' }] },
          ],
        }),
      },
    ],
    ['no row at all', { rows: () => [] }],
  ] as Array<[string, SimulatedFaults]>)(
    'takes %s for nothing said, never for no traffic',
    async (_n, faults) => {
      await expect(read(faults)).rejects.toMatchObject(refused('nothing-said'));
    },
  );

  it('takes an environment without any data for nothing said', async () => {
    await expect(read({}, { prod: {} })).rejects.toMatchObject(
      refused('nothing-said'),
    );
  });

  it('refuses an inverted range', async () => {
    await expect(
      createSimulatedUsageSource(traffic).collectUsage('my-org', 'prod', {
        from: NOW,
        to: range.from,
      }),
    ).rejects.toMatchObject(refused('nothing-said'));
  });

  it('marks the day that is not over, and no other', async () => {
    const got = await read({}, { prod: { a: [day(29), day(30)] } });
    expect(got.series[0].days.map(d => [d.date, d.partial])).toEqual([
      ['2026-11-30', true],
      ['2026-11-29', undefined],
    ]);
  });

  it('ends a range at midnight on the day before', async () => {
    const got = await createSimulatedUsageSource(traffic).collectUsage(
      'my-org',
      'prod',
      { from: range.from, to: new Date('2026-11-05T00:00:00Z') },
    );
    expect(got.to).toBe('2026-11-04T23:59:00.000Z');
    expect(got.series.map(s => s.proxy)).toEqual(['a']);
    expect(got.series[0].days.some(d => d.partial)).toBe(false);
  });

  const many = (n: number): SimulatedTraffic => ({
    prod: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [`p${i}`, [day(3)]]),
    ),
  });

  const noTotal: SimulatedFaults = noTotalFault;

  it('never calls complete a read that reached the limit without a total to prove it', async () => {
    for (const n of [10, 25]) {
      const got = await read(noTotal, many(n), 10);
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(/reached the limit of 10/);
      expect(got.series).toHaveLength(n);
    }
    // Ten days are a limit reached too: nobody knows what `limit` counts.
    const days = { prod: { a: [1, 2, 3, 4, 5].map(n => day(n)) } };
    expect((await read(noTotal, days, 10)).complete).toBe(false);
    expect((await read(noTotal, days, 5)).complete).toBe(false);
    expect((await read({}, days, 11)).complete).toBe(true);
  });

  it('never calls complete a read with rows after a short page and no total', async () => {
    const got = await read({ rowCap: 5, ...noTotal }, many(8), 10);
    expect(got.complete).toBe(false);
    expect(got.because!.join(' ')).toMatch(/rows came after a short page/);
    expect(got.series).toHaveLength(8);
  });

  it('takes `(other)` for calls it cannot place, and `(not set)` for no proxy', async () => {
    const named = (name: string) =>
      read({}, { prod: { a: [day(3)], [name]: [day(3)] } });
    const other = await named('(other)');
    expect(other.complete).toBe(false);
    expect(other.series.map(s => s.proxy)).toEqual(['a']);
    const unset = await named('(not set)');
    expect(unset.complete).toBe(true);
    expect(unset.series.map(s => s.proxy)).toEqual(['a']);
  });

  it('says the add-on is off as something refused', async () => {
    await expect(read({ disabled: true })).rejects.toMatchObject(
      refused('refused'),
    );
  });

  // Any answer cut, reordered or partly empty: an error, "partial", or nothing missing.
  it('never gives fewer calls with `complete: true`, whatever is cut or moved', async () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const lost: unknown[] = [];
    let whole = 0;
    for (let round = 0; round < 600; round++) {
      const model: SimulatedTraffic = { prod: {} };
      for (let p = random(9); p >= 0; p--) {
        model.prod[`p${p}`] = Array.from({ length: 1 + random(4) }, (_, i) =>
          day(2 + i, 1 + random(9), 0),
        );
      }
      const pageSize = 2 + random(14);
      const kind = random(7);
      const at = random(5);
      const faults: SimulatedFaults = {
        ...[
          {},
          { rowCap: 1 + random(6) },
          { pointCap: pageSize },
          { pointCap: pageSize, offsetCountsDays: true },
          { rows: (rows: any[]) => [...rows].reverse() },
          {
            rows: (rows: any[]) => {
              rows[at % rows.length]?.metrics[random(2)].values.splice(0, 1);
              return rows;
            },
          },
          {
            rows: (rows: any[]) =>
              rows.map((r, i) =>
                i === at
                  ? {
                      ...r,
                      metrics: r.metrics.map((m: any) => ({
                        ...m,
                        values: [],
                      })),
                    }
                  : r,
              ),
          },
        ][kind],
      };
      // Half of the rounds have no total: the guards of the pages hold on their own.
      if (round % 2) faults.total = () => ({});
      try {
        const got = await read(faults, model, pageSize);
        if (!got.complete) continue;
        whole++;
        for (const [proxy, days] of Object.entries(model.prod)) {
          const truth = days.reduce((s, d) => s + d.requests, 0);
          const seen = got.series
            .find(s => s.proxy === proxy)
            ?.days.reduce((s, d) => s + d.requests, 0);
          if (!(seen !== undefined && seen >= truth)) {
            lost.push({ round, kind, pageSize, proxy, truth, seen });
          }
        }
      } catch (e) {
        if (!(e instanceof AnalyticsUnavailable)) throw e;
      }
    }
    expect(lost).toEqual([]);
    // The property is not held by answering "partial" to everything.
    expect(whole).toBeGreaterThan(100);
  });

  // The total of the environment, asked without a dimension, is the one check a silent cut cannot pass.
  describe('against the total of the environment', () => {
    it('settles a listing longer than a page when the total proves it', async () => {
      const got = await read({}, many(25), 10);
      expect(got.complete).toBe(true);
      expect(got.because).toBeUndefined();
      // Proved for the days that were over: today is not part of what is concluded.
      expect(got.to).toBe('2026-11-29T23:59:00.000Z');
      expect(got.series).toHaveLength(25);
    });

    it('catches rows cut in silence, and names the day', async () => {
      // The last rows go missing with nothing said, and nothing follows.
      const got = await read({
        rows: rows => rows.filter(r => r.name !== 'b'),
      });
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(
        /on 2026-11-05 the environment counts 7 calls and the proxies 0/,
      );
    });

    it('catches a cut inside the last row', async () => {
      const got = await read(
        { pointCap: 2 },
        { prod: { a: [day(3), day(4), day(5)] } },
      );
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(/2026-11-05/);
    });

    it('catches errors that do not add up', async () => {
      const got = await read(spoil(1, { value: '2' }));
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(/errors/);
    });

    it('counts the rows of no proxy in the sum', async () => {
      const got = await read(
        {},
        { prod: { a: [day(3)], '(not set)': [day(3)] } },
      );
      expect(got.complete).toBe(true);
    });

    it.each([
      ['no figure', { total: () => ({ environments: [{ name: 'prod' }] }) }],
      ['an empty answer', { total: () => ({}) }],
      [
        'a value that is no count',
        {
          total: () => ({
            environments: [
              {
                name: 'prod',
                metrics: [{ name: 'sum(message_count)', values: [''] }],
              },
            ],
          }),
        },
      ],
    ] as Array<[string, SimulatedFaults]>)(
      'is partial, with why, when the total is %s',
      async (_n, faults) => {
        const got = await read(faults);
        expect(got.complete).toBe(false);
        expect(got.because!.join(' ')).toMatch(
          /the total of the environment could not be read/,
        );
      },
    );

    it('asks the total before the rows, one request more per range', async () => {
      const asked: string[] = [];
      const source = createApigeeUsageSource({
        baseUrl: 'https://simulated.invalid',
        tokenProvider: async () => 'simulated',
        transport: async request => {
          asked.push(new URL(request.url).pathname.split('/stats/')[1]);
          return simulatedAnalyticsTransport(traffic)(request);
        },
      });
      await source.collectUsage('my-org', 'prod', range);
      expect(asked).toEqual(['', 'apiproxy', 'apiproxy']);
    });

    it('says that today was cut when the rows hold less of it than the total', async () => {
      const got = await read(
        { rows: rows => rows.filter(r => r.name !== 'b') },
        { prod: { a: [day(3)], b: [day(30, 4, 0)] } },
      );
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(/today/);
      // Calls that arrive between the total and the rows cut nothing.
      const grown = await read(spoil(0, { value: '9' }), {
        prod: { a: [day(30)] },
      });
      expect(grown.complete).toBe(true);
    });

    it.each([
      [
        'errors it reports itself',
        (b: any) => ({ ...b, metaData: { errors: ['partial'] } }),
        /reports errors/,
      ],
      [
        'no figure for a day the proxies have',
        (b: any) => {
          b.environments[0].metrics.forEach((m: any) => m.values.shift());
          return b;
        },
        /has no figure/,
      ],
    ])('proves nothing with %s', async (_n, total, why) => {
      const got = await read({ total });
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(why);
    });
  });

  // Each reason says what to look at.
  it.each([
    [
      'a row named (other)',
      {},
      { prod: { a: [day(3)], '(other)': [day(3)] } },
      /a row is named \(other\)/,
    ],
  ] as Array<[string, SimulatedFaults, SimulatedTraffic, RegExp]>)(
    'says why a read is partial: %s',
    async (_n, faults, model, why) => {
      const got = await read(faults, model);
      expect(got.complete).toBe(false);
      expect(got.because!.join(' ')).toMatch(why);
    },
  );

  it('is partial when one slice of the range holds no row, and names it', async () => {
    const got = await createSimulatedUsageSource({
      prod: { a: [day(3)] },
    }).collectUsage('my-org', 'prod', {
      from: new Date('2026-07-01T00:00:00Z'),
      to: NOW,
    });
    expect(got.complete).toBe(false);
    expect(got.because!.join(' ')).toMatch(
      /no row from 2026-07-01 to 2026-09-30/,
    );
  });

  it.each([
    [
      'a value without a time',
      {
        rows: (rows: any[]) => {
          rows[0].metrics[0].values[0] = '3';
          return rows;
        },
      },
      /a value has no time/,
    ],
    ['a value that is not a count', spoil(0, { value: 'x' }), /not a count/],
    [
      'a row that names no proxy',
      {
        rows: (rows: any[]) => {
          delete rows[0].name;
          delete rows[0].individualNames;
          return rows;
        },
      },
      /a row names no proxy/,
    ],
  ] as Array<[string, SimulatedFaults, RegExp]>)(
    'refuses %s and says so',
    async (_n, faults, why) => {
      await expect(read(faults)).rejects.toThrow(why);
    },
  );

  it('says that a listing did not end', async () => {
    let n = 0;
    const got = await read(
      {
        total: () => ({}),
        rows: () => [
          {
            name: `p${n++}`,
            metrics: ['sum(message_count)', 'sum(is_error)'].map(name => ({
              name,
              values: [
                { timestamp: Date.parse('2026-11-03T00:00:00Z'), value: '1' },
              ],
            })),
          },
        ],
      },
      traffic,
    );
    expect(got.because!.join(' ')).toMatch(/did not end after 20 pages/);
  });

  it('stops when told to, between two requests', async () => {
    const stop = new AbortController();
    let sent = 0;
    const source = createSimulatedUsageSource(
      many(25),
      {
        rows: rows => {
          sent++;
          stop.abort(new Error('stopped'));
          return rows;
        },
      },
      { pageSize: 10 },
    );
    await expect(
      source.collectUsage('my-org', 'prod', {
        ...range,
        signal: stop.signal,
      }),
    ).rejects.toThrow('stopped');
    expect(sent).toBe(1);
  });

  it('keeps a server error for a failed run, not an environment without Analytics', async () => {
    const source = createApigeeUsageSource({
      baseUrl: 'https://simulated.invalid',
      tokenProvider: async () => 'simulated',
      backoffBaseMs: 1,
      backoffMaxMs: 2,
      transport: async () => ({ status: 503, body: '{}' }),
    });
    await expect(
      source.collectUsage('my-org', 'prod', range),
    ).rejects.toMatchObject({ name: 'ApigeeRequestError', status: 503 });
  });

  it('keeps the calls of today of a listing it proves through yesterday', async () => {
    const model = many(25);
    model.prod.today = [day(30, 250, 0)];
    const got = await read({}, model, 10);
    expect(got.complete).toBe(true);
    expect(got.to).toBe('2026-11-29T23:59:00.000Z');
    expect(got.series.find(s => s.proxy === 'today')!.days).toEqual([
      { date: '2026-11-30', requests: 250, errors: 0, partial: true },
    ]);
  });

  it('counts a limit reached by the rows alone', async () => {
    const three = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`p${i}`, [day(3), day(4), day(5)]]),
    );
    const got = await read(noTotalFault, { prod: three }, 10);
    expect(got.because!.join(' ')).toMatch(/reached the limit of 10/);
  });
});
