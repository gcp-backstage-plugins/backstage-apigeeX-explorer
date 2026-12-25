/**
 * The drift of an organisation (LOT-019): the stored report when it was computed from what is held now, else computed
 * again. A report is never served for a desired state other than the one held, except flagged after a failed
 * evaluation.
 */
import type { LoggerService } from '@backstage/backend-plugin-api';
import {
  ApigeeExplorerConfig,
  computeDrift,
  countDriftFindings,
  DesiredStateDocument,
  DesiredStateSummary,
  DriftFinding,
  MatrixRow,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createHash } from 'node:crypto';
import type {
  DesiredStateOfOrganization,
  DesiredStateSource,
} from '../sources/desiredState';
import type { DriftStore, StoredDrift } from '../store/driftStore';
import type { SnapshotStore } from '../store/snapshotStore';

export const desiredSummary = (
  state: DesiredStateOfOrganization,
): DesiredStateSummary => ({
  status: state.status,
  generatedAt: state.generatedAt,
  reason: state.reason,
  lastRead: state.lastRead,
  fetchedAt: state.fetchedAt,
  errorClass: state.errorClass,
  errorCount: state.errors.length,
});

const documents = new WeakMap<DesiredStateDocument, string>();
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** The document and whether it is still current: the same on every instance that read the same. */
function desiredDigest(state: DesiredStateOfOrganization): string {
  const document =
    state.input?.status === 'loaded' ? state.input.document : undefined;
  let of = '';
  if (document) {
    of = documents.get(document) ?? hash(document);
    documents.set(document, of);
  }
  return hash([state.status, of]);
}

export interface DriftResult {
  /** Absent: nothing was compared yet. */
  evaluation?: StoredDrift;
  outdated: boolean;
  failedAt?: string;
  errorClass?: string;
}

export interface DriftServiceOptions {
  config: ApigeeExplorerConfig;
  snapshots: SnapshotStore;
  reports: DriftStore;
  desired: DesiredStateSource;
  logger: LoggerService;
  now?: () => Date;
}

export class DriftService {
  private readonly memo = new Map<
    string,
    { digest: string; evaluation: StoredDrift }
  >();

  constructor(private readonly options: DriftServiceOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  desired(organization: string): DesiredStateOfOrganization {
    return this.options.desired.get(organization, this.now());
  }

  /**
   * The report for what is held now. It never throws for a comparison that fails: the previous report is then given,
   * flagged, and the failure is kept with it.
   */
  async evaluate(
    organization: string,
    state: DesiredStateOfOrganization,
  ): Promise<DriftResult> {
    const { snapshots, reports, config, logger } = this.options;
    // Not configured, or not read yet (as after a restart): nothing to compare with.
    if (!state.input) return { outdated: false };
    const version = await snapshots.version(organization);
    if (version === undefined) return { outdated: false };
    const desired = desiredDigest(state);
    const digest = hash([version, desired, config.drift]);

    const kept = this.memo.get(organization);
    if (kept?.digest === digest) {
      return { evaluation: kept.evaluation, outdated: false };
    }
    const row = await reports.state(organization);
    if (row.inputDigest === digest) {
      const evaluation = await reports.report(organization);
      if (evaluation) {
        this.memo.set(organization, { digest, evaluation });
        return { evaluation, outdated: false };
      }
    }
    const at = this.now();
    try {
      const { snapshot } = await snapshots.getStored(organization);
      if (!snapshot) return { outdated: false };
      const report = computeDrift(state.input, snapshot, {
        now: at,
        maxDesiredAgeHours: config.drift.maxDesiredAgeHours,
        exclusions: config.drift.exclusions,
        compareApiProducts: config.drift.compareApiProducts,
      });
      const evaluation = {
        report,
        evaluatedAt: at.toISOString(),
        observedAt: snapshot.collectedAt,
        desiredDigest: desired,
      };
      await reports.save(organization, digest, evaluation);
      this.memo.set(organization, { digest, evaluation });
      logger.info(
        `Drift of "${organization}": ${report.counts.deviations} deviation(s)`,
      );
      return { evaluation, outdated: false };
    } catch (error) {
      const errorClass = (error as Error)?.name ?? 'unknown';
      logger.warn(
        `Drift of "${organization}": the evaluation failed (${errorClass}), the previous report is kept`,
      );
      await reports.fail(organization, errorClass, at);
      return {
        evaluation: await reports.report(organization),
        outdated: true,
        failedAt: at.toISOString(),
        errorClass,
      };
    }
  }

  /** The scheduled task: every organisation, one failure leaving the others evaluated. */
  async run(): Promise<void> {
    for (const { name } of this.options.config.organizations) {
      try {
        await this.evaluate(name, this.desired(name));
      } catch (error) {
        this.options.logger.warn(
          `Drift of "${name}": not evaluated (${(error as Error)?.name})`,
        );
      }
    }
  }
}

/** Deviations first, then what could not be compared, what is excluded, what matches. */
const ORDER: Record<DriftFinding['kind'], number> = {
  changed: 0,
  missing: 1,
  unmanaged: 2,
  unknown: 3,
  excluded: 4,
  'in-sync': 5,
};

/** The proxy a finding is about: a proxy, or a key value map of a proxy. */
export function proxyOfFinding(finding: DriftFinding): string | undefined {
  if (finding.resourceType === 'proxy') return finding.name;
  if (finding.resourceType === 'keyValueMap' && finding.scope === 'proxy') {
    return finding.name.slice(0, finding.name.indexOf('/'));
  }
  return undefined;
}

/**
 * The findings of a Space: those of its proxies, and those it shares. Shared: the shared flows its revisions name and
 * every missing one (who would use it cannot be told), the resources of its environments and of the organisation.
 */
export function findingsOfSpace(
  findings: readonly DriftFinding[],
  proxies: ReadonlySet<string>,
  rows: readonly MatrixRow[],
): { own: DriftFinding[]; shared: DriftFinding[] } {
  const flows = new Set(
    rows.filter(r => r.kind === 'sharedFlow').map(r => r.name),
  );
  const own: DriftFinding[] = [];
  const shared: DriftFinding[] = [];
  for (const finding of findings) {
    const proxy = proxyOfFinding(finding);
    if (proxy !== undefined) {
      if (proxies.has(proxy)) own.push(finding);
    } else if (finding.resourceType === 'sharedFlow') {
      if (flows.has(finding.name) || finding.kind === 'missing') {
        shared.push(finding);
      }
    } else {
      shared.push(finding);
    }
  }
  return { own, shared };
}

/** Stable: the order given is kept within a kind. */
export const deviationsFirst = (findings: readonly DriftFinding[]) =>
  [...findings].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);

export const countsOf = (findings: readonly DriftFinding[]) =>
  countDriftFindings(findings);
