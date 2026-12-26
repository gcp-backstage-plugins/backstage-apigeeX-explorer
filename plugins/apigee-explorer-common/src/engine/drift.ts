import {
  DESIRED_STATE_COMPARED_RESOURCES,
  FLOW_HOOK_POINTS,
  type DesiredStateDocument,
  type DesiredStateResourceType,
} from '../contracts';
import type { DriftExclusion } from '../config';
import type { ObservedSnapshot, SnapshotCoverage } from '../model';
import { environmentsNotChecked } from './environments';

// The drift engine of ADR 0004 section 5, under the operator's standing decision `drift.policy`: Apigee X is the truth
// of what runs, the desired state is compared to it, and the slightest gap on a declared attribute is a deviation.
// Pure: no I/O, no clock (`now` is an argument), no logging, a deterministic output order. It imports only types and
// the single list of compared attributes shared with the desired-state contract.

/**
 * Verdict on one resource of one environment (ADR 0004 section 5). The first three are deviations.
 *
 * @public
 */
export type DriftFindingKind =
  | 'missing'
  | 'unmanaged'
  | 'changed'
  | 'in-sync'
  | 'excluded'
  | 'unknown';

/**
 * Report-level deviation: a gap of the pipeline that makes comparison impossible or incomplete. It is itself a
 * deviation (ADR 0004 section 5).
 *
 * @public
 */
export type DriftReportDeviation =
  | 'desired-state-stale'
  | 'desired-state-invalid'
  | 'desired-state-absent'
  | 'inventory-incomplete';

/**
 * A gap that is not a deviation: `api-products-not-compared`, the document declares API products and the comparison is
 * switched off.
 *
 * @public
 */
export type DriftReportWarning = 'api-products-not-compared';

/**
 * The desired state as the caller found it: a document that passed the contract reader, one that did not, or none
 * although drift is configured. "Drift is not configured" is not a case: the caller does not run the engine.
 *
 * @public
 */
export type DriftDesiredState =
  | { status: 'loaded'; document: DesiredStateDocument }
  | { status: 'invalid' }
  | { status: 'absent' };

/**
 * Arguments of {@link computeDrift} besides the two states.
 *
 * @public
 */
export interface DriftOptions {
  /** The evaluation instant: a `Date` or an RFC 3339 string. The engine never reads the clock. */
  now: Date | string;
  /** Hours after which the desired state is stale (`apigeeExplorer.drift.maxDesiredAgeHours`). */
  maxDesiredAgeHours: number;
  /** `apigeeExplorer.drift.exclusions[]`, the only way to silence an item. Defaults to none. */
  exclusions?: readonly DriftExclusion[];
  /**
   * `apigeeExplorer.drift.compareApiProducts`. Off by default: API products are then neither compared nor reported
   * (decision `drift.api-products`).
   */
  compareApiProducts?: boolean;
}

/**
 * One compared attribute that differs. `actual` is `undefined` when Apigee does not report the attribute: an absent
 * value is never taken for a default.
 *
 * @public
 */
export interface DriftAttributeChange {
  /** Dotted path from {@link DESIRED_STATE_COMPARED_RESOURCES}, for example `tls.commonName.value`. */
  attribute: string;
  expected: unknown;
  actual: unknown;
  /** Set when the two values differ only in case and/or surrounding whitespace. */
  hint?: string;
}

/**
 * The finding on one resource of one environment (or on one organisation-scope key value map, `environment: null`).
 *
 * @public
 */
