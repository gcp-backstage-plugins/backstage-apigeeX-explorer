import {
  compileNamePattern,
  CompiledNamePattern,
  ContractIssue,
  matchesNamePattern,
  SpacesDocument,
} from '../contracts';

// Spaces resolver (ADR 0004 section 3, ADR 0005 section 1). Pure: no I/O, no clock, deterministic output order
// (every list is sorted by UTF-16 code unit, never by locale, and does not depend on the order of the inputs).
//
// The model is a stack of claim layers. A layer says, for each proxy, which Spaces it claims it for. The first
// layer with a claim on a proxy decides; two different Spaces in that layer are a conflict (assigned to neither,
// and a lower layer does not break the tie). Layers today, highest first: the explicit names of `spaces.json`, its
// patterns, the catalog annotations. A further source (native Apigee Spaces, LOT-040) is one more layer built by
// its own function and passed to `resolveSpaceLayers`: nothing else changes.

/**
 * Kind of source of a claim, and so of a placement: an explicit `name` or a `pattern` of `spaces.json`, a catalog
 * `annotation`. The native Apigee Spaces source (LOT-040) adds `'native'`.
 *
 * @public
 */
export type SpaceClaimSource = 'name' | 'pattern' | 'annotation';

/** One reason a source gives to put a proxy in a Space. @public */
export interface SpaceClaim {
  /** Space id as the source spells it (the resolver compares ids case-insensitively, as catalog names are). */
  space: string;
  source: SpaceClaimSource;
  /** What produced the claim: the pattern, or the entity reference of the annotation, when known. */
  detail?: string;
}

/** The claims of one source over an inventory, by proxy name. @public */
export interface SpaceClaimLayer {
  /** Kind of source, as in {@link SpaceClaim.source}; also the `source` of a placement and the `layer` of a conflict decided here. */
  id: SpaceClaimSource;
  claims: ReadonlyMap<string, readonly SpaceClaim[]>;
}

/** A proxy placed in a Space, and which source decided it. @public */
export interface SpacePlacement {
  readonly name: string;
  readonly source: SpaceClaimSource;
  /** For an `annotation`: the entities that claim it, when known. */
  readonly entities?: readonly string[];
}

/** A Space as the resolver returns it. @public */
export interface ResolvedSpace {
  /** The id of `spaces.json`, or, for a Space known only from another source, the lowercased id. */
  id: string;
  /** False for a Space that no `spaces.json` entry declares (annotation-only adoption). */
  declared: boolean;
  /** Proxies placed in this Space, sorted by name, each with the source that placed it. */
  proxies: readonly SpacePlacement[];
}

/** A proxy claimed by two or more Spaces by the deciding layer: assigned to none. @public */
export interface SpaceConflict {
  proxy: string;
  /** The Space ids in conflict, sorted. */
  spaces: string[];
  /** The layer that decided (the highest with a claim on this proxy). */
  layer: SpaceClaimSource;
  claims: SpaceClaim[];
}

/** A finding that does not stop the resolution. @public */
export interface SpaceWarning {
  code: 'pattern-matches-nothing';
  space: string;
  /**
   * JSON pointer of the pattern in `spaces.json`, e.g. `/spaces/0/proxyPatterns/1` (the pattern itself is not
   * quoted, as in the errors of the readers). It points into the document, so it follows the order of the input.
   */
  path: string;
}

/** Result of the resolver. @public */
export interface SpacesResolution {
  /** Every declared Space (even empty: it still gets a tab) and every Space that holds a proxy, sorted by id. */
  bySpace: ResolvedSpace[];
  /** Proxies no source claims, sorted. */
  unassigned: string[];
  /** Proxies claimed by two Spaces or more, sorted by proxy name. */
  conflicts: SpaceConflict[];
  warnings: SpaceWarning[];
}

/**
 * The Spaces a catalog entity puts proxies in (ADR 0005 section 2): the backend flattens the annotations of the
 * catalog into this, so that the resolver stays free of catalog types.
 *
 * @public
 */
export interface AnnotationSpaceClaim {
  /** Value of the annotation `apigee.googleapis.com/space` of the System. */
  space: string;
  /** Proxy names the System and its entities declare. */
  proxies: readonly string[];
  /** Entity reference the claim comes from, for the explanation of a conflict. */
  origin?: string;
}

