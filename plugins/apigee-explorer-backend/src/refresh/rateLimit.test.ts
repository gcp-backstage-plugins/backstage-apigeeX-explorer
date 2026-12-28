import { createRateLimit } from './rateLimit';

describe('the rate limit', () => {
  it('counts each key alone, and starts again each minute', () => {
    let now = 0;
    const take = createRateLimit(2, () => now);
    expect([take('a'), take('a'), take('a')]).toEqual([true, true, false]);
    // However much one key asks, the others keep their share.
    for (let i = 0; i < 10_000; i++) take('a');
    expect([take('b'), take('b'), take('b')]).toEqual([true, true, false]);
    now = 60_000;
    expect(take('a')).toBe(true);
  });

  it('keeps a bounded number of keys', () => {
    const take = createRateLimit(5, () => 0);
    for (let i = 0; i < 10_000; i++) take(`k${i}`);
    expect(take('one more')).toBe(false);
    expect(take('k1')).toBe(true);
  });
});