export interface DriftFinding {
  kind: DriftFindingKind;
  resourceType: DesiredStateResourceType;
  environment: string | null;
  /** Identity: the name, or the hook point; a proxy-scope key value map is `<proxy>/<map>`. */
  name: string;
  /** Key value maps only. */
  scope?: 'organization' | 'environment' | 'proxy';
  /** One entry per differing attribute (`changed` only), in the order of the compared list. */
  attributes: DriftAttributeChange[];
  /**
   * Compared attributes the document does not declare for this item: not managed, not a deviation, shown for
   * information. Filled for items present on both sides.
   */
  notDeclared: string[];
  /**
   * API products only, when the observed product has operation groups: they bind proxies too and are not compared, so
   * `in-sync` says nothing about them.
   */
  notCompared?: Array<'operationGroups'>;
  /**
   * Declared attributes Apigee does not report, so they could not be compared (the service account of a deployment).
   * Absent when there is none. Without another difference the finding is `unknown`, never `in-sync`.
   */
  unobserved?: string[];
  /**
   * `excluded`: the reason of the exclusion. `unknown`: the report-level cause (`desired-state-stale`,
   * `desired-state-invalid`, `desired-state-absent` or `inventory-incomplete`), or `attribute-not-observed`.
   */
  reason?: string;
  /** `missing` and `unmanaged` only: the item differs only in case or whitespace from one on the other side. */
  hint?: string;
  /** The `sourceUrl` the document gives for a declared proxy ("IaC source" action link). */
  sourceUrl?: string;
}

/**
 * Counts of a set of findings. `deviations` = `missing` + `unmanaged` + `changed`; `notDeclared` is not counted.
 *
 * @public
 */
export interface DriftCounts {
  missing: number;
  unmanaged: number;
  changed: number;
  inSync: number;
  excluded: number;
  unknown: number;
  deviations: number;
}

/**
 * What the report says about the desired state, for display. `coverage` and `source` are the export's own metadata:
 * displayed, never used to suppress a finding.
 *
 * @public
 */
export interface DriftDesiredStateInfo {
  /** `loaded` (fresh), `stale`, `invalid` or `absent`. */
  status: 'loaded' | 'stale' | 'invalid' | 'absent';
  generatedAt?: string;
  /** Age at `now`, in hours (never negative: a date within the skew allowance counts as 0). */
  ageHours?: number;
  /** `invalid` only, when the engine itself found the document unusable. */
  reason?: 'unreadable-generated-at' | 'generated-at-in-future';
  generator?: string;
  organization?: string;
  source?: { repository?: string; revision?: string };
  coverage?: { environments?: string[]; resourceTypes?: string[] };
}

/**
 * Result of {@link computeDrift}.
 *
 * @public
 */
export interface DriftReport {
  /** One finding per item, ordered by environment, resource kind, scope and name. */
  findings: DriftFinding[];
  /** Report-level deviations, the staleness, invalidity or absence first. */
  deviations: DriftReportDeviation[];
  /** Absent when there is none. */
  warnings?: DriftReportWarning[];
  /** Present only when API products are compared: whether the list read from Apigee was whole. */
  apiProducts?: { coverage: SnapshotCoverage };
  /**
   * Environments that are known (declared, deployed in, or said so by the snapshot) and that the snapshot did not
   * read: nothing of them is compared, so no finding about them is not "no drift". Sorted. A declared one also gives
   * the deviation `inventory-incomplete`; one that is only known is not a deviation.
   */
  notCheckedEnvironments: string[];
  /** Exclusions that matched no item: visible, not fatal, not a deviation. */
  unusedExclusions: DriftExclusion[];
  desiredState: DriftDesiredStateInfo;
  counts: {
    /** Deviations of the findings plus the report-level ones. */
    deviations: number;
    /** Deviations of the findings only. */
    findingDeviations: number;
    byKind: DriftCounts;
    /** Per environment of the findings, in report order; `null` is the organisation scope. */
    byEnvironment: Array<{ environment: string | null; counts: DriftCounts }>;
  };
}

type Json = unknown;
type Scope = NonNullable<DriftFinding['scope']>;

interface Item {
  resourceType: DesiredStateResourceType;
  environment: string | null;
  scope?: Scope;
  name: string;
  /** What is compared: the observed resource as a plain object, or the declared one. */
  value: Record<string, Json>;
  sourceUrl?: string;
}

const HOUR_MS = 3_600_000;

const MAY_BE_INVISIBLE =
  'it may only be invisible to the identity of the plugin (a product of a Space it may not list): check that its role is granted at organization level';

/**
 * Attributes whose absence from a response proves nothing: the reference does not say that a listing fills them, so a
 * declared value is then unknown rather than changed.
 */
const UNKNOWN_WHEN_NOT_OBSERVED: ReadonlySet<string> = new Set([
  'serviceAccount',
]);

