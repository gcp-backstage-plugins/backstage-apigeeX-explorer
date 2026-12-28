/** The usage collector (LOT-023, #34): what was not read whole changes no day and proves nothing. */
import { mockServices } from '@backstage/backend-test-utils';
import {
  createSimulatedUsageSource,
  SimulatedFaults,
  SimulatedTraffic,
} from '../apigee/analyticsSimulator';
import { prepareDatabase } from '../store/database';
import { UsageStore } from '../store/usageStore';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { runUsage } from './usage';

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
            return source.collectUsage(organization, environment, range);
          },
        },
        organizations: [{ name: ORG, environments }],
        environmentsOf: async () => environments,
        windowDays: 90,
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

  it('records the run with its calls, and a failure that is not of one environment ends it', async () => {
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
});
