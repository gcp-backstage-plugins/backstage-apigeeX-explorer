import { buildRunners } from './runners';

const timeouts = { inventory: 40, spaces: 10, 'desired-state': 20 };

describe('what each scope reads again', () => {
  it('compares the drift at once after each reading', async () => {
    const drift = { run: jest.fn(async () => {}) };
    const runners = buildRunners({
      timeoutMinutes: timeouts,
      drift,
      spaces: async () => ({ status: 'ok' }),
      desired: async () => 'stale',
      inventory: async () => ({}),
    });
    expect(await runners.spaces!.run()).toEqual({ errorClass: undefined });
    expect(await runners['desired-state']!.run()).toEqual({
      errorClass: 'stale',
    });
    expect(await runners.inventory!.run()).toEqual({ errorClass: undefined });
    expect(drift.run).toHaveBeenCalledTimes(3);
  });

  it('compares nothing when another instance collects', async () => {
    const drift = { run: jest.fn(async () => {}) };
    const runners = buildRunners({
      timeoutMinutes: timeouts,
      drift,
      inventory: async () => 'busy',
    });
    expect(await runners.inventory!.run()).toBe('busy');
    expect(drift.run).not.toHaveBeenCalled();
    expect(Object.keys(runners)).toEqual(['inventory']);
  });

  it('gives each scope the time of its configuration, and the comparison', () => {
    const runners = buildRunners({
      timeoutMinutes: timeouts,
      spaces: async () => ({ status: 'ok' }),
      inventory: async () => ({}),
    });
    expect(runners.spaces!.limitMs).toBe(15 * 60_000);
    expect(runners.inventory!.limitMs).toBe(45 * 60_000);
  });
});
