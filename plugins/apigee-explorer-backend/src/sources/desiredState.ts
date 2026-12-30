/**
 * The desired state of each organisation (LOT-017): the document its CI publishes, read on the scheduler from a file or
 * a URL under the rules of the Spaces source (LOT-033), checked against the contract and the organisation, and aged
 * against `drift.maxDesiredAgeHours`. In memory, on each instance.
 */
import type {
  LoggerService,
  SchedulerService,
  UrlReaderService,
} from '@backstage/backend-plugin-api';
import {
  ApigeeExplorerConfig,
  ContractParseResult,
  desiredStateAge,
  DesiredStateDocument,
  DriftDesiredState,
  parseDesiredState,
  SourceConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { DocumentSource, DocumentState } from './documentSource';

export const DESIRED_STATE_TASK_ID = 'desired-state-refresh';
const IN_FUTURE = 'generated-at-in-future';
const NAMED_LENGTH = 100;

export interface DesiredStateOfOrganization {
  /**
   * `invalid`: nothing usable was ever read, or the date of the document is unreadable or in the future. `absent`:
   * configured and never readable. `stale`: older than the configured age.
   */
  status:
    | 'not-configured'
    | 'loading'
    | 'loaded'
    | 'stale'
    | 'invalid'
    | 'absent';
  /** What `computeDrift` takes; absent when drift is not configured or nothing was read yet. */
  input?: DriftDesiredState;
  generatedAt?: string;
  reason?: 'unreadable-generated-at' | typeof IN_FUTURE;
  /** How the last read ended: a document read before stays in use after a failed one, which this says. */
  lastRead: DocumentState<DesiredStateDocument>['status'];
  fetchedAt?: string;
  errorClass?: string;
  errors: DocumentState<DesiredStateDocument>['errors'];
}

/** The contract, and the document being that of this organisation. */
function parseFor(organization: string) {
  return (text: string): ContractParseResult<DesiredStateDocument> => {
    const result = parseDesiredState(text);
    if (!result.ok || result.data.organization === organization) return result;
    const found = result.data.organization.slice(0, NAMED_LENGTH);
    return {
      ok: false,
      errors: [
        {
          path: '/organization',
          message: `the document describes organization "${found}" and is configured for "${organization}"`,
        },
      ],
    };
  };
}

/** Where the last good export of each organisation is kept beyond a restart. */
export interface DesiredStateMemory {
  loadDesired(organization: string): Promise<number | undefined>;
  saveDesired(organization: string, environments: number): Promise<void>;
}

/**
 * The exports that never replace a good document (`docs/DECISIONS.md` › `drift.unusable-export`): one dated
 * ahead of the tolerance, and one that lists no environment while the document in use lists some.
 */
function unusable(
  maxAgeHours: number,
  clock: () => Date,
  /** How many environments the export kept from before a restart listed. */
  before: () => number | undefined,
) {
  return (next: DesiredStateDocument, inUse?: DesiredStateDocument) => {
    const listed = inUse ? inUse.environments.length : before();
    const age = desiredStateAge(
      next.generatedAt,
      clock().getTime(),
      maxAgeHours,
    );
    if (age.status === 'invalid') {
      return { path: '/generatedAt', message: age.reason };
    }
    if (!next.environments.length && listed) {
      return {
        path: '/environments',
        message:
          'the export lists no environment while the document in use does',
      };
    }
    return undefined;
  };
}

export interface DesiredStateSource {
  get(organization: string, now: Date): DesiredStateOfOrganization;
  /** Reads every document now, and says the status of the first that was not read; absent when none is configured. */
  refresh?: () => Promise<string | undefined>;
}

export async function createDesiredStateSource(options: {
  config: ApigeeExplorerConfig;
  reader: UrlReaderService;
  logger: LoggerService;
  scheduler: SchedulerService;
  /** Called after each refresh of every organisation. */
  onRefresh?: () => void;
  /** Absent without a usable database: only what was read since the start is compared with. */
  memory?: DesiredStateMemory;
  now?: () => Date;
}): Promise<DesiredStateSource> {
  const { config, reader, logger, scheduler, onRefresh } = options;
  const clock = options.now ?? (() => new Date());
  const { frequencyMinutes, timeoutMinutes } = config.schedules.desiredState;
  const { maxDesiredAgeHours } = config.drift;
  const single = config.organizations.length === 1;
  if (!single && config.sources.desiredState) {
    const without = config.organizations.filter(o => !o.desiredState);
    if (without.length) {
      logger.error(
        `apigeeExplorer.sources.desiredState names no organisation and is not used with several: set organizations[].desiredState (without one: ${without
          .map(o => `"${o.name}"`)
          .join(', ')})`,
      );
    }
  }

  const sources = new Map<string, DocumentSource<DesiredStateDocument>>();
  const { memory } = options;
  const before = new Map<string, number>();
  const saved = new Map<string, number>();
  const notKept = (organization: string, what: string, error: unknown) =>
    logger.warn(
      `Desired state of "${organization}": the kept export was not ${what} (${
        (error as Error)?.name
      })`,
    );

  /** One refresh of one organisation, between what was kept before and what is kept after. */
  async function refresh(
    organization: string,
    source: DocumentSource<DesiredStateDocument>,
    signal: AbortSignal,
  ) {
    if (memory && !source.getState().document) {
      try {
        const kept = await memory.loadDesired(organization);
        if (kept !== undefined) before.set(organization, kept);
      } catch (error) {
        notKept(organization, 'loaded', error);
      }
    }
    const { document } = await source.refresh(signal);
    const count = document?.environments.length;
    if (memory && count !== undefined && saved.get(organization) !== count) {
      try {
        await memory.saveDesired(organization, count);
        saved.set(organization, count);
      } catch (error) {
        notKept(organization, 'saved', error);
      }
    }
  }

  for (const organization of config.organizations) {
    const source: SourceConfig | undefined =
      organization.desiredState ??
      (single ? config.sources.desiredState : undefined);
    if (!source) continue;
    sources.set(
      organization.name,
      new DocumentSource<DesiredStateDocument>({
        config: source,
        parse: parseFor(organization.name),
        reader,
        allowedFetchHosts: config.allowedFetchHosts,
        baseDir: config.sources.baseDir ?? process.cwd(),
        timeoutMs: timeoutMinutes * 60_000,
        refuse: unusable(maxDesiredAgeHours, clock, () =>
          before.get(organization.name),
        ),
      }),
    );
  }

  function get(organization: string, now: Date): DesiredStateOfOrganization {
    const source = sources.get(organization);
    if (!source) {
      return {
        status: 'not-configured',
        lastRead: 'not-configured',
        errors: [],
      };
    }
    const state = source.getState();
    const read = {
      lastRead: state.status,
      fetchedAt: state.fetchedAt,
      errorClass: state.errorClass,
      errors: state.errors,
    };
    const { document } = state;
    if (!document) {
      if (state.status === 'loading') return { status: 'loading', ...read };
      const status =
        state.status === 'invalid-update' || state.status === 'too-large'
          ? 'invalid'
          : 'absent';
      return {
        status,
        input: { status },
        reason: state.errors[0]?.message === IN_FUTURE ? IN_FUTURE : undefined,
        ...read,
      };
    }
    const age = desiredStateAge(
      document.generatedAt,
      now.getTime(),
      maxDesiredAgeHours,
    );
    return {
      status: age.status,
      input: { status: 'loaded', document },
      generatedAt: document.generatedAt,
      reason: age.status === 'invalid' ? age.reason : undefined,
      ...read,
    };
  }

  function report(organization: string) {
    const state = get(organization, clock());
    const about = `Desired state of "${organization}"`;
    if (state.lastRead !== 'ok') {
      const first = state.errors[0];
      const why = first
        ? `${state.errors.length} error(s), first at "${first.path}": ${first.message}`
        : state.errorClass ?? 'unknown';
      const served = state.fetchedAt
        ? `the document read at ${state.fetchedAt} is still used`
        : 'no document is available';
      logger.warn(`${about}: ${state.lastRead} (${why}); ${served}`);
    }
    if (state.status === 'stale') {
      logger.warn(
        `${about}: generated ${state.generatedAt}, older than ${maxDesiredAgeHours} hour(s): drift is not concluded from it`,
      );
    } else if (state.status === 'invalid' && state.reason) {
      logger.warn(`${about}: ${state.reason} (${state.generatedAt})`);
    } else if (state.status === 'loaded' && state.lastRead === 'ok') {
      logger.info(`${about}: loaded, generated ${state.generatedAt}`);
    }
    const input = state.input;
    if (input?.status === 'loaded' && !input.document.environments.length) {
      logger.warn(
        `${about}: it lists no environment, every deployment will count as unmanaged`,
      );
    }
  }

  const readAll = async (signal: AbortSignal) => {
    await Promise.all(
      [...sources].map(async ([organization, source]) => {
        await refresh(organization, source, signal);
        report(organization);
      }),
    );
    onRefresh?.();
  };

  if (sources.size) {
    await scheduler.scheduleTask({
      id: DESIRED_STATE_TASK_ID,
      // The documents live in memory: every instance reads its own.
      scope: 'local',
      frequency: { minutes: frequencyMinutes },
      // The reads run side by side, each under `timeoutMinutes`: one minute more holds them all, however many.
      timeout: { minutes: timeoutMinutes + 1 },
      fn: readAll,
    });
  }

  return {
    get,
    ...(sources.size
      ? {
          async refresh() {
            await readAll(new AbortController().signal);
            return [...sources.values()]
              .map(s => s.getState().status)
              .find(status => status !== 'ok');
          },
        }
      : {}),
  };
}
