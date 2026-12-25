/**
 * A Space with every page of its rows: the search and the filters of the screen are over all of them. The pages must
 * be read on the same data (`revision`), else the read starts again. With it, the proxies of the organisation that are
 * in no Space, when the API knows them.
 */
import type {
  SpaceDriftResponse,
  SpaceMatrixResponse,
  SpacesResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { ApigeeApiError, ApigeeExplorerApi } from '../api';

const PAGE = 1000;
const ATTEMPTS = 3;

export interface LoadedSpace {
  answer: SpaceMatrixResponse;
  /** Only when a desired state is configured; `unreadable`: the differences could not be read. */
  drift?: SpaceDriftResponse | 'unreadable';
  /** Absent: not known. */
  unassigned?: { names: string[]; count: number };
  /** Ignored lifecycle exceptions of the proxies in no Space or in a conflict. */
  ignored: SpacesResponse['ignoredExceptions'];
}

const version = (a: SpaceMatrixResponse) =>
  `${a.status}/${a.revision}/${a.freshness?.collectedAt}`;

async function allRows(
  api: ApigeeExplorerApi,
  spaceId: string,
  organization: string | undefined,
): Promise<SpaceMatrixResponse> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const first = await api.getSpaceMatrix(spaceId, {
      organization,
      limit: PAGE,
      offset: 0,
    });
    if (!first.matrix) return first;
    const rows = [...first.matrix.rows];
    const stale = [...first.staleDeployments];
    let changed = false;
    while (!changed && rows.length < first.page.total) {
      const next = await api.getSpaceMatrix(spaceId, {
        organization,
        limit: PAGE,
        offset: rows.length,
      });
      changed = version(next) !== version(first) || !next.matrix?.rows.length;
      if (!changed) {
        rows.push(...next.matrix!.rows);
        stale.push(...next.staleDeployments);
      }
    }
    if (!changed) {
      return {
        ...first,
        matrix: { ...first.matrix, rows },
        staleDeployments: stale,
      };
    }
  }
  throw new ApigeeApiError(
    'CHANGING',
    'The data changed while it was read: retry',
  );
}

/** Every finding of the Space, all pages of one evaluation. */
async function allFindings(
  api: ApigeeExplorerApi,
  spaceId: string,
  organization: string | undefined,
): Promise<SpaceDriftResponse> {
  const evaluationOf = (a: SpaceDriftResponse) =>
    `${a.status}/${a.evaluation?.evaluatedAt}/${a.page.total}`;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const first = await api.getSpaceDrift(spaceId, {
      organization,
      limit: PAGE,
      offset: 0,
    });
    const findings = [...first.findings];
    let changed = false;
    while (!changed && findings.length < first.page.total) {
      const next = await api.getSpaceDrift(spaceId, {
        organization,
        limit: PAGE,
        offset: findings.length,
      });
      changed =
        evaluationOf(next) !== evaluationOf(first) || !next.findings.length;
      if (!changed) findings.push(...next.findings);
    }
    if (!changed) return { ...first, findings };
  }
  throw new ApigeeApiError(
    'CHANGING',
    'The data changed while it was read: retry',
  );
}

export async function loadSpace(
  api: ApigeeExplorerApi,
  spaceId: string,
  organization: string | undefined,
): Promise<LoadedSpace> {
  const answer = await allRows(api, spaceId, organization);
  if (!answer.matrix) return { answer, ignored: [] };
  const spaces = await api
    .listSpaces({ organization: answer.organization, limit: 1 })
    .catch(() => undefined);
  const drift = answer.drift
    ? await allFindings(api, spaceId, answer.organization).catch(
        () => 'unreadable' as const,
      )
    : undefined;
  return {
    answer,
    drift,
    ignored: spaces?.ignoredExceptions ?? [],
    unassigned:
      spaces?.unassigned && spaces.unassignedCount !== undefined
        ? { names: spaces.unassigned, count: spaces.unassignedCount }
        : undefined,
  };
}