/**
 * How far ahead of the plugin's clock a document's `generatedAt` may lie before the document is invalid
 * (`desired-state-invalid`, reason `generated-at-in-future`): five minutes, for the clocks of the CI runner that exports
 * it and of the backend. Within it the age is taken as 0. A fixed constant, not a configuration key (ADR 0004
 * amendment, LOT-018).
 *
 * @public
 */
export const GENERATED_AT_FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * How old a desired state is at `nowMs`, and whether that is usable: the one rule the engine and the loader share
 * (ADR 0004, amendment LOT-018).
 *
 * @public
 */
export function desiredStateAge(
  generatedAt: string,
  nowMs: number,
  maxAgeHours: number,
):
  | { status: 'loaded' | 'stale'; ageHours: number }
  | {
      status: 'invalid';
      reason: 'unreadable-generated-at' | 'generated-at-in-future';
    } {
  const generated = Date.parse(generatedAt);
  if (Number.isNaN(generated)) {
    return { status: 'invalid', reason: 'unreadable-generated-at' };
  }
  if (generated - nowMs > GENERATED_AT_FUTURE_SKEW_MS) {
    return { status: 'invalid', reason: 'generated-at-in-future' };
  }
  // Within the allowance a date ahead of `now` counts as generated now.
  const ageMs = Math.max(0, nowMs - generated);
  return {
    status: ageMs > maxAgeHours * HOUR_MS ? 'stale' : 'loaded',
    ageHours: ageMs / HOUR_MS,
  };
}
const TYPES = Object.keys(
  DESIRED_STATE_COMPARED_RESOURCES,
) as DesiredStateResourceType[];
const SCOPE_ORDER: Record<Scope, number> = {
  environment: 0,
  proxy: 1,
  organization: 2,
};

/** The four hook points in the order of the platform (the order of {@link FLOW_HOOK_POINTS}), not alphabetical. */
const hookRank = (f: DriftFinding): number =>
  f.resourceType === 'flowHook'
    ? (FLOW_HOOK_POINTS as readonly string[]).indexOf(f.name)
    : 0;

const keyOf = (
  resourceType: string,
  environment: string | null,
  scope: string | undefined,
  name: string,
) => JSON.stringify([resourceType, scope ?? '', environment, name]);

const itemKey = (i: Item) =>
  keyOf(i.resourceType, i.environment, i.scope, i.name);

/** Code-point order: independent of the locale of the host. */
const byCodePoint = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

function valueAt(value: Json, path: string): Json {
  let at: Json = value;
  for (const part of path.split('.')) {
    if (typeof at !== 'object' || at === null) return undefined;
    // read only, nothing is assigned; the path is from DESIRED_STATE_COMPARED_RESOURCES
    // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
    at = (at as Record<string, Json>)[part];
  }
  return at;
}

/** Exact equality: no coercion, lists element by element, order included (what ignores order is sorted before). */
function same(a: Json, b: Json): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => same(x, b[i]))
    );
  }
  return a === b;
}

// TODO(#83): replace with the shared name-pattern matcher of `contracts/namePattern.ts` (`compileNamePattern`,
// `matchesNamePattern`) once PR #83 is merged; the syntax of an exclusion pattern is then validated by the config
// reader too (follow-up issue linked in PR #84).
/** `*` matches any run of characters, including none; every other character is literal; the whole name must match. */
function matchesPattern(pattern: string, name: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === name;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!name.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = name.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return name.length - last.length >= at && name.endsWith(last);
}

function excludes(x: DriftExclusion, item: Item): boolean {
  if (x.resourceType !== item.resourceType) return false;
  if (x.environment !== undefined && x.environment !== item.environment)
    return false;
  if (x.name !== undefined) return x.name === item.name;
  return x.pattern !== undefined && matchesPattern(x.pattern, item.name);
}

/** The environments where each proxy is deployed. */
function proxyEnvironments(o: ObservedSnapshot): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const d of o.deployments) {
    if (d.kind !== 'proxy') continue;
    const set = out.get(d.name) ?? new Set<string>();
    set.add(d.environment);
    out.set(d.name, set);
  }
  return out;
}

