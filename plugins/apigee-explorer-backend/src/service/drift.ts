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
  DriftReason,
  DriftReport,
  resolveSpaces,
  DataStatus,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createHash } from 'node:crypto';
import type {
  DesiredStateOfOrganization,
  DesiredStateSource,
} from '../sources/desiredState';
import type { DriftStore, StoredDrift } from '../store/driftStore';
import type { SnapshotStore } from '../store/snapshotStore';
import { key, OrganizationView } from './views';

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
    { digest: string; evaluation: StoredDrift; stored: boolean }
  >();

  /** The evaluations in flight for requests, by organisation and desired state. */
  private readonly inFlight = new Map<string, Promise<DriftResult>>();

  constructor(private readonly options: DriftServiceOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  desired(organization: string): DesiredStateOfOrganization {
    return this.options.desired.get(organization, this.now());
  }

  /**
   * The report for what is held now. A request writes nothing: only the task, with `store`, keeps the report. A
   * comparison that fails gives the previous report, flagged; a database that cannot be read or written throws.
   */
  evaluate(
    organization: string,
    state: DesiredStateOfOrganization,
    { store = false } = {},
  ): Promise<DriftResult> {
    if (store) return this.compare(organization, state, true);
    const flight = [
      organization,
      state.status,
      state.generatedAt,
      state.fetchedAt,
    ].join('\n');
    let running = this.inFlight.get(flight);
    if (!running) {
      running = this.compare(organization, state, false).finally(() =>
        this.inFlight.delete(flight),
      );
      this.inFlight.set(flight, running);
    }
    return running;
  }

  private async compare(
    organization: string,
    state: DesiredStateOfOrganization,
    store: boolean,
  ): Promise<DriftResult> {
    const { snapshots, reports, config, logger } = this.options;
    // Not configured, or not read yet (as after a restart): nothing to compare with.
    if (!state.input) return { outdated: false };
    const version = await snapshots.version(organization);
    if (version === undefined) return { outdated: false };
    const digest = hash([version, desiredDigest(state), config.drift]);

    let kept = this.memo.get(organization);
    if (kept?.digest !== digest) {
      kept = undefined;
      if ((await reports.inputDigest(organization)) === digest) {
        const evaluation = await reports.report(organization);
        if (evaluation) kept = { digest, evaluation, stored: true };
      }
    }
    if (!kept) {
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
        kept = {
          digest,
          stored: false,
          evaluation: {
            report,
            evaluatedAt: at.toISOString(),
            observedAt: snapshot.collectedAt,
          },
        };
      } catch (error) {
        const errorClass = (error as Error)?.name ?? 'unknown';
        logger.warn(
          `Drift of "${organization}": the evaluation failed (${errorClass}), the previous report is kept`,
        );
        return {
          evaluation: await reports.report(organization),
          outdated: true,
          failedAt: at.toISOString(),
          errorClass,
        };
      }
    }
    this.memo.set(organization, kept);
    if (store && !kept.stored) {
      await reports.save(organization, digest, kept.evaluation);
      kept.stored = true;
      logger.info(
        `Drift of "${organization}": ${kept.evaluation.report.counts.deviations} deviation(s)`,
      );
    }
    return { evaluation: kept.evaluation, outdated: false };
  }

  /** The scheduled task: every organisation, one failure leaving the others evaluated. */
  async run(): Promise<void> {
    for (const { name } of this.options.config.organizations) {
      try {
        await this.evaluate(name, this.desired(name), { store: true });
      } catch (error) {
        this.options.logger.warn(
          `Drift of "${name}": not evaluated (${(error as Error)?.name})`,
        );
      }
    }
  }
}

/** The status of a drift answer: `result` is absent when the drift could not be had. */
export function driftStatus(
  loaded: DataStatus,
  result: DriftResult | undefined,
): DataStatus {
  if (!result) return 'unavailable';
  if (loaded !== 'ok' || result.evaluation) return loaded;
  // A document that was never readable is compared as absent: only one not read yet is waited for.
  return result.failedAt ? 'unavailable' : 'collecting';
}

/** A source in memory: its last read, and when the content served was read. */
interface SourceRead {
  status: string;
  fetchedAt?: string;
}

/** Everything "all clear" rests on, beside the findings in question. */
export interface ClearInput {
  status: DataStatus;
  now: number;
  /** Absent: the drift could not be had. */
  result?: DriftResult;
  desired: SourceRead & { lastRead: string };
  freshness?: { coverage?: string; warnings: string[] };
  sources: { spaces: SourceRead; annotations: SourceRead };
  invalidSections: string[];
  schedules: Record<
    'spaces' | 'desiredState',
    { frequencyMinutes: number; timeoutMinutes: number }
  >;
}

/** The sections of the configuration that decide what a drift answer holds. */
const DECIDING_SECTIONS = [
  'annotations',
  'drift',
  'organizations',
  'schedules',
  'sources',
];

/** Read longer ago than two periods and one run: a refresh was missed. */
function old(
  now: number,
  read: SourceRead,
  schedule: ClearInput['schedules']['spaces'],
): boolean {
  if (!read.fetchedAt) return false;
  const { frequencyMinutes, timeoutMinutes } = schedule;
  const bound = (2 * frequencyMinutes + timeoutMinutes) * 60_000;
  return now - Date.parse(read.fetchedAt) > bound;
}

