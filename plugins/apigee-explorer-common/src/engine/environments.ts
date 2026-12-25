import type { ObservedSnapshot } from '../model';

/**
 * The environments that are known and that the snapshot did not read: those it says it did not check, those its
 * deployments name and those of `named` (the organisation's list, the desired state, the columns of a view), less
 * those it read. Nothing may be concluded about them: every result that relies on observed environments lists them.
 * Sorted by code point.
 */
export function environmentsNotChecked(
  observed: Pick<
    ObservedSnapshot,
    'environments' | 'deployments' | 'notCheckedEnvironments'
  >,
  named: Iterable<string> = [],
): string[] {
  const read = new Set(observed.environments.map(e => e.environment));
  const known = new Set([
    ...named,
    ...(observed.notCheckedEnvironments ?? []),
    ...observed.deployments.map(d => d.environment),
  ]);
  return [...known].filter(name => !read.has(name)).sort();
}
