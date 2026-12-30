/** The `stats` client (LOT-021, #32): what was not read, or read in part, never comes out as no traffic. */
import { createApigeeUsageSource } from './analytics';
import { ApigeeRequestError } from './errors';
import {
  dataset,
  fixtureTransport,
  json,
  readFixture,
  STUB_BASE_URL,
  TOKEN,
} from './testSupport';

const NOW = new Date(dataset.now);
const day = (back: number) => new Date(NOW.getTime() - back * 86_400_000);
const series = JSON.parse(readFixture('expected/usage-series.json')).series;

function source(options: Parameters<typeof fixtureTransport>[0] = {}) {
  const stub = fixtureTransport(options);
  return {
    stub,
    api: createApigeeUsageSource({
      baseUrl: STUB_BASE_URL,
      transport: stub.transport,
      tokenProvider: async () => TOKEN,
      backoffBaseMs: 1,
      backoffMaxMs: 2,
    }),
  };
}
const queries = (stub: ReturnType<typeof fixtureTransport>) =>
  stub.requests.map(r => Object.fromEntries(new URL(r.url).searchParams));

const bucket = (date: string, value: string) => ({
  timestamp: Date.parse(`${date}T00:00:00Z`),
  value,
});
const proxy = (name: string, values: unknown[]) => ({
  name,
  individualNames: [name],
  metrics: ['sum(message_count)', 'sum(is_error)'].map(metric => ({
    name: metric,
    values,
  })),
});
const range = { from: day(29), to: NOW };

