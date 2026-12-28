/** The runs of a refresh (#30): one at a time, joined, not too often, the same answer on every instance. */
import { mockServices } from '@backstage/backend-test-utils';
import { prepareDatabase } from '../store/database';
import {
  describePostgres,
  postgres,
} from '../store/__testUtils__/testDatabase';
import { RefreshService, type Runner } from './service';

jest.setTimeout(60_000);

const START = Date.parse('2026-12-01T10:00:00Z');

describePostgres('the refresh runs on PostgreSQL 16', () => {
  const database = postgres();

  async function open() {
    const knex = await database();
    const logger = mockServices.logger.mock();
    await prepareDatabase({ getClient: async () => knex }, logger);
    let now = START;
    const instance = (runners: Record<string, Runner>) =>
      new RefreshService({
        knex,
        runners,
        minIntervalSeconds: 300,
        logger,
        now: () => new Date(now),
      });
    return {
      knex,
      instance,
      later: (seconds: number) => {
        now += seconds * 1000;
      },
    };
  }

  const runner = (
    where: Runner['where'],
    run: Runner['run'] = async () => ({}),
    limitMs = 10 * 60_000,
  ) => ({ where, limitMs, run: jest.fn(run) });
  const held = () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    let reading!: () => void;
    const started = new Promise<void>(resolve => {
      reading = resolve;
    });
    return {
      release,
      started,
      run: async () => {
        reading();
        await wait;
        return {};
      },
    };
  };
  const token = (id: string) => ({ id, expiresAt: new Date(START + 600_000) });
  const idOf = (answer: any) => answer.runId as string;

  it('runs what was asked for once, and says how it ended', async () => {
    const t = await open();
    const spaces = runner('local');
    const service = t.instance({ spaces });
    await service.tick();
    const answer = await service.request('spaces');
    expect(answer).toMatchObject({ kind: 'accepted', coalesced: false });
    expect(await service.get(idOf(answer))).toMatchObject({ state: 'queued' });
    await service.tick();
    await service.tick();
    expect(spaces.run).toHaveBeenCalledTimes(1);
    expect(await service.get(idOf(answer))).toMatchObject({
      state: 'succeeded',
      scope: 'spaces',
    });
  });

  it('joins a second request to the run that waits, and refuses one too soon after it', async () => {
    const t = await open();
    const spaces = runner('local');
    const service = t.instance({ spaces });
    const first = await service.request('spaces');
    const second = await service.request('spaces');
    expect(second).toEqual({
      kind: 'accepted',
      runId: idOf(first),
      coalesced: true,
    });
    await service.tick();
    expect(spaces.run).toHaveBeenCalledTimes(1);
    t.later(100);
    expect(await service.request('spaces')).toEqual({
      kind: 'too-soon',
      retryAfterSeconds: 200,
    });
    t.later(200);
    expect(await service.request('spaces')).toMatchObject({
      coalesced: false,
    });
  });

  it('asks for one more reading, after the interval, for who comes while it reads', async () => {
    const t = await open();
    const first = held();
    const spaces = runner('local', first.run);
    const service = t.instance({ spaces });
    const one = await service.request('spaces');
    const working = service.tick();
    await first.started;
    const during = [];
    for (let i = 0; i < 40; i++) during.push(await service.request('spaces'));
    expect(during[0]).toMatchObject({ coalesced: false });
    expect(idOf(during[0])).not.toBe(idOf(one));
    expect(new Set(during.map(idOf)).size).toBe(1);
    first.release();
    await working;
    await service.tick();
    // Not before the interval.
    t.later(299);
    await service.tick();
    expect(spaces.run).toHaveBeenCalledTimes(1);
    expect(await service.get(idOf(during[0]))).toMatchObject({
      state: 'queued',
    });
    expect(await service.request('spaces')).toMatchObject({
      runId: idOf(during[0]),
      coalesced: true,
    });
    t.later(1);
    await service.tick();
    await service.tick();
    expect(spaces.run).toHaveBeenCalledTimes(2);
    expect(await service.get(idOf(during[0]))).toMatchObject({
      state: 'succeeded',
    });
  });

  it('says what a waiting run waits for', async () => {
    const t = await open();
    const long = held();
    const service = t.instance({ spaces: runner('local', long.run) });
    const one = await service.request('spaces');
    expect(await service.get(idOf(one))).not.toHaveProperty('startsAt');
    const working = service.tick();
    await long.started;
    const next = await service.request('spaces');
    expect(await service.get(idOf(next))).toMatchObject({
      state: 'queued',
      afterCurrent: true,
    });
    long.release();
    await working;
    const waiting = await service.get(idOf(next));
    expect(waiting).toMatchObject({
      startsAt: new Date(START + 300_000).toISOString(),
    });
    expect(waiting!.afterCurrent).toBeUndefined();
    t.later(300);
    expect((await service.get(idOf(next)))!.startsAt).toBeUndefined();
  });

  it('decides one request at a time', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => service.request('spaces')),
    );
    expect(new Set(answers.map(idOf)).size).toBe(1);
    expect(await t.knex('apigee_refresh_runs')).toHaveLength(1);
  });

  it('serves a token once per scope, and says the same run again', async () => {
    const t = await open();
    const service = t.instance({
      spaces: runner('local'),
      'desired-state': runner('local'),
    });
    const first = await service.request('spaces', token('a'));
    const other = await service.request('desired-state', token('a'));
    expect(other).toMatchObject({ kind: 'accepted', coalesced: false });
    await service.tick();
    t.later(500);
    expect(await service.request('spaces', token('a'))).toEqual({
      kind: 'accepted',
      runId: idOf(first),
      coalesced: true,
    });
    expect(await t.knex('apigee_refresh_runs')).toHaveLength(2);
  });

  it('keeps a token for later when it came too soon, and forgets the expired ones', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    await service.request('spaces', token('a'));
    await service.tick();
    expect(await service.request('spaces', token('b'))).toMatchObject({
      kind: 'too-soon',
    });
    t.later(300);
    expect(await service.request('spaces', token('b'))).toMatchObject({
      kind: 'accepted',
      coalesced: false,
    });
    t.later(400);
    await service.request('spaces', token('c'));
    expect(await t.knex('apigee_refresh_tokens').pluck('id')).toEqual(['c']);
  });

  it('counts the interval from the last run that ended', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    await service.request('spaces');
    await service.tick();
    t.later(1000);
    await service.request('spaces');
    await service.tick();
    t.later(100);
    expect(await service.request('spaces')).toEqual({
      kind: 'too-soon',
      retryAfterSeconds: 200,
    });
  });

  it('does not keep the old runs', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    const old = await service.request('spaces');
    await service.tick();
    t.later(8 * 24 * 3600);
    await service.request('spaces');
    expect(await service.get(idOf(old))).toBeUndefined();
  });

  it('does not have a scope wait for another', async () => {
    const t = await open();
    const long = held();
    const inventory = runner('shared', long.run);
    const spaces = runner('local');
    const service = t.instance({ inventory, spaces });
    await service.request('inventory');
    const working = service.tick('inventory');
    await long.started;
    const asked = await service.request('spaces');
    await service.tick('spaces');
    expect(await service.get(idOf(asked))).toMatchObject({
      state: 'succeeded',
    });
    long.release();
    await working;
  });

  it('runs a shared scope once when two instances reach for it', async () => {
    const t = await open();
    const long = held();
    const one = runner('shared', long.run);
    const two = runner('shared', long.run);
    const first = t.instance({ inventory: one });
    const second = t.instance({ inventory: two });
    await first.request('inventory');
    const working = Promise.all([first.tick(), second.tick()]);
    await long.started;
    long.release();
    await working;
    expect(one.run.mock.calls.length + two.run.mock.calls.length).toBe(1);
  });

  it('says why a run failed, and leaves a shared one waiting while another reads', async () => {
    const t = await open();
    let busy = true;
    const inventory = runner('shared', async () =>
      busy ? 'busy' : { errorClass: 'ApigeeRequestError' },
    );
    const spaces = runner('local', async () => {
      throw new TypeError('secret detail');
    });
    const service = t.instance({ inventory, spaces });
    const a = await service.request('inventory');
    const b = await service.request('spaces');
    await service.tick();
    expect(await service.get(idOf(a))).toMatchObject({ state: 'queued' });
    expect(await service.get(idOf(b))).toMatchObject({
      state: 'failed',
      errorClass: 'TypeError',
    });
    busy = false;
    await service.tick();
    expect(await service.get(idOf(a))).toMatchObject({
      state: 'failed',
      errorClass: 'ApigeeRequestError',
    });
  });

  it('has every instance read its own copy, and one read what is shared', async () => {
    const t = await open();
    const one = { spaces: runner('local'), inventory: runner('shared') };
    const two = { spaces: runner('local'), inventory: runner('shared') };
    const first = t.instance(one);
    const second = t.instance(two);
    await first.tick();
    await second.tick();
    await first.request('spaces');
    await first.request('inventory');
    await first.tick();
    await second.tick();
    await second.tick();
    expect(one.spaces.run).toHaveBeenCalledTimes(1);
    expect(two.spaces.run).toHaveBeenCalledTimes(1);
    expect(
      one.inventory.run.mock.calls.length + two.inventory.run.mock.calls.length,
    ).toBe(1);
  });

  it('does not read again what was over before the instance started', async () => {
    const t = await open();
    const before = t.instance({ spaces: runner('local') });
    await before.request('spaces');
    await before.tick();
    t.later(1);
    const spaces = runner('local');
    await t.instance({ spaces }).tick();
    expect(spaces.run).not.toHaveBeenCalled();
  });

  it('does not start the next one while another instance still reads', async () => {
    const t = await open();
    const long = held();
    const first = t.instance({ inventory: runner('shared') });
    await first.request('inventory');
    await first.tick();
    t.later(1000);
    await first.request('inventory');
    const reading = t.instance({ inventory: runner('shared', long.run) });
    const working = reading.tick();
    await long.started;
    const next = await first.request('inventory');
    const other = runner('shared');
    await t.instance({ inventory: other }).tick();
    expect(other.run).not.toHaveBeenCalled();
    expect(await first.get(idOf(next))).toMatchObject({ state: 'queued' });
    long.release();
    await working;
  });

  it('gives up a run after the time its scope is given, for good', async () => {
    const t = await open();
    const long = held();
    const slow = runner('shared', long.run, 60 * 60_000);
    const service = t.instance({ inventory: slow });
    const asked = await service.request('inventory');
    const working = service.tick();
    await long.started;
    const other = t.instance({
      inventory: runner('shared', long.run, 60 * 60_000),
    });
    t.later(59 * 60);
    await other.tick();
    expect(await service.get(idOf(asked))).toMatchObject({ state: 'running' });
    t.later(3 * 60);
    await other.tick();
    expect(await service.get(idOf(asked))).toMatchObject({
      state: 'failed',
      errorClass: 'abandoned',
    });
    long.release();
    await working;
    expect(await service.get(idOf(asked))).toMatchObject({ state: 'failed' });
  });
});
