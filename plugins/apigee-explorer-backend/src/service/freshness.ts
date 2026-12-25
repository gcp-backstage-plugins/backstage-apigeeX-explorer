/** How old and how complete the stored inventory of an organisation is, as every data answer says it. */
import {
  Freshness,
  FreshnessWarning,
  OrganizationConfig,
  ScheduleConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { CollectorRun, StoredInventory } from '../store/snapshotStore';
import { columnsOf, sortedNames } from './views';

function lastRunOf(run: CollectorRun): Freshness['lastRun'] {
  if (run.status === 'running') return undefined;
  const counts = new Map<string, number>();
  for (const { code } of run.warnings) {
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return {
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    errorClass: run.errorClass,
    apiCalls: run.apiCalls,
    // Codes only: a message may quote what a network library said, host name included.
    warningCounts: [...counts].map(([code, count]) => ({ code, count })),
  };
}

export function freshnessOf(options: {
  organization: OrganizationConfig;
  stored: StoredInventory;
  lastRun: CollectorRun | undefined;
  collecting: boolean;
  schedule: ScheduleConfig;
  now: Date;
}): Freshness {
  const { organization, stored, lastRun, collecting, schedule, now } = options;
  const { snapshot, staleEnvironments, failedEnvironments } = stored;
  let notChecked: string[] = [];
  if (snapshot) {
    const read = new Set(snapshot.environments.map(e => e.environment));
    notChecked = sortedNames([
      ...columnsOf(organization, { ...stored, snapshot }),
      ...(snapshot.notCheckedEnvironments ?? []),
    ]).filter(name => !read.has(name));
  }
  const reasons = new Map(
    failedEnvironments.map(f => [f.environment, f.errorClass]),
  );
  // Two periods and one run without a new snapshot: the collector missed at least one.
  const maxAge =
    (2 * schedule.frequencyMinutes + schedule.timeoutMinutes) * 60_000;
  const checks: Array<[FreshnessWarning, boolean]> = [
    ['collector-off', !collecting],
    ['last-run-failed', lastRun?.status === 'failed'],
    [
      'outdated',
      snapshot !== undefined &&
        now.getTime() - Date.parse(snapshot.collectedAt) > maxAge,
    ],
    ['partial', snapshot?.coverage === 'partial'],
    ['environments-not-checked', notChecked.length > 0],
    ['environments-stale', staleEnvironments.length > 0],
  ];
  return {
    collectedAt: snapshot?.collectedAt,
    coverage: snapshot?.coverage,
    notCheckedEnvironments: notChecked,
    unlistedCount: snapshot?.unlisted.length ?? 0,
    staleEnvironments: staleEnvironments.map(e => ({
      environment: e.environment,
      collectedAt: e.collectedAt,
      errorClass: reasons.get(e.environment),
    })),
    failedEnvironments,
    lastRun: lastRun && lastRunOf(lastRun),
    warnings: checks.filter(([, on]) => on).map(([warning]) => warning),
  };
}