/** The observed items, from the snapshot alone. */
function observedItems(o: ObservedSnapshot, products: boolean): Item[] {
  const items: Item[] = [];
  const add = (i: Item) => items.push(i);
  for (const p of products ? o.apiProducts?.items ?? [] : []) {
    add({
      resourceType: 'apiProduct',
      environment: null,
      name: p.name,
      value: p as unknown as Record<string, Json>,
    });
  }
  for (const d of o.deployments) {
    add({
      resourceType: d.kind,
      environment: d.environment,
      name: d.name,
      value: { revision: d.revision, serviceAccount: d.serviceAccount },
    });
  }
  const deployed = proxyEnvironments(o);
  const deployedIn = (proxy: string) =>
    deployed.get(proxy) ?? new Set<string>();
  for (const e of o.environments) {
    for (const t of e.targetServers) {
      add({
        resourceType: 'targetServer',
        environment: e.environment,
        name: t.name,
        value: t as unknown as Record<string, Json>,
      });
    }
    for (const h of e.flowHooks) {
      // The four hook points always exist: only a hook with a shared flow attached is an item.
      if (h.sharedFlow !== undefined) {
        add({
          resourceType: 'flowHook',
          environment: e.environment,
          name: h.hookPoint,
          value: { sharedFlow: h.sharedFlow },
        });
      }
    }
    for (const name of e.keyValueMaps) {
      add({
        resourceType: 'keyValueMap',
        environment: e.environment,
        scope: 'environment',
        name,
        value: {},
      });
    }
  }
  // A proxy-scope map is listed per proxy, not per environment: it is observed in each environment where the proxy
  // is deployed.
  // A proxy deployed nowhere has no environment to hold its map: it is reported once, with `environment: null`.
  for (const m of o.proxyKeyValueMaps) {
    const where = deployedIn(m.proxy);
    for (const environment of where.size ? where : [null]) {
      add({
        resourceType: 'keyValueMap',
        environment,
        scope: 'proxy',
        name: `${m.proxy}/${m.name}`,
        value: {},
      });
    }
  }
  for (const name of o.organizationKeyValueMaps) {
    add({
      resourceType: 'keyValueMap',
      environment: null,
      scope: 'organization',
      name,
      value: {},
    });
  }
  return items;
}

/** The declared items, from the desired-state document alone. */
function declaredItems(
  doc: DesiredStateDocument,
  observed: ObservedSnapshot,
  products: boolean,
): Item[] {
  const deployed = proxyEnvironments(observed);
  const listedProxyMaps = new Set(
    observed.proxyKeyValueMaps.map(m => `${m.proxy}/${m.name}`),
  );
  const items: Item[] = [];
  for (const m of doc.keyValueMaps ?? []) {
    items.push({
      resourceType: 'keyValueMap',
      environment: null,
      scope: 'organization',
      name: m.name,
      value: {},
    });
  }
  for (const p of products ? doc.apiProducts ?? [] : []) {
    items.push({
      resourceType: 'apiProduct',
      environment: null,
      name: p.name,
      value: p as unknown as Record<string, Json>,
    });
  }
  for (const env of doc.environments) {
    const environment = env.name;
    for (const p of env.proxies ?? []) {
      items.push({
        resourceType: 'proxy',
        environment,
        name: p.name,
        value: p as unknown as Record<string, Json>,
        sourceUrl: p.sourceUrl,
      });
      // A declared proxy map is compared where its proxy is deployed; elsewhere the proxy finding speaks for it. A
      // proxy deployed nowhere is matched with the map Apigee lists for it (`environment: null`), if any.
      for (const m of p.keyValueMaps ?? []) {
        const name = `${p.name}/${m.name}`;
        const where = deployed.get(p.name);
        let target: string | null;
        if (where?.has(environment)) target = environment;
        else if (!where?.size && listedProxyMaps.has(name)) target = null;
        else continue;
        items.push({
          resourceType: 'keyValueMap',
          environment: target,
          scope: 'proxy',
          name,
          value: {},
        });
      }
    }
    for (const s of env.sharedFlows ?? []) {
      items.push({
        resourceType: 'sharedFlow',
        environment,
        name: s.name,
        value: s as unknown as Record<string, Json>,
      });
    }
    for (const t of env.targetServers ?? []) {
      items.push({
        resourceType: 'targetServer',
        environment,
        name: t.name,
        value: t as unknown as Record<string, Json>,
      });
    }
    for (const h of env.flowHooks ?? []) {
      items.push({
        resourceType: 'flowHook',
        environment,
        name: h.point,
        value: h as unknown as Record<string, Json>,
      });
    }
    for (const m of env.keyValueMaps ?? []) {
      items.push({
        resourceType: 'keyValueMap',
        environment,
        scope: 'environment',
        name: m.name,
        value: {},
      });
    }
  }
  return items;
}

