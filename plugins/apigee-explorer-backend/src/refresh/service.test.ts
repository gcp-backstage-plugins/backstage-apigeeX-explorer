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
  ) => ({ where, run: jest.fn(run) });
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

  it('reads once more for who joined while it was reading', async () => {
    const t = await open();
    let joined: unknown;
    const on: { service?: RefreshService } = {};
    const spaces = runner('local', async () => {
      joined ??= await on.service!.request('spaces');
      return {};
    });
    const service = t.instance({ spaces });
    on.service = service;
    const first = await service.request('spaces');
    await service.tick();
    expect(joined).toMatchObject({ runId: idOf(first), coalesced: true });
    expect(spaces.run).toHaveBeenCalledTimes(2);
    expect(await service.get(idOf(first))).toMatchObject({
      state: 'succeeded',
    });
  });

  it('accepts a token once, and keeps it for later when it came too soon', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    await service.request('spaces', token('a'));
    expect(await service.request('spaces', token('a'))).toEqual({
      kind: 'replayed',
    });
    await service.tick();
    expect(await service.request('spaces', token('b'))).toMatchObject({
      kind: 'too-soon',
    });
    t.later(300);
    expect(await service.request('spaces', token('b'))).toMatchObject({
      kind: 'accepted',
    });
    expect(await t.knex('apigee_refresh_tokens').select('id')).toHaveLength(2);
    t.later(400);
    await service.request('spaces', token('c'));
    // Expired ones are not kept.
    expect(await t.knex('apigee_refresh_tokens').pluck('id')).toEqual(['c']);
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

  it('reads its own copy when another instance claims the run first', async () => {
    const t = await open();
    const spaces = runner('local');
    const service = t.instance({ spaces });
    await service.tick();
    await service.request('spaces');
    const [row] = await t.knex('apigee_refresh_runs');
    // The other instance claims between the look and the claim of this one.
    await t.knex('apigee_refresh_runs').update({ state: 'running' });
    await (service as any).execute(row.id, spaces);
    expect(spaces.run).toHaveBeenCalledTimes(1);
  });

  it('does not read again what was over before the instance started', async () => {
    const t = await open();
    const before = t.instance({ spaces: runner('local') });
    await before.request('spaces');
    await before.tick();
    const spaces = runner('local');
    await t.instance({ spaces }).tick();
    expect(spaces.run).not.toHaveBeenCalled();
  });

  it('gives up a run whose instance stopped', async () => {
    const t = await open();
    const service = t.instance({ spaces: runner('local') });
    const answer = await service.request('spaces');
    await t
      .knex('apigee_refresh_runs')
      .update({ state: 'running', started_at: new Date(START) });
    t.later(31 * 60);
    await service.tick();
    expect(await service.get(idOf(answer))).toMatchObject({
      state: 'failed',
      errorClass: 'abandoned',
    });
  });
});
