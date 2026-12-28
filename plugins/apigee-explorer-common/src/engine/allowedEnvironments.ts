import type { SpacesDocument } from '../contracts';
import type { ObservedSnapshot, SnapshotCoverage } from '../model';
import { environmentsNotChecked } from './environments';
import type { SpacesResolution } from './spaces';

// The environments a Space may deploy in (`allowedEnvironments` of `spaces.json`, ADR 0004 section 8). An additional
// finding, apart from drift: `drift.policy` and `computeDrift` are unchanged. Pure: no I/O, no clock, no logging, a
// deterministic output order.

/**
 * One proxy deployed in an environment its Space does not allow.
 *
 * @public
 */
export interface EnvironmentRestrictionFinding {
  proxy: string;
  /** Id of the Space that holds the proxy. */
  space: string;
  environment: string;
  /** Revisions deployed there, sorted as text. */
  revisions: string[];
  /** The list of the Space, as declared. */
  allowedEnvironments: string[];
}

/**
 * An allowed environment the organisation does not have: most likely a typo, which would report every deployment of
 * the environment meant.
 *
 * @public
 */
export interface EnvironmentRestrictionWarning {
  code: 'unknown-environment';
  space: string;
  /** JSON pointer of the name in `spaces.json`; the name itself is not quoted. */
  path: string;
}

/**
 * Result of {@link checkAllowedEnvironments}.
 *
 * @public
 */
export interface EnvironmentRestrictionReport {
  /** Sorted by proxy, then environment. */
  findings: EnvironmentRestrictionFinding[];
  /** Sorted by Space, then position in the document. */
  warnings: EnvironmentRestrictionWarning[];
  /**
   * Environments that exist and that the snapshot did not read (not configured, or gone): a deployment there gives no
   * finding, so they are "not checked", never "all clear". Sorted.
   */
  notCheckedEnvironments: string[];
  /**
   * `partial` when the snapshot is partial or `notCheckedEnvironments` is not empty: the absence of a finding then
   * proves nothing.
   */
  coverage: SnapshotCoverage;
}

const byText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

/**
 * One finding per proxy and environment outside the `allowedEnvironments` of the proxy's Space. A Space without the
 * list has no restriction. A proxy in a conflict between Spaces, or in none, is in no `bySpace` entry and is not
 * evaluated: the conflict is what is shown. Environment names are compared exactly.
 *
 * `resolution` is what `resolveSpaces` gave for the same document. `knownEnvironments` are all the environments of the
 * organisation, not only those the plugin is configured to show.
 *
 * @public
 */
export function checkAllowedEnvironments(
  spaces: SpacesDocument,
  resolution: Pick<SpacesResolution, 'bySpace'>,
  observed: ObservedSnapshot,
  options: { knownEnvironments: readonly string[] },
): EnvironmentRestrictionReport {
  const known = new Set(options.knownEnvironments);
  const restricted = new Map<string, string[]>();
  const warnings: Array<EnvironmentRestrictionWarning & { at: number[] }> = [];
  spaces.spaces.forEach((space, s) => {
    const allowed = space.allowedEnvironments;
    if (!allowed) return;
    restricted.set(space.id.toLowerCase(), allowed);
    allowed.forEach((name, i) => {
      if (known.has(name)) return;
      warnings.push({
        code: 'unknown-environment',
        space: space.id,
        path: `/spaces/${s}/allowedEnvironments/${i}`,
        at: [s, i],
      });
    });
  });

  const deployed = new Map<string, Map<string, Set<string>>>();
  for (const d of observed.deployments) {
    if (d.kind !== 'proxy') continue;
    let environments = deployed.get(d.name);
    if (!environments) deployed.set(d.name, (environments = new Map()));
    let revisions = environments.get(d.environment);
    if (!revisions) environments.set(d.environment, (revisions = new Set()));
    revisions.add(d.revision);
  }

  const findings: EnvironmentRestrictionFinding[] = [];
  for (const space of resolution.bySpace) {
    const allowed = restricted.get(space.id.toLowerCase());
    if (!allowed) continue;
    for (const { name } of space.proxies) {
      for (const [environment, revisions] of deployed.get(name) ?? []) {
        if (allowed.includes(environment)) continue;
        findings.push({
          proxy: name,
          space: space.id,
          environment,
          revisions: [...revisions].sort(byText),
          allowedEnvironments: [...allowed],
        });
      }
    }
  }

  const notCheckedEnvironments = environmentsNotChecked(observed, known);
  return {
    findings: findings.sort(
      (a, b) =>
        byText(a.proxy, b.proxy) || byText(a.environment, b.environment),
    ),
    warnings: warnings
      .sort(
        (a, b) =>
          byText(a.space.toLowerCase(), b.space.toLowerCase()) ||
          a.at[0] - b.at[0] ||
          a.at[1] - b.at[1],
      )
      .map(({ at, ...warning }) => warning),
    notCheckedEnvironments,
    coverage: notCheckedEnvironments.length ? 'partial' : observed.coverage,
  };
}