/** Why "all clear" cannot be said, whatever the findings; empty when it can. */
export function whyNotClear(input: ClearInput) {
  const { result, freshness, desired, sources, schedules, now } = input;
  const report = result?.evaluation?.report;
  const { spaces, annotations } = sources;
  const warned = (...codes: string[]) =>
    codes.some(code => freshness?.warnings.includes(code));
  const conditions: Array<[DriftReason, boolean]> = [
    ['not-ok', input.status !== 'ok'],
    ['drift-unavailable', !result],
    ['nothing-compared', Boolean(result) && !report],
    ['evaluation-failed', Boolean(result?.failedAt)],
    ['outdated', Boolean(result?.outdated)],
    ['desired-not-current', desired.status !== 'loaded'],
    [
      'desired-not-read-again',
      desired.lastRead !== 'ok' || old(now, desired, schedules.desiredState),
    ],
    [
      'spaces-not-current',
      !['ok', 'not-configured'].includes(spaces.status) ||
        old(now, spaces, schedules.spaces),
    ],
    [
      'annotations-not-current',
      !['ok', 'off'].includes(annotations.status) ||
        old(now, annotations, schedules.spaces),
    ],
    [
      'configuration-invalid',
      input.invalidSections.some(s => DECIDING_SECTIONS.includes(s)),
    ],
    ['report-deviation', Boolean(report?.deviations.length)],
    [
      'environment-not-checked',
      Boolean(report?.notCheckedEnvironments.length) ||
        warned('environments-not-checked'),
    ],
    ['no-freshness', !freshness],
    [
      'inventory-partial',
      freshness?.coverage === 'partial' || warned('partial'),
    ],
    ['products-partial', report?.apiProducts?.coverage === 'partial'],
    [
      'products-not-compared',
      Boolean(report?.warnings?.includes('api-products-not-compared')),
    ],
    ['collector-off', warned('collector-off')],
    [
      'inventory-not-current',
      warned('last-run-failed', 'outdated', 'environments-stale'),
    ],
  ];
  return conditions.filter(([, holds]) => holds).map(([reason]) => reason);
}

type Differences = { deviations: number; unknown: number };

/** Why the findings in question forbid "all clear": those of the scope, then those it shares. */
export function findingReasons(
  own: Differences,
  shared?: Differences,
): DriftReason[] {
  const conditions: Array<[DriftReason, boolean]> = [
    ['deviations', own.deviations > 0],
    ['unknown-items', own.unknown > 0],
    ['shared-deviations', Boolean(shared?.deviations)],
    ['shared-unknown-items', Boolean(shared?.unknown)],
  ];
  return conditions.filter(([, holds]) => holds).map(([reason]) => reason);
}

const placements = new WeakMap<object, WeakMap<DriftReport, PlacedFindings>>();

/** `placeFindings`, once for a report and a view: a view holds the claims it was built with. */
export function placedFor(
  report: DriftReport,
  view: Parameters<typeof placeFindings>[1],
  claims?: Parameters<typeof placeFindings>[2],
): PlacedFindings {
  let ofView = placements.get(view);
  if (!ofView) {
    ofView = new WeakMap();
    placements.set(view, ofView);
  }
  let placed = ofView.get(report);
  if (!placed) {
    placed = placeFindings(report.findings, view, claims);
    ofView.set(report, placed);
  }
  return placed;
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

export interface PlacedFindings {
  /** By lowercased id, in the order of the ids. */
  spaces: Map<
    string,
    { proxies: Set<string>; own: DriftFinding[]; shared: DriftFinding[] }
  >;
  /** What no Space holds: its proxies are in none, or nothing tells who would use it. */
  outside: DriftFinding[];
}

/**
 * Where each finding belongs. Proxies are placed by the resolver of the Spaces over every name that is observed or
 * has a finding, so that a declared proxy that does not exist is in the Space its rule
 * names; one claimed by several is in each. Shared, in a Space: the shared flows its revisions name and every
 * missing one, and the environment and organisation resources.
 */
export function placeFindings(
  findings: readonly DriftFinding[],
  view: Pick<OrganizationView, 'document' | 'proxyRows' | 'spaces'>,
  claims: Parameters<typeof resolveSpaces>[2] = [],
): PlacedFindings {
  const names = new Set([
    ...view.proxyRows.keys(),
    ...findings.flatMap(f => proxyOfFinding(f) ?? []),
  ]);
  const resolution = resolveSpaces(view.document, [...names], claims);
  const proxies = new Map<string, Set<string>>(
    [...view.spaces.keys()].map(id => [id, new Set<string>()]),
  );
  const add = (space: string, name: string) => {
    const id = key(space);
    proxies.set(id, (proxies.get(id) ?? new Set()).add(name));
  };
  for (const s of resolution.bySpace) {
    for (const p of s.proxies) add(s.id, p.name);
  }
  for (const c of resolution.conflicts) {
    for (const s of c.spaces) add(s, c.proxy);
  }
  const held = new Set<DriftFinding>();
  const spaces: PlacedFindings['spaces'] = new Map();
  for (const id of [...proxies.keys()].sort()) {
    const flows = new Set(
      (view.spaces.get(id)?.rows ?? [])
        .filter(r => r.kind === 'sharedFlow')
        .map(r => r.name),
    );
    const own: DriftFinding[] = [];
    const shared: DriftFinding[] = [];
    for (const finding of findings) {
      const proxy = proxyOfFinding(finding);
      if (proxy !== undefined) {
        if (proxies.get(id)!.has(proxy)) own.push(finding);
      } else if (
        finding.resourceType !== 'sharedFlow' ||
        flows.has(finding.name) ||
        finding.kind === 'missing'
      ) {
        shared.push(finding);
      }
    }
    for (const f of [...own, ...shared]) held.add(f);
    spaces.set(id, { proxies: proxies.get(id)!, own, shared });
  }
  return { spaces, outside: findings.filter(f => !held.has(f)) };
}

/** Stable: the order given is kept within a kind. */
export const deviationsFirst = (findings: readonly DriftFinding[]) =>
  [...findings].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);

export const countsOf = (findings: readonly DriftFinding[]) =>
  countDriftFindings(findings);
