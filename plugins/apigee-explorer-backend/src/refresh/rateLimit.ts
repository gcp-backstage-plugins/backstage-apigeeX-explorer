/** Room for the keys of one minute. */
const MAX_KEYS = 10_000;

/** How many times each key may pass in a minute. No key takes anything from the share of another. */
export function createRateLimit(
  perMinute: number,
  now: () => number = Date.now,
) {
  let window = 0;
  const seen = new Map<string, number>();
  return (key: string): boolean => {
    const current = Math.floor(now() / 60_000);
    if (current !== window) {
      window = current;
      seen.clear();
    }
    const count = seen.get(key) ?? 0;
    if (count >= perMinute || (!count && seen.size >= MAX_KEYS)) return false;
    seen.set(key, count + 1);
    return true;
  };
}