/** A pattern of `spaces.json` that the pattern syntax refuses (a document that did not go through `parseSpaces`). @public */
export class InvalidSpacePatternError extends Error {
  readonly issues: ContractIssue[];

  constructor(issues: ContractIssue[]) {
    super(
      `invalid proxy pattern at ${issues.map(i => i.path).join(', ')}: ${
        issues[0].message
      }`,
    );
    this.name = 'InvalidSpacePatternError';
    this.issues = issues;
  }
}

const key = (id: string) => id.toLowerCase();
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function addClaim(
  claims: Map<string, SpaceClaim[]>,
  proxy: string,
  claim: SpaceClaim,
) {
  const list = claims.get(proxy);
  if (list) list.push(claim);
  else claims.set(proxy, [claim]);
}

function compilePatterns(spaces: SpacesDocument['spaces']) {
  const issues: ContractIssue[] = [];
  const compiled: Array<{
    space: string;
    pattern: CompiledNamePattern;
    path: string;
  }> = [];
  spaces.forEach((space, spaceIndex) => {
    (space.proxyPatterns ?? []).forEach((source, patternIndex) => {
      const result = compileNamePattern(source);
      const path = `/spaces/${spaceIndex}/proxyPatterns/${patternIndex}`;
      if (result.ok) {
        compiled.push({ space: space.id, pattern: result.pattern, path });
      } else {
        issues.push({ path, message: result.message });
      }
    });
  });
  if (issues.length > 0) throw new InvalidSpacePatternError(issues);
  return compiled;
}

/**
 * The two layers of `spaces.json` over an inventory, and the patterns that matched nothing. Throws
 * {@link InvalidSpacePatternError} for a pattern the syntax refuses.
 *
 * @public
 */
export function buildSpacesDocumentLayers(
  spaces: SpacesDocument,
  proxyNames: readonly string[],
): {
  names: SpaceClaimLayer;
  patterns: SpaceClaimLayer;
  warnings: SpaceWarning[];
} {
  const compiled = compilePatterns(spaces.spaces);

  const inventory = new Set(proxyNames);
  const names = new Map<string, SpaceClaim[]>();
  for (const space of spaces.spaces) {
    for (const proxy of space.proxies ?? []) {
      if (inventory.has(proxy.name)) {
        addClaim(names, proxy.name, { space: space.id, source: 'name' });
      }
    }
  }

  const patterns = new Map<string, SpaceClaim[]>();
  const hits = new Map<CompiledNamePattern, number>();
  for (const { space, pattern } of compiled) {
    let count = 0;
    for (const proxy of inventory) {
      if (matchesNamePattern(pattern, proxy)) {
        count++;
        addClaim(patterns, proxy, {
          space,
          source: 'pattern',
          detail: pattern.source,
        });
      }
    }
    hits.set(pattern, count);
  }
  const warnings: SpaceWarning[] = compiled
    .filter(({ pattern }) => hits.get(pattern) === 0)
    .map(({ space, path }) => ({
      code: 'pattern-matches-nothing' as const,
      space,
      path,
    }));

  return {
    names: { id: 'name', claims: names },
    patterns: { id: 'pattern', claims: patterns },
    warnings,
  };
}

/** The layer of catalog annotations over an inventory. @public */
export function buildAnnotationLayer(
  annotations: readonly AnnotationSpaceClaim[],
  proxyNames: readonly string[],
): SpaceClaimLayer {
  const inventory = new Set(proxyNames);
  const claims = new Map<string, SpaceClaim[]>();
  for (const annotation of annotations) {
    for (const proxy of annotation.proxies) {
      if (!inventory.has(proxy)) continue;
      addClaim(claims, proxy, {
        space: annotation.space,
        source: 'annotation',
        ...(annotation.origin !== undefined
          ? { detail: annotation.origin }
          : {}),
      });
    }
  }
  return { id: 'annotation', claims };
}

