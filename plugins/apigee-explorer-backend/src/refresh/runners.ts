/** What each scope of a refresh reads again, and the time it is given. */
import type { RefreshScope } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { Runner } from './service';

/** The comparison that follows a reading has the time of the drift task. */
const COMPARISON_MINUTES = 5;

export function buildRunners(reads: {
  /** How long the reading of each scope may take, from the configured schedules. */
  timeoutMinutes: Record<'inventory' | 'spaces' | 'desired-state', number>;
  spaces?: () => Promise<{ status: string }>;
  desired?: () => Promise<string | undefined>;
  inventory?: Runner['run'];
  drift?: { run(): Promise<unknown> };
}): Partial<Record<RefreshScope, Runner>> {
  let comparing: Promise<unknown> = Promise.resolve();
  // What was read is compared at once, not at the next turn of the drift task; one comparison at a time.
  const compared = async (errorClass?: string) => {
    const mine = comparing.then(() => reads.drift?.run());
    comparing = mine.catch(() => undefined);
    await mine;
    return { errorClass };
  };
  const limit = (scope: 'inventory' | 'spaces' | 'desired-state') =>
    (reads.timeoutMinutes[scope] + COMPARISON_MINUTES) * 60_000;

  const runners: Partial<Record<RefreshScope, Runner>> = {};
  const { spaces, desired, inventory } = reads;
  if (spaces) {
    runners.spaces = {
      where: 'local',
      limitMs: limit('spaces'),
      run: async () => {
        const { status } = await spaces();
        return compared(status === 'ok' ? undefined : status);
      },
    };
  }
  if (desired) {
    runners['desired-state'] = {
      where: 'local',
      limitMs: limit('desired-state'),
      run: async () => compared(await desired()),
    };
  }
  if (inventory) {
    runners.inventory = {
      where: 'shared',
      limitMs: limit('inventory'),
      run: async () => {
        const outcome = await inventory();
        return outcome === 'busy' ? outcome : compared(outcome.errorClass);
      },
    };
  }
  // No runner for `usage` yet: the traffic cannot be asked for.
  return runners;
}
