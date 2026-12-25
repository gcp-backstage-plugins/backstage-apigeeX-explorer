import type { AnnotationSpaceClaim, SpacesResolution } from './spaces';

// What the catalog annotations may change, once each proxy has its place (ADR 0005). Teams write them: a claim about
// a proxy counts only as far as the resolution supports it. Pure: no I/O, no clock, no logging, a deterministic output.

/**
 * A lifecycle exception an entity asks for. It is a claim: only {@link checkAnnotationClaims} says whether it counts.
 *
 * @public
 */
export interface LifecycleExceptionClaim {
  proxy: string;
  exception: string;
  /** Entity reference. */
  origin: string;
  /** Space of the entity (its annotated System); absent when it has none. */
  space?: string;
}

/** A claim that does not count. @public */
export interface IgnoredException {
  proxy: string;
  entity: string;
  /**
   * `not-accepted`: exceptions set by annotation are off (`apigeeExplorer.annotations.lifecycleExceptions`).
   * `outside-space`: the proxy is not placed in the Space of the entity. `conflicting`: two classes in that Space.
   */
  reason: 'not-accepted' | 'outside-space' | 'conflicting';
  /** The entity whose class differs. */
  other?: string;
}

/** An annotation that disagrees with where `spaces.json` places a proxy. @public */
export interface OverriddenClaim {
  proxy: string;
  space: string;
  claimedSpaces: string[];
  entities: string[];
}

/** A proxy an annotation puts in a Space that `spaces.json` declares. @public */
export interface JoinedSpace {
  proxy: string;
  space: string;
  entities: string[];
}

/** Result of {@link checkAnnotationClaims}. @public */
export interface AnnotationClaimsReport {
  /** The exceptions that count, by proxy. */
  lifecycleExceptions: Array<{
    proxy: string;
    exception: string;
    origin: string;
  }>;
  ignoredExceptions: IgnoredException[];
  overridden: OverriddenClaim[];
  joined: JoinedSpace[];
}

const byText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};
const unique = (values: string[]) => [...new Set(values)].sort(byText);

/** Options of {@link checkAnnotationClaims}. @public */
export interface AnnotationClaimsOptions {
  /** `apigeeExplorer.annotations.lifecycleExceptions`. Off unless `true`. */
  lifecycleExceptions?: boolean;
}

/** Adds to the list of `key`, in place: many claims may share one key. */
function addTo<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * `resolution` is what `resolveSpaces` gave for `annotations`. No lifecycle exception applies unless the option says
 * so. Then one counts only for a proxy placed in the Space of the entity that asks; two different ones there give
 * none. A proxy in a conflict between Spaces, or in none, gets no exception. The work grows with the number of claims.
 *
 * @public
 */
export function checkAnnotationClaims(
  resolution: Pick<SpacesResolution, 'bySpace'>,
  annotations: readonly AnnotationSpaceClaim[],
  exceptionClaims: readonly LifecycleExceptionClaim[],
  options: AnnotationClaimsOptions = {},
): AnnotationClaimsReport {
  const placed = new Map(
    resolution.bySpace.flatMap(space =>
      space.proxies.map(p => [p.name, { space, placement: p }] as const),
    ),
  );

  const ignoredExceptions: IgnoredException[] = [];
  const kept = new Map<string, LifecycleExceptionClaim[]>();
  for (const claim of [...exceptionClaims].sort(
    (a, b) => byText(a.origin, b.origin) || byText(a.proxy, b.proxy),
  )) {
    if (options.lifecycleExceptions !== true) {
      ignoredExceptions.push({
        proxy: claim.proxy,
        entity: claim.origin,
        reason: 'not-accepted',
      });
      continue;
    }
    const at = placed.get(claim.proxy)?.space.id;
    if (claim.space?.toLowerCase() !== at?.toLowerCase() || at === undefined) {
      ignoredExceptions.push({
        proxy: claim.proxy,
        entity: claim.origin,
        reason: 'outside-space',
      });
      continue;
    }
    addTo(kept, claim.proxy, claim);
  }
  const lifecycleExceptions: AnnotationClaimsReport['lifecycleExceptions'] = [];
  for (const proxy of [...kept.keys()].sort(byText)) {
    const [first, ...others] = kept.get(proxy)!;
    const different = others.find(c => c.exception !== first.exception);
    if (different) {
      // An exception only makes a verdict less severe: in doubt, none.
      ignoredExceptions.push({
        proxy,
        entity: different.origin,
        reason: 'conflicting',
        other: first.origin,
      });
      continue;
    }
    lifecycleExceptions.push({
      proxy,
      exception: first.exception,
      origin: first.origin,
    });
  }

  const claims = new Map<string, AnnotationSpaceClaim[]>();
  for (const claim of annotations) {
    for (const proxy of claim.proxies) {
      addTo(claims, proxy, claim);
    }
  }
  const overridden: OverriddenClaim[] = [];
  const joined: JoinedSpace[] = [];
  for (const [proxy, { space, placement }] of [...placed].sort(([a], [b]) =>
    byText(a, b),
  )) {
    if (placement.source === 'annotation') {
      if (space.declared) {
        joined.push({
          proxy,
          space: space.id,
          entities: [...(placement.entities ?? [])],
        });
      }
      continue;
    }
    const others = (claims.get(proxy) ?? []).filter(
      c => c.space.toLowerCase() !== space.id.toLowerCase(),
    );
    if (others.length) {
      overridden.push({
        proxy,
        space: space.id,
        claimedSpaces: unique(others.map(c => c.space)),
        entities: unique(others.flatMap(c => c.origin ?? [])),
      });
    }
  }

  return { lifecycleExceptions, ignoredExceptions, overridden, joined };
}