// Total order, so that the output never depends on the order of the inputs: ids that differ only in case are
// told apart by their raw spelling, then by the source, then by what produced the claim.
function claimOrder(a: SpaceClaim, b: SpaceClaim) {
  return (
    byCodeUnit(key(a.space), key(b.space)) ||
    byCodeUnit(a.space, b.space) ||
    byCodeUnit(a.source, b.source) ||
    detailOrder(a.detail, b.detail)
  );
}

// An absent detail sorts before an empty one: `undefined ?? ''` would make them equal and leave the order to the input.
function detailOrder(a: string | undefined, b: string | undefined): number {
  if (a === undefined || b === undefined) {
    return Number(a !== undefined) - Number(b !== undefined);
  }
  return byCodeUnit(a, b);
}

type SpaceUnderConstruction = Omit<ResolvedSpace, 'proxies'> & {
  proxies: SpacePlacement[];
};

/**
 * The precedence engine, source-agnostic: places each proxy of the inventory with the first layer (highest first)
 * that claims it. `declared` are the Space ids that exist whether or not they hold a proxy.
 *
 * @public
 */
export function resolveSpaceLayers(
  proxyNames: readonly string[],
  layers: readonly SpaceClaimLayer[],
  declared: readonly string[],
): Omit<SpacesResolution, 'warnings'> {
  const spaces = new Map<string, SpaceUnderConstruction>();
  for (const id of declared) {
    if (!spaces.has(key(id))) {
      spaces.set(key(id), { id, declared: true, proxies: [] });
    }
  }

  const unassigned: string[] = [];
  const conflicts: SpaceConflict[] = [];

  for (const proxy of [...new Set(proxyNames)].sort(byCodeUnit)) {
    const layer = layers.find(l => (l.claims.get(proxy)?.length ?? 0) > 0);
    if (!layer) {
      unassigned.push(proxy);
      continue;
    }
    const claims = [...(layer.claims.get(proxy) as readonly SpaceClaim[])].sort(
      claimOrder,
    );
    const ids = [...new Set(claims.map(c => key(c.space)))].sort(byCodeUnit);
    if (ids.length > 1) {
      conflicts.push({
        proxy,
        spaces: ids.map(id => spaces.get(id)?.id ?? id),
        layer: layer.id,
        claims: claims.map(c => ({ ...c })),
      });
      continue;
    }
    const space: SpaceUnderConstruction = spaces.get(ids[0]) ?? {
      id: ids[0], // known only from a source: lowercased, the same whatever the order of the inputs
      declared: false,
      proxies: [],
    };
    const entities =
      layer.id === 'annotation'
        ? [...new Set(claims.flatMap(c => c.detail ?? []))].sort(byCodeUnit)
        : [];
    space.proxies.push({
      name: proxy,
      source: layer.id,
      ...(entities.length ? { entities } : {}),
    });
    spaces.set(ids[0], space);
  }

  return {
    bySpace: [...spaces.entries()]
      .sort(([a], [b]) => byCodeUnit(a, b))
      .map(([, space]) => space),
    unassigned,
    conflicts,
  };
}

/**
 * Resolves each proxy of the inventory to its Space, `unassigned`, or a conflict (ADR 0004 section 3).
 * Precedence, per proxy: explicit names of `spaces.json`, then its patterns, then the catalog annotations. A proxy
 * claimed by two Spaces at the deciding level is a conflict and is assigned to neither. A pattern that matches no
 * proxy is a warning. Throws {@link InvalidSpacePatternError} for a pattern that `parseSpaces` would have refused.
 *
 * @public
 */
export function resolveSpaces(
  spaces: SpacesDocument,
  proxyNames: readonly string[],
  annotations: readonly AnnotationSpaceClaim[] = [],
): SpacesResolution {
  const { names, patterns, warnings } = buildSpacesDocumentLayers(
    spaces,
    proxyNames,
  );
  const resolution = resolveSpaceLayers(
    proxyNames,
    [names, patterns, buildAnnotationLayer(annotations, proxyNames)],
    spaces.spaces.map(s => s.id),
  );
  return {
    ...resolution,
    warnings: warnings.sort(
      (a, b) =>
        byCodeUnit(key(a.space), key(b.space)) || byCodeUnit(a.path, b.path),
    ),
  };
}
