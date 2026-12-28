/**
 * The `usage` task (LOT-023, #34): the traffic of every proxy of every environment, one instance at a time. Off unless
 * `apigeeExplorer.usage.enabled`. A run that stops half way is taken up where it was: an environment read a moment ago
 * is not read again. The first read asks for the longest window, the next ones from the day before the last.
 */
import type {
  LoggerService,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import type {
  OrganizationConfig,
  ScheduleConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { AnalyticsUnavailable, ApigeeClientError } from '../apigee';
import type { UsageSource } from '../apigee';
import { withAdvisoryLock } from '../store/advisoryLock';
import type { Knex } from '../store/database';
import { SnapshotStore } from '../store/snapshotStore';
import { dayText, UsageStore } from '../store/usageStore';

export const USAGE_TASK_ID = 'usage';
const LOCK_NAME = 'apigee-explorer:usage';
const DAY_MS = 86_400_000;
const ENVIRONMENT_TIMEOUT_MS = 10 * 60_000;

export interface UsageCollection {
  knex: Knex;
  store: UsageStore;
  source: UsageSource;
  organizations: OrganizationConfig[];
  /** The environments of an organisation: those configured, or those of the stored inventory. */
  environmentsOf(organization: OrganizationConfig): Promise<string[]>;
  /** The windows the rules and the page ask for. */
  windows: number[];
  /** The proxies of the stored inventory; empty when there is none. */
  proxiesOf(organization: OrganizationConfig): Promise<string[]>;
  /** The time one environment may take. */
  environmentTimeoutMs?: number;
  everyMinutes: number;
  logger: LoggerService;
  signal?: AbortSignal;
  now?: () => Date;
}

/** One environment: read and stored, or recorded as not read. Anything else goes up. */
async function readOne(
  run: UsageCollection,
  organization: string,
  environment: string,
  lastDay: string | undefined,
): Promise<void> {
  const { store, source, logger } = run;
  const now = (run.now ?? (() => new Date()))();
  // As many whole days as the longest window, before today.
  const longest = now.getTime() - Math.max(...run.windows) * DAY_MS;
  // The day before the last one again: its data may have been late.
  const again = lastDay ? Date.parse(`${lastDay}T00:00:00Z`) - DAY_MS : longest;
  const from = new Date(Math.max(longest, again));
  try {
    const read = await source.collectUsage(organization, environment, {
      from,
      to: now,
      // A time of its own: a slow environment leaves the others theirs.
      signal: AbortSignal.any([
        ...(run.signal ? [run.signal] : []),
        AbortSignal.timeout(run.environmentTimeoutMs ?? ENVIRONMENT_TIMEOUT_MS),
      ]),
    });
    run.signal?.throwIfAborted();
    if (!read.complete) {
      await store.notRead({
        organization,
        environment,
        status: 'partial',
        because: read.because,
        series: read.series,
        at: now,
      });
      logger.warn(
        `Traffic of "${organization}", "${environment}": not read whole (${read.because?.join(
          '; ',
        )})`,
      );
      return;
    }
    await store.save({
      organization,
      environment,
      series: read.series,
      from: read.from,
      to: dayText(Date.parse(read.to)),
      readAt: now,
    });
  } catch (error) {
    if (!(error instanceof AnalyticsUnavailable)) throw error;
    await store.notRead({
      organization,
      environment,
      status: 'failed',
      errorClass: error.reason,
      because: [error.message],
      at: now,
    });
    logger.warn(`Traffic of "${organization}": ${error.message}`);
  }
}

export async function runUsage(run: UsageCollection): Promise<void> {
  const { knex, store, organizations, logger } = run;
  const now = run.now ?? (() => new Date());
  const runs = new SnapshotStore(knex);
  const acquired = await withAdvisoryLock(knex, LOCK_NAME, async lost => {
    const signal = run.signal ? AbortSignal.any([run.signal, lost]) : lost;
    await runs.closeAbandonedRuns(USAGE_TASK_ID, now());
    for (const organization of organizations) {
      if (signal.aborted) return;
      const { name } = organization;
      const runId = await runs.startRun(USAGE_TASK_ID, name, now());
      let apiCalls = 0;
      let failure: string | undefined;
      try {
        const known = new Map(
          (await store.runs(name)).map(r => [r.environment, r]),
        );
        // The one tried the longest ago first: what a run cut short leaves out comes first the next time.
        const tried = (e: string) => known.get(e)?.triedAt ?? '';
        const environments = [...(await run.environmentsOf(organization))].sort(
          (a, b) => tried(a).localeCompare(tried(b)),
        );
        for (const environment of environments) {
          if (signal.aborted) break;
          const last = known.get(environment);
          const age = last?.readAt
            ? now().getTime() - Date.parse(last.readAt)
            : Number.POSITIVE_INFINITY;
          if (last?.status === 'ok' && age < (run.everyMinutes / 2) * 60_000) {
            continue;
          }
          apiCalls++;
          try {
            await readOne({ ...run, signal }, name, environment, last?.lastDay);
          } catch (error) {
            if (signal.aborted) throw error;
            // One environment that fails stops none of the others.
            failure = (error as Error)?.name ?? 'unknown';
            await store.notRead({
              organization: name,
              environment,
              status: 'failed',
              errorClass: failure,
              // The messages of the client carry no credential and no body: the status says what happened.
              ...(error instanceof ApigeeClientError
                ? { because: [error.message] }
                : {}),
              at: now(),
            });
            logger.warn(
              `Traffic of "${name}", "${environment}": not read (${
                error instanceof ApigeeClientError
                  ? `${failure}: ${error.message}`
                  : failure
              })`,
            );
          }
        }
        signal.throwIfAborted();
        await store.forget(name, now(), await run.proxiesOf(organization));
        if (failure) {
          await runs.failRun(runId, {
            errorClass: failure,
            apiCalls,
            endedAt: now(),
          });
        } else {
          await runs.finishRun(runId, { apiCalls, endedAt: now() });
        }
      } catch (error) {
        const errorClass = (error as Error)?.name ?? 'unknown';
        await runs.failRun(runId, { errorClass, apiCalls, endedAt: now() });
        logger.warn(
          `Traffic of "${name}": the run failed, what is stored is kept (${
            error instanceof ApigeeClientError
              ? `${errorClass}: ${error.message}`
              : errorClass
          })`,
        );
      }
    }
    await store.prune(now());
  });
  if (!acquired) {
    logger.info('Traffic: another instance is reading, this run is skipped');
  }
}

export async function scheduleUsage(
  scheduler: SchedulerService,
  schedule: ScheduleConfig,
  run: Omit<UsageCollection, 'signal' | 'everyMinutes'>,
): Promise<void> {
  await scheduler.scheduleTask({
    id: USAGE_TASK_ID,
    scope: 'global',
    frequency: { minutes: schedule.frequencyMinutes },
    timeout: {
      minutes: schedule.timeoutMinutes * run.organizations.length + 1,
    },
    fn: signal =>
      runUsage({ ...run, everyMinutes: schedule.frequencyMinutes, signal }),
  });
}
