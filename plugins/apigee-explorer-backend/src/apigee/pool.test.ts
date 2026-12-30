import { Pool } from './pool';

/** Tasks that stay open until released; notes how many are open at once. */
function tracker() {
  let open = 0;
  let peak = 0;
  const releases: Array<() => void> = [];
  const task = (value: number) => async () => {
    open++;
    peak = Math.max(peak, open);
    await new Promise<void>(resolve => releases.push(resolve));
    open--;
    return value;
  };
  return { task, peak: () => peak, releases };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

describe('Pool', () => {
  it('settles every queued task when the first one fails, however many are queued (no stack overflow)', async () => {
    const pool = new Pool(1);
    const results = await Promise.allSettled([
      pool.run(async () => {
        throw new Error('first failure');
      }),
      ...Array.from({ length: 20_000 }, () => pool.run(async () => 1)),
    ]);
    expect(results).toHaveLength(20_001);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    expect(
      results.every(
        r => (r as PromiseRejectedResult).reason.message === 'first failure',
      ),
    ).toBe(true);
  });

  it('runs at most `limit` tasks at once and all of them in the end', async () => {
    const t = tracker();
    const pool = new Pool(3);
    const results = Promise.all(
      [1, 2, 3, 4, 5, 6, 7].map(n => pool.run(t.task(n))),
    );
    for (let i = 0; i < 20; i++) {
      await settle();
      t.releases.splice(0).forEach(release => release());
    }
    await expect(results).resolves.toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(t.peak()).toBe(3);
  });

  it('starts tasks in the order they were submitted', async () => {
    const started: number[] = [];
    const pool = new Pool(1);
    await Promise.all(
      [1, 2, 3, 4].map(n =>
        pool.run(async () => {
          started.push(n);
        }),
      ),
    );
    expect(started).toEqual([1, 2, 3, 4]);
  });

  it('takes the next task by its place, without moving the whole queue', async () => {
    // `shift` moves every entry left: slow on a long queue (#193).
    const shift = jest.spyOn(Array.prototype, 'shift');
    const pool = new Pool(1);
    const all = Promise.all([1, 2, 3, 4].map(n => pool.run(async () => n)));
    await expect(all).resolves.toEqual([1, 2, 3, 4]);
    const moved = shift.mock.calls.length;
    shift.mockRestore();
    expect(moved).toBe(0);
  });

  it('runs what is submitted after the queue was emptied', async () => {
    const pool = new Pool(2);
    const batch = (from: number) =>
      Promise.all([0, 1, 2, 3, 4].map(n => pool.run(async () => from + n)));
    await expect(batch(0)).resolves.toEqual([0, 1, 2, 3, 4]);
    await expect(batch(10)).resolves.toEqual([10, 11, 12, 13, 14]);
  });

  it('after a task fails, starts no waiting task and rejects them with the same error', async () => {
    const pool = new Pool(1);
    const started: string[] = [];
    const boom = new Error('boom');
    const outcomes = await Promise.allSettled([
      pool.run(async () => {
        started.push('a');
        throw boom;
      }),
      pool.run(async () => {
        started.push('b');
      }),
      pool.run(async () => {
        started.push('c');
      }),
    ]);
    expect(started).toEqual(['a']);
    expect(outcomes.map(o => o.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(outcomes.map(o => (o as PromiseRejectedResult).reason)).toEqual([
      boom,
      boom,
      boom,
    ]);
    // and a task submitted later is refused too
    await expect(pool.run(async () => 1)).rejects.toBe(boom);
  });

  it.each([0, -1, 1.5, NaN])('rejects the concurrency %p', limit => {
    expect(() => new Pool(limit)).toThrow(/concurrency/);
  });
});
