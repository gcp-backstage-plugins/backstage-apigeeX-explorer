/** The `spaces.json` source (LOT-033): read on the scheduler, served from memory. */
import type {
  LoggerService,
  SchedulerService,
  UrlReaderService,
} from '@backstage/backend-plugin-api';
import {
  ApigeeExplorerConfig,
  parseSpaces,
  SpacesDocument,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { DocumentSource, DocumentState } from './documentSource';

export const SPACES_TASK_ID = 'spaces-refresh';

export interface SpacesSource {
  getSpaces(): DocumentState<SpacesDocument>;
  /** Resolves after the first attempt to read the document (at once when none is configured). */
  firstAttempt: Promise<void>;
  /** Reads now; absent when no source is configured. */
  refresh?: (signal?: AbortSignal) => Promise<DocumentState<SpacesDocument>>;
}

function report(logger: LoggerService, state: DocumentState<SpacesDocument>) {
  if (state.status === 'ok') {
    const spaces = state.document?.spaces.length ?? 0;
    logger.info(`Spaces source: loaded ${spaces} Space(s)`);
    if (state.warnings.length) {
      logger.warn(
        `Spaces source: ${state.warnings.length} warning(s), first at "${state.warnings[0].path}": ${state.warnings[0].message}`,
      );
    }
    return;
  }
  const why = state.errorClass ?? `${state.errors.length} validation error(s)`;
  const served = state.fetchedAt
    ? `the document read at ${state.fetchedAt} is still served`
    : 'no document is available yet';
  logger.warn(`Spaces source: ${state.status} (${why}); ${served}`);
}

/**
 * Creates the source and, when one is configured, schedules its refresh. The scope is `local`: the document lives in
 * memory, so every instance has to read its own.
 */
export async function createSpacesSource(options: {
  config: ApigeeExplorerConfig;
  reader: UrlReaderService;
  logger: LoggerService;
  scheduler: SchedulerService;
  /** Called after each attempt. */
  onRefresh?: () => void;
}): Promise<SpacesSource> {
  const { config, reader, logger, scheduler, onRefresh } = options;
  const { frequencyMinutes, timeoutMinutes } = config.schedules.spaces;
  const source = new DocumentSource<SpacesDocument>({
    config: config.sources.spaces,
    parse: parseSpaces,
    reader,
    allowedFetchHosts: config.allowedFetchHosts,
    // The default is the working directory of the backend.
    baseDir: config.sources.baseDir ?? process.cwd(),
    timeoutMs: timeoutMinutes * 60_000,
  });

  let attempted = () => {};
  const firstAttempt = new Promise<void>(resolve => {
    attempted = resolve;
  });
  if (!config.sources.spaces) attempted();

  const read = async (signal?: AbortSignal) => {
    const state = await source.refresh(signal);
    report(logger, state);
    attempted();
    onRefresh?.();
    return state;
  };

  if (config.sources.spaces) {
    await scheduler.scheduleTask({
      id: SPACES_TASK_ID,
      scope: 'local',
      frequency: { minutes: frequencyMinutes },
      timeout: { minutes: timeoutMinutes },
      fn: async signal => {
        await read(signal);
      },
    });
  }

  return {
    getSpaces: () => source.getState(),
    firstAttempt,
    ...(config.sources.spaces ? { refresh: read } : {}),
  };
}
