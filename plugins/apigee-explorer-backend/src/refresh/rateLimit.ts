/** A bound on requests per minute, per caller address and for all of them, checked before any work. */
export function createRateLimit(
  perMinute: number,
  now: () => number = Date.now,
) {
  let window = 0;
  let total = 0;
  const seen = new Map<string, number>();
  return (address: string): boolean => {
    const current = Math.floor(now() / 60_000);
    if (current !== window) {
      window = current;
      total = 0;
      seen.clear();
    }
    // Ten callers at full rate at most: what is kept stays bounded.
    if (total >= perMinute * 10) return false;
    total++;
    const count = seen.get(address) ?? 0;
    if (count >= perMinute) return false;
    seen.set(address, count + 1);
    return true;
  };
}