/** First occurrence wins: the contract reader refuses a duplicated identity, so this is only a safety net. */
function indexItems(items: Item[]): Map<string, Item> {
  const index = new Map<string, Item>();
  for (const i of items) if (!index.has(itemKey(i))) index.set(itemKey(i), i);
  return index;
}

function toMillis(now: Date | string): number {
  const ms = now instanceof Date ? now.getTime() : Date.parse(now);
  if (Number.isNaN(ms)) {
    throw new RangeError(
      'computeDrift: `now` must be a valid Date or RFC 3339 string',
    );
  }
  return ms;
}

/** How two strings differ when they differ only in case and/or surrounding whitespace. */
function nearMiss(
  a: string,
  b: string,
): 'case' | 'whitespace' | 'case and whitespace' | undefined {
  if (a === b) return undefined;
  if (a.toLowerCase() === b.toLowerCase()) return 'case';
  if (a.trim() === b.trim()) return 'whitespace';
  return a.trim().toLowerCase() === b.trim().toLowerCase()
    ? 'case and whitespace'
    : undefined;
}

/** Counts a set of findings; usable on any subset, for example the findings of one Space. @public */
export function countDriftFindings(
  findings: readonly DriftFinding[],
): DriftCounts {
  const c: DriftCounts = {
    missing: 0,
    unmanaged: 0,
    changed: 0,
    inSync: 0,
    excluded: 0,
    unknown: 0,
    deviations: 0,
  };
  for (const f of findings) {
    if (f.kind === 'in-sync') c.inSync++;
    else c[f.kind]++;
  }
  c.deviations = c.missing + c.unmanaged + c.changed;
  return c;
}

/**
 * Compares the desired state with what Apigee holds, exactly, under the standing decision `drift.policy` (ADR 0004
 * section 5): case-sensitive, no trimming, no default-value equivalence. The compared attributes are those of
 * {@link DESIRED_STATE_COMPARED_RESOURCES}.
 *
 * - An item observed and not declared is `unmanaged`, whatever `coverage` says; a declared item not observed is
 *   `missing`; both present with a declared attribute that differs is `changed` (one entry per attribute); otherwise
 *   `in-sync`. An attribute the document omits is not managed: it is listed under `notDeclared` and never compared.
 *   A declared service account that the deployment does not report is listed under `unobserved` and, without another
 *   difference, makes the item `unknown` (`attribute-not-observed`).
 * - API products (organisation scope) are compared only with `compareApiProducts`; without it a document that declares
 *   some gets the warning `api-products-not-compared`. A product list that was not read, refused or truncated makes a
 *   declared and not observed product `unknown`.
 * - An explicit exclusion (resource type, optional environment, exact name or `*` pattern; the first match gives the
 *   reason) turns an item into `excluded`; an exclusion matching no item is returned in `unusedExclusions`.
 * - A stale, invalid or absent desired state makes every item `unknown`, with the report-level deviation. With an
 *   incomplete inventory (`coverage: partial`, or a declared environment the snapshot did not observe) a declared
 *   item that is not observed is `unknown` (`inventory-incomplete`) instead of `missing`.
 *
 * @throws RangeError when `now` is not a valid instant or `maxDesiredAgeHours` is not a non-negative number.
 * @public
 */
