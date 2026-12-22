import { raceAbort } from './abort';

const WINDOW_MS = 60_000;

/** Time source of the limiter and of the backoff: replaceable, so that tests drive time. */
export interface Clock {
  now(): number;
  /** Resolves after `ms`; rejects with the signal's reason when it aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** The real clock. The timer is a plain `setTimeout`, so Jest fake timers drive it. */
export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      // The listener and the timer refer to each other: the timer is kept in an object so both can be `const`.
      const pending: { timer?: ReturnType<typeof setTimeout> } = {};
      const onAbort = () => {
        clearTimeout(pending.timer);
        reject(signal?.reason);
      };
      pending.timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

/** One start in the window: handed back to {@link RateLimiter.release} when the request was not sent after all. */
export interface LimiterSlot {
  readonly at: number;
}

/**
 * Sliding-window limiter: at most `limitPerMinute` acquisitions start in any window of one minute (ADR 0003
 * section 4; the client-side default of 600 stays well under the documented 6,000 per minute). Acquisitions are
 * served in the order of the calls. Every HTTP attempt acquires, so a retry spends quota like a first attempt.
 */
export class RateLimiter {
  private readonly starts: LimiterSlot[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly limitPerMinute: number,
    private readonly clock: Clock = systemClock,
  ) {
    if (!Number.isInteger(limitPerMinute) || limitPerMinute < 1) {
      throw new Error(
        `The rate limit must be an integer of at least 1 per minute, got ${limitPerMinute}`,
      );
    }
  }

  /** Resolves when the caller may send one request; rejects with the signal's reason if it aborts while waiting. */
  acquire(signal?: AbortSignal): Promise<LimiterSlot> {
    const taken = this.tail.then(() => this.take(signal));
    // The queue goes on whether this acquisition succeeded, was aborted or failed.
    this.tail = taken.catch(() => undefined);
    // A call still queued behind others leaves as soon as its own signal aborts; its turn then ends at the first
    // check of `take`, without taking a slot.
    return raceAbort(taken, signal);
  }

  /**
   * Gives a slot back when nothing was sent with it (the caller failed or left between the grant and the send), so
   * that a request that never started does not spend quota. A slot already given back, or already out of the window,
   * frees nothing else.
   */
  release(slot: LimiterSlot): void {
    const index = this.starts.indexOf(slot);
    if (index >= 0) this.starts.splice(index, 1);
  }

  private async take(signal?: AbortSignal): Promise<LimiterSlot> {
    for (;;) {
      signal?.throwIfAborted();
      const now = this.clock.now();
      // A start leaves the window once more than a minute has passed: two starts N places apart are then more than
      // a minute apart, so no closed window of one minute holds more than N of them.
      while (this.starts.length && now - this.starts[0].at > WINDOW_MS) {
        this.starts.shift();
      }
      if (this.starts.length < this.limitPerMinute) {
        const slot = { at: now };
        this.starts.push(slot);
        return slot;
      }
      await this.clock.sleep(this.starts[0].at + WINDOW_MS + 1 - now, signal);
    }
  }
}
