import { RateLimiter } from './rateLimiter';

const MINUTE = 60_000;

/** Largest number of starts in any closed window of one minute (the strictest reading of "per minute"). */
function maxInAnyMinute(times: number[]): number {
  return Math.max(
    ...times.map(t => times.filter(x => x >= t && x <= t + MINUTE).length),
  );
}

describe('RateLimiter', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('lets N acquisitions through at once and holds the next ones', async () => {
    const limiter = new RateLimiter(3);
    const done: number[] = [];
    for (let i = 0; i < 5; i++) {
      limiter.acquire().then(() => done.push(i));
    }
    await jest.advanceTimersByTimeAsync(0);
    expect(done).toEqual([0, 1, 2]);
  });

  it('never lets a window of one minute see more than N starts, with 3N queued (fake timers)', async () => {
    const limit = 5;
    const limiter = new RateLimiter(limit);
    const starts: number[] = [];
    const order: number[] = [];
    for (let i = 0; i < 3 * limit; i++) {
      limiter.acquire().then(() => {
        starts.push(Date.now());
        order.push(i);
      });
    }
    await jest.advanceTimersByTimeAsync(3 * MINUTE);

    expect(starts).toHaveLength(3 * limit);
    expect(maxInAnyMinute(starts)).toBeLessThanOrEqual(limit);
    // served in the order of the calls, and not slower than the limit requires
    expect(order).toEqual([...Array(3 * limit).keys()]);
    expect(starts[3 * limit - 1] - starts[0]).toBeLessThanOrEqual(
      2 * MINUTE + 2,
    );
  });

  it('counts every acquisition, so a retry spends quota like a first attempt', async () => {
    const limiter = new RateLimiter(2);
    const starts: number[] = [];
    for (let i = 0; i < 4; i++)
      limiter.acquire().then(() => starts.push(Date.now()));
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(starts).toHaveLength(4);
    expect(maxInAnyMinute(starts)).toBeLessThanOrEqual(2);
  });

  it.each([0, -1, 1.5, NaN, Infinity])('rejects the limit %p', limit => {
    expect(() => new RateLimiter(limit)).toThrow(/limit/);
  });

  it('an aborted wait rejects with the reason and does not block those behind it', async () => {
    const limiter = new RateLimiter(1);
    await limiter.acquire();
    const controller = new AbortController();
    const aborted = limiter.acquire(controller.signal);
    const behind = limiter.acquire();
    const outcome = aborted.catch((e): unknown => e);
    await jest.advanceTimersByTimeAsync(10);
    controller.abort(new Error('stop'));
    await expect(outcome).resolves.toEqual(new Error('stop'));
    await jest.advanceTimersByTimeAsync(MINUTE + 10);
    await expect(behind).resolves.toEqual(expect.any(Object));
  });

  it('a queued wait rejects as soon as its own signal aborts, while an earlier wait still sleeps', async () => {
    const limiter = new RateLimiter(1);
    await limiter.acquire();
    const head = limiter.acquire(); // sleeps about a minute
    const controller = new AbortController();
    const queued = limiter.acquire(controller.signal);
    const behind = limiter.acquire();
    const outcome = queued.catch((e): unknown => e);
    await jest.advanceTimersByTimeAsync(10);
    controller.abort(new Error('queued caller left'));
    await jest.advanceTimersByTimeAsync(10);
    // far less than the minute the head still has to wait
    await expect(outcome).resolves.toEqual(new Error('queued caller left'));
    await jest.advanceTimersByTimeAsync(2 * MINUTE + 10);
    await expect(head).resolves.toEqual(expect.any(Object));
    await expect(behind).resolves.toEqual(expect.any(Object));
  });

  it('an acquisition aborted before it starts rejects at once and takes no slot', async () => {
    const limiter = new RateLimiter(1);
    const controller = new AbortController();
    controller.abort(new Error('already'));
    await expect(limiter.acquire(controller.signal)).rejects.toThrow('already');
    await expect(limiter.acquire()).resolves.toEqual(expect.any(Object));
  });

  it('gives a slot back: the next acquisition does not wait for it (#106)', async () => {
    const limiter = new RateLimiter(1);
    const slot = await limiter.acquire();
    limiter.release(slot);
    // no timer to advance: the window holds no start any more
    await expect(limiter.acquire()).resolves.toEqual(expect.any(Object));
    // a slot given back twice, or one never taken, frees nothing else
    limiter.release(slot);
    limiter.release(slot);
    const blocked = limiter.acquire();
    let granted = false;
    void blocked.then(() => (granted = true));
    await jest.advanceTimersByTimeAsync(MINUTE / 2);
    expect(granted).toBe(false);
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(granted).toBe(true);
  });
});