export function computeDrift(
  desired: DriftDesiredState,
  observed: ObservedSnapshot,
  options: DriftOptions,
): DriftReport {
  const nowMs = toMillis(options.now);
  if (
    typeof options.maxDesiredAgeHours !== 'number' ||
    !(options.maxDesiredAgeHours >= 0)
  ) {
    throw new RangeError(
      'computeDrift: `maxDesiredAgeHours` must be a non-negative number',
    );
  }
  const exclusions = options.exclusions ?? [];

  // 1. State of the desired side.
  const deviations: DriftReportDeviation[] = [];
  const info: DriftDesiredStateInfo = { status: 'absent' };
  let doc: DesiredStateDocument | undefined;
  let unknownReason: DriftReportDeviation | undefined;
  if (desired.status === 'loaded') {
    doc = desired.document;
    const age = desiredStateAge(
      doc.generatedAt,
      nowMs,
      options.maxDesiredAgeHours,
    );
    if (age.status === 'invalid') {
      // A document must carry a readable timestamp that is not after `now` by more than the allowance: a stale one
      // cannot be told from a fresh one, and clamping a distant future date would hide a broken export clock.
      info.status = 'invalid';
      info.reason = age.reason;
      if (age.reason !== 'unreadable-generated-at') {
        info.generatedAt = doc.generatedAt;
      }
      unknownReason = 'desired-state-invalid';
      doc = undefined;
    } else {
      info.status = age.status;
      info.generatedAt = doc.generatedAt;
      info.ageHours = age.ageHours;
      info.generator = doc.generator;
      info.organization = doc.organization;
      if (doc.source) info.source = doc.source;
      if (doc.coverage) info.coverage = doc.coverage;
      if (info.status === 'stale') unknownReason = 'desired-state-stale';
    }
  } else {
    info.status = desired.status;
    unknownReason =
      desired.status === 'invalid'
        ? 'desired-state-invalid'
        : 'desired-state-absent';
  }
  if (unknownReason) deviations.push(unknownReason);

  // 2. Items of both sides.
  const products = options.compareApiProducts === true;
  const obs = indexItems(observedItems(observed, products));
  const dec = indexItems(doc ? declaredItems(doc, observed, products) : []);

  // 3. Is the inventory complete? Partial coverage, or a declared environment the snapshot did not observe.
  const observedEnvs = new Set(observed.environments.map(e => e.environment));
  // `partial` (from `apis.list`) is global; an environment the snapshot did not observe makes only its own items
  // unknown.
  const unobservedDeclaredEnvs = new Set(
    doc
      ? doc.environments.map(e => e.name).filter(n => !observedEnvs.has(n))
      : [],
  );
  const partial = observed.coverage === 'partial';
  // A product list not read, refused or truncated is never complete; it says nothing about the other resources.
  const productsPartial =
    products && observed.apiProducts?.coverage !== 'complete';
  if (partial || unobservedDeclaredEnvs.size || productsPartial)
    deviations.push('inventory-incomplete');
  const incompleteAt = ({ environment, resourceType }: Item) =>
    partial ||
    (productsPartial && resourceType === 'apiProduct') ||
    (environment !== null && unobservedDeclaredEnvs.has(environment));

  // 4. One finding per item.
  const used = new Set<DriftExclusion>();
  const findings: DriftFinding[] = [];
  const keys = new Set([...obs.keys(), ...dec.keys()]);
  for (const key of keys) {
    const o = obs.get(key);
    const d = dec.get(key);
    const item = (o ?? d) as Item;
    // The first match in configuration order gives the reason; every match counts as used.
    const matching = exclusions.filter(x => excludes(x, item));
    for (const x of matching) used.add(x);
    const exclusion = matching[0];

    const base = {
      resourceType: item.resourceType,
      environment: item.environment,
      name: item.name,
      ...(item.scope ? { scope: item.scope } : {}),
    };
    const sourceUrl = d?.sourceUrl;
    const finding = (
      kind: DriftFindingKind,
      extra: Partial<DriftFinding> = {},
    ): DriftFinding => ({
      kind,
      ...base,
      attributes: [],
      notDeclared: [],
      ...extra,
      ...(sourceUrl ? { sourceUrl } : {}),
    });

    if (unknownReason) {
      findings.push(finding('unknown', { reason: unknownReason }));
    } else if (exclusion) {
      findings.push(finding('excluded', { reason: exclusion.reason }));
    } else if (o && !d) {
      findings.push(finding('unmanaged'));
    } else if (d && !o) {
      findings.push(declaredOnly(d, finding, incompleteAt(d)));
    } else if (o && d) {
      findings.push(compare(o, d, finding));
    }
  }

  // 5. Deterministic order.
  const envRank = new Map<string, number>();
  for (const e of observed.environments)
    if (!envRank.has(e.environment)) envRank.set(e.environment, envRank.size);
  const others = [
    ...new Set(
      findings
        .map(f => f.environment)
        .filter((e): e is string => e !== null && !envRank.has(e)),
    ),
  ].sort(byCodePoint);
  for (const e of others) envRank.set(e, envRank.size);
  const rank = (f: DriftFinding) =>
    f.environment === null
      ? Number.MAX_SAFE_INTEGER
      : (envRank.get(f.environment) as number);
  findings.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      TYPES.indexOf(a.resourceType) - TYPES.indexOf(b.resourceType) ||
      (a.scope ? SCOPE_ORDER[a.scope] : -1) -
        (b.scope ? SCOPE_ORDER[b.scope] : -1) ||
      hookRank(a) - hookRank(b) ||
      byCodePoint(a.name, b.name),
  );

  addNameHints(findings);
  addVisibilityHints(findings);

  // 6. Counts.
  const byKind = countDriftFindings(findings);
  const envs = [...new Set(findings.map(f => f.environment))];
  return {
    findings,
    deviations,
    notCheckedEnvironments: environmentsNotChecked(
      observed,
      doc?.environments.map(e => e.name),
    ),
    ...(!products &&
    desired.status === 'loaded' &&
    desired.document.apiProducts?.length
      ? { warnings: ['api-products-not-compared' as const] }
      : {}),
    ...(products
      ? {
          apiProducts: {
            coverage: productsPartial
              ? ('partial' as const)
              : ('complete' as const),
          },
        }
      : {}),
    unusedExclusions: exclusions.filter(x => !used.has(x)).map(x => ({ ...x })),
    desiredState: info,
    counts: {
      deviations: byKind.deviations + deviations.length,
      findingDeviations: byKind.deviations,
      byKind,
      byEnvironment: envs.map(environment => ({
        environment,
        counts: countDriftFindings(
          findings.filter(f => f.environment === environment),
        ),
      })),
    },
  };
}

