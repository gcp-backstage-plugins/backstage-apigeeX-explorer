/** The usage collector (LOT-023, #34): what was not read whole changes no day and proves nothing. */
import { mockServices } from '@backstage/backend-test-utils';
import {
  createSimulatedUsageSource,
  SimulatedFaults,
  SimulatedTraffic,
} from '../apigee/analyticsSimulator';
import { ApigeeRequestError } from '../apigee';
import { prepareDatabase } from '../store/database';
import { coveredFrom, UsageStore } from '../store/usageStore';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { SnapshotStore } from '../store/snapshotStore';
import { runUsage, scheduleUsage } from './usage';

jest.setTimeout(60_000);

const ORG = 'my-org';
const NOW = new Date('2026-11-30T12:00:00.000Z');
const DAY = 86_400_000;
const date = (back: number) =>
  new Date(NOW.getTime() - back * DAY).toISOString().slice(0, 10);
/** Calls every day of the last `days`, today included. */
const daily = (days: number, requests = 5) =>
  Array.from({ length: days }, (_, i) => ({
    date: date(i),
    requests,
    errors: 1,
  }));

describePostgres('the usage collector on PostgreSQL 16', () => {
  const database = postgres();

  async function open() {
    const knex = await database();
    const logger = mockServices.logger.mock();
    await prepareDatabase({ getClient: async () => knex }, logger);
    const store = new UsageStore(knex);
    const read: string[] = [];
    let now = NOW;
    const run = (
      traffic: SimulatedTraffic,
      faults: SimulatedFaults = {},
      environments = ['prod'],
      pageSize?: number,
      /** Environments whose read fails with a server error. */
      broken: string[] = [],
      /** The proxies of the inventory. */
      proxies: string[] = ['a', 'b', 'old', 'p', 'today', 'kept', 'gone'],
    ) => {
      const source = createSimulatedUsageSource(traffic, faults, { pageSize });
      return runUsage({
        knex,
        store,
        source: {
          collectUsage: (organization, environment, range) => {
            read.push(
              `${environment} ${range.from.toISOString().slice(0, 10)}`,
            );
            if (broken.includes(environment)) {
              return Promise.reject(new ApigeeRequestError('stats', 3, 503));
            }
            return source.collectUsage(organization, environment, range);
          },
        },
        organizations: [{ name: ORG, environments }],
        environmentsOf: async () => environments,
        windows: [7, 30, 90],
        proxiesOf: async () => proxies,
        everyMinutes: 360,
        logger,
        now: () => now,
      });
    };
    const state = async (environment = 'prod') =>
      (await store.runs(ORG)).find(r => r.environment === environment)!;
    const calls = async (proxy: string) =>
      Number(
        (
          await knex('apigee_usage_days')
            .where({ proxy })
            .sum({ n: 'requests' })
        )[0].n ?? 0,
      );
    return {
      knex,
      store,
      run,
      state,
      calls,
      read,
      later: (hours: number) => {
        now = new Date(now.getTime() + hours * 3_600_000);
      },
    };
  }

  it('reads the longest window first, then only the last days, never twice summed', async () => {
    const t = await open();
    const traffic = { prod: { a: daily(91) } };
    await t.run(traffic);
    expect(t.read).toEqual([`prod ${date(90)}`]);
    expect(await t.state()).toMatchObject({
      status: 'ok',
      coveredFrom: date(90),
      // Proved through yesterday.
      lastDay: date(1),
    });
    t.later(7);
    await t.run(traffic);
    expect(t.read[1]).toBe(`prod ${date(2)}`);
    expect(await t.calls('a')).toBe(455);
  });

  it('covers only from the first day the environment shows a call', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(20) } });
    expect((await t.state()).coveredFrom).toBe(date(19));
  });

  it('starts again after more than seven days without a single call', async () => {
    const t = await open();
    await t.run({
      prod: { a: [...daily(10), { date: date(30), requests: 1, errors: 0 }] },
    });
    expect((await t.state()).coveredFrom).toBe(date(9));
  });

  it('covers nothing when the last week shows nothing', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(91).slice(9) } });
    expect((await t.state()).coveredFrom).toBeUndefined();
  });

  it.each([
    ['refused', { disabled: true }, 'failed'],
    ['partial', { total: () => ({}) }, 'partial'],
  ] as Array<[string, SimulatedFaults, string]>)(
    'keeps the days of the last good read when the next one is %s',
    async (_n, faults, status) => {
      const t = await open();
      await t.run({ prod: { a: daily(91) } });
      t.later(7);
      await t.run({ prod: { a: daily(91, 1), b: daily(3) } }, faults);
      expect(await t.state()).toMatchObject({
        status,
        coveredFrom: date(90),
        lastDay: date(1),
      });
      expect(await t.calls('a')).toBe(455);
    },
  );

  it('remembers who was seen calling even in a read in part', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(91) } });
    t.later(7);
    await t.run({ prod: { b: daily(1) } }, { total: () => ({}) });
    expect((await t.store.lastSeen(ORG)).map(s => [s.proxy, s.date])).toEqual(
      expect.arrayContaining([['b', date(0)]]),
    );
    expect((await t.state()).because!.join(' ')).toMatch(/total/);
  });

  it('does not count days it never read as covered', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(91) } });
    t.later(24 * 100);
    const later = Array.from({ length: 90 }, (_, i) => ({
      date: new Date(NOW.getTime() + (100 - i) * DAY)
        .toISOString()
        .slice(0, 10),
      requests: 1,
      errors: 0,
    }));
    await t.run({ prod: { a: later } });
    expect((await t.state()).coveredFrom).toBe(later[89].date);
  });

  it('keeps the last call once the days are gone', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(3), old: [daily(80)[79]] } });
    t.later(24 * 120);
    await t.run({ prod: {} });
    expect(await t.calls('old')).toBe(0);
    expect(
      (await t.store.lastSeen(ORG)).find(s => s.proxy === 'old')!.date,
    ).toBe(date(79));
  });

  it('resumes: an environment read a moment ago is not read again, the others are', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(3) } });
    await t.run({ prod: { a: daily(3) }, test: { a: daily(3) } }, {}, [
      'prod',
      'test',
    ]);
    expect(t.read.map(r => r.split(' ')[0])).toEqual(['prod', 'test']);
  });

  it('records the run with its calls', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(3) } });
    const [row] = await t
      .knex('apigee_collector_runs')
      .where({ collector: 'usage' });
    expect(row.status).toBe('succeeded');
  });

  it('gives the sums of each window back from the day the data ends at', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(91, 2) } });
    const sums = await t.store.windows(ORG, 'prod', date(0), [7, 30, 90]);
    expect(sums.get('a')).toEqual({
      '7': { requests: 14, errors: 7 },
      '30': { requests: 60, errors: 30 },
      '90': { requests: 180, errors: 90 },
    });
  });

  // A listing cut by the page is proved through yesterday: today's calls are still kept, and counted.
  it('keeps and counts today’s calls of a read proved through yesterday', async () => {
    const t = await open();
    const traffic = {
      prod: { a: daily(91), b: daily(91), today: daily(1, 250) },
    };
    const run = () => t.run(traffic, {}, ['prod'], 2);
    await run();
    expect(await t.state()).toMatchObject({ status: 'ok', lastDay: date(1) });
    expect(await t.calls('today')).toBe(250);
    const sums = await t.store.windows(ORG, 'prod', date(1), [7]);
    expect(sums.get('today')).toEqual({ '7': { requests: 250, errors: 1 } });
    // The next read replaces today's row, never adds to it.
    t.later(7);
    await run();
    expect(await t.calls('today')).toBe(250);
  });

  it('goes on after an environment that fails, and reads the longest waiting first', async () => {
    const t = await open();
    const traffic = { a: { p: daily(3) }, b: { p: daily(3) } };
    await t.run(traffic, {}, ['a', 'b'], undefined, ['a']);
    expect(t.read.map(r => r.split(' ')[0])).toEqual(['a', 'b']);
    expect(await t.state('a')).toMatchObject({
      status: 'failed',
      errorClass: 'ApigeeRequestError',
    });
    expect((await t.state('b')).status).toBe('ok');
    t.later(7);
    await t.run(traffic, {}, ['a', 'b']);
    // `b` was tried after `a`: the one tried longest ago goes first.
    expect(t.read.slice(2).map(r => r.split(' ')[0])).toEqual(['a', 'b']);
    t.later(7);
    await t.run(traffic, {}, ['b']);
    t.later(7);
    await t.run(traffic, {}, ['b', 'a']);
    expect(t.read.slice(5).map(r => r.split(' ')[0])).toEqual(['a', 'b']);
  });

  it('never moves a last call back', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(3) } });
    await t.store.notRead({
      organization: ORG,
      environment: 'prod',
      status: 'partial',
      series: [
        {
          environment: 'prod',
          proxy: 'a',
          days: [{ date: date(50), requests: 1, errors: 0 }],
        },
      ],
    });
    expect((await t.store.lastSeen(ORG))[0].date).toBe(date(0));
  });

  it('drops the last call of a proxy 180 days after it was deleted, and no other', async () => {
    const t = await open();
    await t.run({ prod: { kept: daily(1), gone: daily(1) } });
    t.later(24 * 179);
    await t.run({ prod: {} }, {}, ['prod'], undefined, [], ['kept']);
    expect((await t.store.lastSeen(ORG)).map(s => s.proxy).sort()).toEqual([
      'gone',
      'kept',
    ]);
    t.later(24 * 3);
    await t.run({ prod: {} }, {}, ['prod'], undefined, [], ['kept']);
    expect((await t.store.lastSeen(ORG)).map(s => s.proxy)).toEqual(['kept']);
  });

  it('does not take a day nobody read for a covered one', async () => {
    const t = await open();
    await t.run({ prod: { a: daily(91) } });
    await t.store.save({
      organization: ORG,
      environment: 'prod',
      series: [
        {
          environment: 'prod',
          proxy: 'a',
          days: [{ date: date(-6), requests: 1, errors: 0 }],
        },
      ],
      from: date(-4),
      to: date(-6),
      readAt: NOW,
    });
    expect((await t.state()).coveredFrom).toBe(date(-6));
  });

  it('keeps a day with errors only, and does not count it as covered', async () => {
    const t = await open();
    await t.run({
      prod: { a: [{ date: date(2), requests: 0, errors: 4 }] },
    });
    expect((await t.state()).coveredFrom).toBeUndefined();
    expect(
      (await t.store.windows(ORG, 'prod', date(1), [7])).get('a')!['7'].errors,
    ).toBe(4);
  });

  it('joins a read that starts the day after the last one, and no later', async () => {
    const t = await open();
    const read = (from: number, to: number) =>
      t.store.save({
        organization: ORG,
        environment: 'prod',
        series: [
          {
            environment: 'prod',
            proxy: 'a',
            days: daily(100).slice(to, from + 1),
          },
        ],
        from: date(from),
        to: date(to),
        readAt: NOW,
      });
    await read(20, 10);
    await read(9, 5);
    expect((await t.state()).coveredFrom).toBe(date(20));
    await read(3, 1);
    expect((await t.state()).coveredFrom).toBe(date(3));
  });

  it('reads again at once what was not read whole, and after half a period what was', async () => {
    const t = await open();
    const traffic = { prod: { a: daily(9) } };
    await t.run(traffic, { total: () => ({}) }, ['prod']);
    const before = t.read.length;
    await t.run(traffic);
    expect(t.read.length).toBe(before + 1);
    await t.run(traffic);
    expect(t.read.length).toBe(before + 1);
    t.later(4);
    await t.run(traffic);
    expect(t.read.length).toBe(before + 2);
  });

  it('closes the run a stopped instance left, and writes nothing once told to stop', async () => {
    const t = await open();
    const runs = new SnapshotStore(t.knex);
    const left = await runs.startRun('usage', ORG, NOW);
    // Seen long ago and no longer in the inventory: a run told to stop forgets nobody.
    await t.knex('apigee_usage_seen').insert({
      organization: ORG,
      environment: 'prod',
      proxy: 'long-gone',
      last_call: date(400),
    });
    const stop = new AbortController();
    const source = createSimulatedUsageSource({ prod: { a: daily(9) } });
    await runUsage({
      knex: t.knex,
      store: t.store,
      source: {
        collectUsage: async (organization, environment, range) => {
          const got = await source.collectUsage(
            organization,
            environment,
            range,
          );
          stop.abort();
          return got;
        },
      },
      organizations: [{ name: ORG, environments: ['prod'] }],
      environmentsOf: async () => ['prod'],
      windows: [7],
      proxiesOf: async () => ['a'],
      everyMinutes: 360,
      logger: mockServices.logger.mock(),
      signal: stop.signal,
      now: () => NOW,
    });
    expect(await t.store.runs(ORG)).toEqual([]);
    expect((await t.store.lastSeen(ORG)).map(x => x.proxy)).toEqual([
      'long-gone',
    ]);
    const rows = await t.knex('apigee_collector_runs').orderBy('id');
    expect(rows.map(r => [r.id === left, r.status, r.error_class])).toEqual([
      [true, 'failed', 'abandoned'],
      [false, 'failed', 'AbortError'],
    ]);
  });

  it('gives one environment its own time, and goes on', async () => {
    const t = await open();
    const source = createSimulatedUsageSource({ b: { p: daily(3) } });
    await runUsage({
      knex: t.knex,
      store: t.store,
      source: {
        collectUsage: (organization, environment, range) =>
          environment === 'a'
            ? new Promise((_, reject) => {
                range.signal!.addEventListener('abort', () =>
                  reject(range.signal!.reason),
                );
              })
            : source.collectUsage(organization, environment, range),
      },
      organizations: [{ name: ORG, environments: ['a', 'b'] }],
      environmentsOf: async () => ['a', 'b'],
      windows: [7],
      proxiesOf: async () => [],
      environmentTimeoutMs: 20,
      everyMinutes: 360,
      logger: mockServices.logger.mock(),
      now: () => NOW,
    });
    expect(await t.state('a')).toMatchObject({
      status: 'failed',
      errorClass: 'TimeoutError',
    });
    expect((await t.state('b')).status).toBe('ok');
    const [row] = await t.knex('apigee_collector_runs');
    expect([row.status, row.error_class]).toEqual(['failed', 'TimeoutError']);
  });

  it('reads again at once an environment read a moment ago and then not whole', async () => {
    const t = await open();
    const traffic = { prod: { a: daily(9) } };
    await t.run(traffic);
    t.later(7);
    await t.run(traffic, { total: () => ({}) });
    const before = t.read.length;
    await t.run(traffic);
    expect(t.read.length).toBe(before + 1);
  });

  it('forgets nobody without an inventory, nor in a run told to stop', async () => {
    const t = await open();
    await t.run({ prod: { gone: daily(1) } });
    t.later(24 * 400);
    await t.run({ prod: {} }, {}, ['prod'], undefined, [], []);
    expect(await t.store.lastSeen(ORG)).toHaveLength(1);
    const stop = new AbortController();
    stop.abort();
    await t.store.forget(ORG, NOW, []);
    expect(await t.store.lastSeen(ORG)).toHaveLength(1);
  });

  it('reads again once half a period has passed, to the minute', async () => {
    const t = await open();
    const traffic = { prod: { a: daily(9) } };
    await t.run(traffic);
    t.later(3 - 1 / 60);
    await t.run(traffic);
    expect(t.read).toHaveLength(1);
    t.later(1 / 60);
    await t.run(traffic);
    expect(t.read).toHaveLength(2);
  });

  it('forgets nobody and ends as failed when told to stop between two environments', async () => {
    const t = await open();
    const stop = new AbortController();
    const forget = jest.spyOn(t.store, 'forget');
    const save = t.store.save.bind(t.store);
    jest.spyOn(t.store, 'save').mockImplementation(async options => {
      await save(options);
      stop.abort();
    });
    await runUsage({
      knex: t.knex,
      store: t.store,
      source: createSimulatedUsageSource({ a: { p: daily(3) } }),
      organizations: [{ name: ORG, environments: ['a'] }],
      environmentsOf: async () => ['a'],
      windows: [7],
      proxiesOf: async () => ['p'],
      everyMinutes: 360,
      logger: mockServices.logger.mock(),
      signal: stop.signal,
      now: () => NOW,
    });
    expect(forget).not.toHaveBeenCalled();
    const [row] = await t.knex('apigee_collector_runs');
    expect(row.status).toBe('failed');
  });
});

it('is scheduled once for all the instances', async () => {
  const scheduleTask = jest.fn();
  await scheduleUsage(
    { scheduleTask } as any,
    { frequencyMinutes: 360, timeoutMinutes: 30 },
    { organizations: [{}, {}] } as any,
  );
  expect(scheduleTask.mock.calls[0][0]).toMatchObject({
    scope: 'global',
    timeout: { minutes: 61 },
  });
});

describe('coveredFrom', () => {
  it('goes on over seven silent days and starts again after eight', () => {
    expect(coveredFrom(date(30), date(1), [date(12), date(4)])).toBe(date(12));
    expect(coveredFrom(date(30), date(1), [date(13), date(4)])).toBe(date(4));
  });
});