describe('the Apigee usage source', () => {
  it('reads the daily calls and errors of every proxy of an environment', async () => {
    const { api, stub } = source();
    const read = await api.collectUsage('my-org', 'env-prod', {
      from: day(91),
      to: NOW,
    });
    expect(read.complete).toBe(true);
    // The day of the read is not over: the recorded series do not say it.
    const figures = read.series.map(s => ({
      ...s,
      days: s.days.map(({ partial: _partial, ...d }) => d),
    }));
    expect(figures).toEqual(
      expect.arrayContaining(
        series.filter((s: any) => s.environment === 'env-prod'),
      ),
    );
    expect(read.series).toHaveLength(
      series.filter((s: any) => s.environment === 'env-prod').length,
    );
    expect(queries(stub)[1]).toEqual({
      select: 'sum(message_count),sum(is_error)',
      timeUnit: 'day',
      timeRange: '08/31/2026 00:00~11/30/2026 12:00',
      sortby: 'sum(message_count)',
      limit: '1000',
      offset: '0',
    });
    expect(stub.requests[1].method).toBe('GET');
    expect(new URL(stub.requests[1].url).pathname).toBe(
      '/v1/organizations/my-org/environments/env-prod/stats/apiproxy',
    );
    expect(stub.unknown).toEqual([]);
  });

  const oneRow = (date: string) => [proxy(`p${date}`, [bucket(date, '1.0')])];

  it('splits a longer range into requests of 92 days at most', async () => {
    const { api, stub } = source({
      respond: request => {
        const url = new URL(request.url);
        const [start] = url.searchParams.get('timeRange')!.split(' ');
        const [month, date, year] = start.split('/');
        // The total of the environment: the one call of the one proxy.
        if (url.pathname.endsWith('/stats/')) {
          const [total] = oneRow(`${year}-${month}-${date}`);
          return json(200, {
            environments: [{ name: 'env-prod', metrics: total.metrics }],
          });
        }
        return json(200, {
          environments: [
            {
              name: 'env-prod',
              dimensions:
                url.searchParams.get('offset') === '0'
                  ? oneRow(`${year}-${month}-${date}`)
                  : [],
            },
          ],
        });
      },
    });
    const read = await api.collectUsage('my-org', 'env-prod', {
      from: day(199),
      to: NOW,
    });
    expect(read.complete).toBe(true);
    expect(queries(stub).map(q => q.timeRange)).toEqual([
      // Two pages, then the total over the days that were over.
      '05/15/2026 00:00~08/14/2026 23:59',
      '05/15/2026 00:00~08/14/2026 23:59',
      '05/15/2026 00:00~08/14/2026 23:59',
      '08/15/2026 00:00~11/14/2026 23:59',
      '08/15/2026 00:00~11/14/2026 23:59',
      '08/15/2026 00:00~11/14/2026 23:59',
      '11/15/2026 00:00~11/30/2026 12:00',
      '11/15/2026 00:00~11/30/2026 12:00',
      '11/15/2026 00:00~11/30/2026 12:00',
    ]);
  });

  it('asks once more from the rows it received, and calls rows there partial', async () => {
    let at = 0;
    const pages = [
      [proxy('a', [bucket('2026-11-29', '1.0')])],
      [proxy('b', [bucket('2026-11-28', '2.0')])],
    ];
    const { api, stub } = source({
      respond: request =>
        json(
          200,
          new URL(request.url).pathname.endsWith('/stats/')
            ? {}
            : {
                environments: [
                  { name: 'env-prod', dimensions: pages[at++] ?? [] },
                ],
              },
        ),
    });
    const read = await api.collectUsage('my-org', 'env-prod', range);
    expect(read.series.map(s => s.proxy)).toEqual(['a', 'b']);
    expect(
      queries(stub)
        .filter(q => q.offset !== undefined)
        .map(q => q.offset),
    ).toEqual(['0', '1', '2']);
    expect(read.complete).toBe(false);
  });

  it('says partial when the listing does not end', async () => {
    const { api, stub } = source({
      respond: request =>
        json(200, {
          environments: [
            {
              name: 'env-prod',
              dimensions: [
                proxy(`p${new URL(request.url).searchParams.get('offset')}`, [
                  bucket('2026-11-29', '1.0'),
                ]),
              ],
            },
          ],
        }),
    });
    const read = await api.collectUsage('my-org', 'env-prod', range);
    expect(read.complete).toBe(false);
    expect(stub.requests.length).toBeLessThanOrEqual(21);
  });

  it.each([
    [
      'values without a time',
      {
        environments: [{ name: 'env-prod', dimensions: [proxy('a', ['12'])] }],
      },
    ],
    [
      'a value that is no count',
      {
        environments: [
          {
            name: 'env-prod',
            dimensions: [proxy('a', [bucket('2026-11-29', 'n/a')])],
          },
        ],
      },
    ],
    [
      'no metric it knows',
      {
        environments: [
          {
            name: 'env-prod',
            dimensions: [
              { name: 'a', metrics: [{ name: 'calls', values: [] }] },
            ],
          },
        ],
      },
    ],
    [
      'a dimension without a name',
      { environments: [{ name: 'env-prod', dimensions: [{ metrics: [] }] }] },
    ],
    [
      'another environment than asked',
      {
        environments: [
          {
            name: 'env-test',
            dimensions: [proxy('a', [bucket('2026-11-29', '1.0')])],
          },
        ],
      },
    ],
    [
      'errors reported beside the data',
      { environments: [], metaData: { errors: ['partial result'] } },
    ],
  ])(
    'refuses an answer with %s rather than read no traffic',
    async (_n, body) => {
      const { api } = source({ respond: () => json(200, body) });
      await expect(
        api.collectUsage('my-org', 'env-prod', range),
      ).rejects.toMatchObject({ name: 'AnalyticsUnavailable' });
    },
  );

  it.each([
    [403, 'refused'],
    [400, 'unavailable'],
    [404, 'unavailable'],
  ])('says Analytics is not to be had on HTTP %i', async (status, reason) => {
    const { api } = source({
      respond: () => json(status, { error: { status: 'X' } }),
    });
    await expect(
      api.collectUsage('my-org', 'env-prod', range),
    ).rejects.toMatchObject({ name: 'AnalyticsUnavailable', reason });
  });

  it('gives up on a quota that stays exhausted, with a typed error', async () => {
    const { api, stub } = source({
      respond: () => json(429, { error: { status: 'RESOURCE_EXHAUSTED' } }),
    });
    await expect(
      api.collectUsage('my-org', 'env-prod', range),
    ).rejects.toBeInstanceOf(ApigeeRequestError);
    expect(stub.requests).toHaveLength(3);
  });

  it('spends no more requests a minute than configured', async () => {
    const waits: number[] = [];
    let now = 0;
    const stub = fixtureTransport({
      respond: () => json(403, { error: { status: 'PERMISSION_DENIED' } }),
    });
    const api = createApigeeUsageSource({
      baseUrl: STUB_BASE_URL,
      transport: stub.transport,
      tokenProvider: async () => TOKEN,
      analyticsPerMinute: 2,
      clock: {
        now: () => now,
        sleep: async ms => {
          waits.push(ms);
          now += ms;
        },
      },
    });
    for (let i = 0; i < 3; i++) {
      await expect(
        api.collectUsage('my-org', 'env-prod', range),
      ).rejects.toMatchObject({ reason: 'refused' });
    }
    expect(waits.length).toBeGreaterThan(0);
  });
});