type Make = (
  kind: DriftFindingKind,
  extra?: Partial<DriftFinding>,
) => DriftFinding;

/** Declared and not observed: `missing`, `unknown` when the inventory is incomplete, or nothing to assert. */
function declaredOnly(d: Item, make: Make, incomplete: boolean): DriftFinding {
  // The four hook points exist whether or not a shared flow is attached: a hook declared without `sharedFlow` has its
  // attachment not managed, so there is nothing to find missing.
  if (d.resourceType === 'flowHook' && d.value.sharedFlow === undefined) {
    return make('in-sync', { notDeclared: ['sharedFlow'] });
  }
  return incomplete
    ? make('unknown', { reason: 'inventory-incomplete' })
    : make('missing');
}

/**
 * The attributes of an API product that are bindings: sets, where neither order nor repetition means anything.
 */
const SETS = new Set(['apiProduct.environments', 'apiProduct.proxies']);

/** The lists whose order is ignored, repetition kept. Every other one (`tls.ciphers`) is compared in order. */
const UNORDERED = new Set(['targetServer.tls.protocols']);

/** The members of a list, once each, in code-point order; anything else as it is. */
function members(value: Json): Json {
  return Array.isArray(value) ? [...new Set(value)].sort() : value;
}

/** A list in code-point order, every item kept; anything else as it is. */
function sorted(value: Json): Json {
  return Array.isArray(value) ? [...value].sort() : value;
}

/**
 * The prefix of `Deployment.serviceAccount` in the REST API definition (`projects/-/serviceAccounts/{email}`). The
 * `deploy` method, and so IaC tools, take the bare e-mail: the two are one value written two ways.
 */
