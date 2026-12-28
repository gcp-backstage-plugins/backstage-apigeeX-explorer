import { createRateLimit } from './rateLimit';

describe('the rate limit', () => {
  it('counts per address and for all, and starts again each minute', () => {
    let now = 0;
    const take = createRateLimit(2, () => now);
    expect([take('a'), take('a'), take('a'), take('b')]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    for (let i = 0; i < 30; i++) take(`x${i}`);
    expect(take('fresh')).toBe(false);
    now = 60_000;
    expect(take('a')).toBe(true);
  });
});