const ACCOUNT_PREFIX = 'projects/-/serviceAccounts/';
/** The IAM resource name that names a project instead of the `-` wildcard: not a form Apigee documents. */
const PROJECT_ACCOUNT = /^projects\/[^/]+\/serviceAccounts\//;

/** The value that is compared: the service account without its exact prefix, every other value as it is. */
function comparable(attribute: string, value: Json): Json {
  return attribute === 'serviceAccount' &&
    typeof value === 'string' &&
    value.startsWith(ACCOUNT_PREFIX)
    ? value.slice(ACCOUNT_PREFIX.length)
    : value;
}

/** Why two different strings may be meant as one; they stay a difference. */
function valueHint(
  attribute: string,
  expected: string,
  actual: string,
): string | undefined {
  const a = comparable(attribute, expected) as string;
  const b = comparable(attribute, actual) as string;
  if (
    attribute === 'serviceAccount' &&
    a.replace(PROJECT_ACCOUNT, '') === b.replace(PROJECT_ACCOUNT, '')
  ) {
    return `the same e-mail, but one value names a project in the resource name: declare the bare e-mail or \`${ACCOUNT_PREFIX}<email>\``;
  }
  const how = nearMiss(a, b);
  return how && `differs only in ${how} from the observed value`;
}

/** Both present: every declared attribute is compared exactly; an omitted one is listed, never compared. */
function compare(o: Item, d: Item, make: Make): DriftFinding {
  const attributes: DriftAttributeChange[] = [];
  const notDeclared: string[] = [];
  const unobserved: string[] = [];
  for (const attribute of DESIRED_STATE_COMPARED_RESOURCES[o.resourceType]
    .attributes) {
    const expected = valueAt(d.value, attribute);
    if (expected === undefined) {
      notDeclared.push(attribute);
      continue;
    }
    const actual = valueAt(o.value, attribute);
    if (actual === undefined && UNKNOWN_WHEN_NOT_OBSERVED.has(attribute)) {
      unobserved.push(attribute);
      continue;
    }
    const list = `${o.resourceType}.${attribute}`;
    const read = (value: Json) => {
      if (SETS.has(list)) return members(value);
      if (UNORDERED.has(list)) return sorted(value);
      return comparable(attribute, value);
    };
    if (same(read(expected), read(actual))) continue;
    const change: DriftAttributeChange = { attribute, expected, actual };
    if (typeof expected === 'string' && typeof actual === 'string') {
      const hint = valueHint(attribute, expected, actual);
      if (hint) change.hint = hint;
    }
    attributes.push(change);
  }
  const extra = {
    attributes,
    notDeclared,
    ...(unobserved.length ? { unobserved } : {}),
    // Operation groups bind proxies too: `proxies` alone does not say what such a product gives access to.
    ...(o.value.operationGroups
      ? { notCompared: ['operationGroups' as const] }
      : {}),
  };
  if (attributes.length) return make('changed', extra);
  if (unobserved.length)
    return make('unknown', { ...extra, reason: 'attribute-not-observed' });
  return make('in-sync', extra);
}

/**
 * The listing leaves out, without saying so, the products of a Space the identity may not list: a product reported
 * missing may exist.
 */
function addVisibilityHints(findings: DriftFinding[]): void {
  for (const f of findings) {
    if (f.resourceType !== 'apiProduct' || f.kind !== 'missing') continue;
    f.hint = f.hint ? `${f.hint}; ${MAY_BE_INVISIBLE}` : MAY_BE_INVISIBLE;
  }
}

/** Marks a `missing` and an `unmanaged` item whose names differ only in case or whitespace (both are reported). */
function addNameHints(findings: DriftFinding[]): void {
  const unmanaged = findings.filter(f => f.kind === 'unmanaged');
  for (const m of findings.filter(f => f.kind === 'missing')) {
    for (const u of unmanaged) {
      if (
        u.resourceType !== m.resourceType ||
        u.environment !== m.environment ||
        u.scope !== m.scope
      )
        continue;
      const how = nearMiss(m.name, u.name);
      if (!how || u.hint !== undefined) continue;
      m.hint = `declared name differs only in ${how} from the observed "${u.name}"`;
      u.hint = `observed name differs only in ${how} from the declared "${m.name}"`;
      break;
    }
  }
}
