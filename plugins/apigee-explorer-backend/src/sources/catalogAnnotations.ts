/**
 * Spaces and proxy links read from the catalog annotations (LOT-034, ADR 0005). The catalog is only read, through
 * `catalogServiceRef` with the plugin's own service credentials
 * (https://backstage.io/docs/backend-system/core-services/auth), on a schedule. The result is kept in memory by each
 * instance.
 *
 * Teams write these annotations: every value is checked and bounded, and a refused one is reported by entity, never
 * quoted. Two Spaces claiming one proxy are left to the resolver, which shows the conflict.
 */
import type {
  AuthService,
  LoggerService,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import {
  Entity,
  KubernetesValidatorFunctions,
  parseEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import { CATALOG_FILTER_EXISTS } from '@backstage/catalog-client';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import {
  AnnotationSpaceClaim,
  APIGEE_ANNOTATIONS as A,
  ApigeeExplorerConfig,
  checkAnnotationClaims,
  LifecycleExceptionClaim,
  OrganizationConfig,
  resolveSpaces,
  SpacesDocument,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { raceAbort } from '../apigee/abort';
import type { DocumentState } from './documentSource';

export const ANNOTATIONS_TASK_ID = 'annotations-refresh';
export const CATALOG_PAGE_SIZE = 500;
/** Over this many annotated entities, a refresh fails rather than serve a part of them. */
export const MAX_ENTITIES = 50_000;
export const MAX_NAMES_PER_ENTITY = 100;
/** Over this many proxy names over all entities, a refresh fails: they are handled synchronously. */
export const MAX_PROXY_CLAIMS = 100_000;
/** Entities or Spaces named in one log line. */
const NAMED_IN_A_LINE = 5;
export const MAX_WARNINGS = 100;
const MAX_VALUE_LENGTH = 10_000;
/** Visible characters only; the length is a bound of this plugin, not a documented Apigee rule. */
const NAME = /^[^\s\p{C}]{1,255}$/u;
const EXCEPTION_CLASS = /^[^\p{C}]{1,63}$/u;
/** The location the catalog module of this project gives its entities (issue #19, LOT-016). */
const OWN_LOCATION = 'apigee-explorer:';
/** Until a first read succeeds: the catalog may still be starting. */
const FIRST_READ_RETRIES_MS = [10_000, 30_000, 60_000, 120_000];
const LOGGED_WARNINGS = 20;
const NO_SPACES: SpacesDocument = { schemaVersion: '1.0', spaces: [] };

export type AnnotationWarningCode =
  | 'invalid-space'
  | 'duplicate-space'
  | 'invalid-proxy-name'
  | 'too-many-proxy-names'
  | 'missing-organization'
  | 'unknown-organization'
  | 'invalid-lifecycle-exception'
  | 'member-from-other-namespace';

export interface AnnotationWarning {
  code: AnnotationWarningCode;
  /** Entity reference. */
  entity: string;
  /** The other entity, for a rule that spans two. */
  other?: string;
}

export interface OrganizationAnnotations {
  /** The `annotations` input of `resolveSpaces`. A System gives a claim even with no proxy of its own. */
  spaces: AnnotationSpaceClaim[];
  /** Claims only: `checkAnnotationClaims` says which count, once the proxies have their place. */
  lifecycleExceptionClaims: LifecycleExceptionClaim[];
  /**
   * The proxies an exception annotation names that cannot be applied: nothing is concluded about them, and `cause`
   * says why.
   */
  unreadableExceptions: Array<{ proxy: string; cause: string }>;
  /**
   * Why an exception may concern a proxy that cannot be told: names of its entity could not be read. Nothing is then
   * concluded about any proxy of the organisation.
   */
  lostExceptions: string[];
}

export interface CatalogAnnotations {
  /** One entry per configured organisation. */
  byOrganization: Map<string, OrganizationAnnotations>;
  warnings: AnnotationWarning[];
  /** Warnings beyond {@link MAX_WARNINGS}; each kind keeps its share. */
  omittedWarnings: number;
}

const refOf = (entity: Entity) => stringifyEntityRef(entity);
const byCodeUnit = (a: string, b: string) => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

/** The entity reference of `spec.system`, completed as the catalog does: kind `system`, the entity's namespace. */
function systemOf(entity: Entity): string | undefined {
  const value = entity.spec?.system;
  if (typeof value !== 'string') return undefined;
  try {
    return stringifyEntityRef(
      parseEntityRef(value, {
        defaultKind: 'system',
        defaultNamespace: entity.metadata.namespace ?? 'default',
      }),
    );
  } catch {
    return undefined;
  }
}

function isOwn(entity: Entity): boolean {
  return [
    'backstage.io/managed-by-location',
    'backstage.io/managed-by-origin-location',
  ].some(key => entity.metadata.annotations?.[key]?.startsWith(OWN_LOCATION));
}

export class TooManyClaimsError extends Error {
  constructor() {
    super(`More than ${MAX_PROXY_CLAIMS} proxy names in the annotations`);
    this.name = 'TooManyClaimsError';
  }
}

/** Pure: the annotated entities, whatever their order, as the claims of each configured organisation. */
export function readAnnotations(
  entities: readonly Entity[],
  organizations: readonly OrganizationConfig[],
): CatalogAnnotations {
  const byOrganization = new Map<string, OrganizationAnnotations>(
    organizations.map(o => [
      o.name,
      {
        spaces: [],
        lifecycleExceptionClaims: [],
        unreadableExceptions: [],
        lostExceptions: [],
      },
    ]),
  );
  /** Per kind, so that a frequent one does not push the others out. */
  const found = new Map<AnnotationWarningCode, AnnotationWarning[]>();
  let total = 0;
  const warn = (
    code: AnnotationWarningCode,
    entity: string,
    other?: string,
  ) => {
    total++;
    const list = found.get(code) ?? [];
    found.set(code, list);
    if (list.length < MAX_WARNINGS) {
      list.push({ code, entity, ...(other ? { other } : {}) });
    }
  };

  const sorted = entities
    .filter(e => !isOwn(e))
    .map(entity => ({ entity, ref: refOf(entity) }))
    .sort((a, b) => byCodeUnit(a.ref, b.ref));

  /** The Space of each annotated System, by its entity reference. */
  const systems = new Map<string, string>();
  const spaceOwners = new Map<string, string>();
  for (const { entity, ref } of sorted) {
    const space = entity.metadata.annotations?.[A.space];
    if (entity.kind.toLowerCase() !== 'system' || space === undefined) continue;
    if (!KubernetesValidatorFunctions.isValidObjectName(space)) {
      warn('invalid-space', ref);
      continue;
    }
    const owner = spaceOwners.get(space.toLowerCase());
    if (owner) warn('duplicate-space', ref, owner);
    else spaceOwners.set(space.toLowerCase(), ref);
    systems.set(ref, space);
  }

  let claimed = 0;
  for (const { entity, ref } of sorted) {
    const annotations = entity.metadata.annotations ?? {};
    const isSystem = entity.kind.toLowerCase() === 'system';
    const systemRef = isSystem ? ref : systemOf(entity);
    const space = systemRef ? systems.get(systemRef) : undefined;

    const names: string[] = [];
    // What the entity names and is not kept: the names past the limit, or some that cannot be told at all.
    let beyond: string[] = [];
    let unreadNames = false;
    const value = annotations[A.proxyName];
    if (value !== undefined) {
      const items =
        value.length > MAX_VALUE_LENGTH
          ? []
          : [...new Set(value.split(',').map(v => v.trim()))].filter(Boolean);
      const valid = items.filter(v => NAME.test(v));
      if (!valid.length || valid.length < items.length) {
        warn('invalid-proxy-name', ref);
      }
      if (valid.length > MAX_NAMES_PER_ENTITY) {
        warn('too-many-proxy-names', ref);
      }
      unreadNames =
        value.length > MAX_VALUE_LENGTH || valid.length < items.length;
      beyond = valid.slice(MAX_NAMES_PER_ENTITY);
      names.push(...valid.slice(0, MAX_NAMES_PER_ENTITY).sort(byCodeUnit));
      claimed += names.length;
      if (claimed > MAX_PROXY_CLAIMS) throw new TooManyClaimsError();
    }

    if (
      !isSystem &&
      space !== undefined &&
      names.length &&
      (entity.metadata.namespace ?? 'default').toLowerCase() !==
        parseEntityRef(systemRef!).namespace.toLowerCase()
    ) {
      warn('member-from-other-namespace', ref, systemRef);
    }

    let organization = annotations[A.organization];
    if (organization === undefined && organizations.length === 1) {
      organization = organizations[0].name;
    }
    // Whoever names a proxy in an exception means to keep it: when that cannot be applied, it is said.
    const protect = (targets: Iterable<string>, why: string) => {
      for (const target of targets) {
        byOrganization.get(target)!.unreadableExceptions.push(
          ...names.map(proxy => ({
            proxy,
            cause: `the exception annotation of ${ref} ${why}`,
          })),
        );
      }
    };
    const asked = annotations[A.lifecycleException] !== undefined;
    // The names that were not kept are protected too: those that are known by name, else every proxy.
    if (asked && (beyond.length || unreadNames)) {
      claimed += beyond.length;
      if (claimed > MAX_PROXY_CLAIMS) throw new TooManyClaimsError();
      const targets =
        organization !== undefined && byOrganization.has(organization)
          ? [organization]
          : [...byOrganization.keys()];
      for (const target of targets) {
        const concerned = byOrganization.get(target)!;
        concerned.unreadableExceptions.push(
          ...beyond.map(proxy => ({
            proxy,
            cause: `the exception annotation of ${ref} names more than ${MAX_NAMES_PER_ENTITY} proxies: split them over several entities`,
          })),
        );
        if (unreadNames) {
          concerned.lostExceptions.push(
            `the exception annotation of ${ref} comes with proxy names that cannot be read: correct them`,
          );
        }
      }
    }
    if (organization !== undefined && !byOrganization.has(organization)) {
      if (asked) {
        protect(byOrganization.keys(), 'is for an organisation not configured');
      }
      warn('unknown-organization', ref);
      continue;
    }
    if (organization === undefined && names.length) {
      warn('missing-organization', ref);
    }

    if (isSystem && space !== undefined) {
      // A System that names no proxy needs no organisation: its Space exists in each it may concern.
      const targets =
        organization === undefined
          ? [...byOrganization.keys()]
          : [organization];
      for (const target of targets) {
        byOrganization.get(target)!.spaces.push({
          space,
          proxies: organization === undefined ? [] : names,
          origin: ref,
        });
      }
    } else if (space !== undefined && organization && names.length) {
      byOrganization
        .get(organization)!
        .spaces.push({ space, proxies: names, origin: ref });
    }

    const exception = annotations[A.lifecycleException];
    if (exception === undefined) continue;
    const targets = organization ? [organization] : [...byOrganization.keys()];
    if (isSystem) {
      protect(targets, 'is on a System, which takes none: move it');
      continue;
    }
    if (!EXCEPTION_CLASS.test(exception.trim())) {
      warn('invalid-lifecycle-exception', ref);
      protect(targets, 'cannot be read: correct it');
      continue;
    }
    if (!organization) {
      protect(targets, 'names no organisation');
      continue;
    }
    byOrganization.get(organization)!.lifecycleExceptionClaims.push(
      ...names.map(proxy => ({
        proxy,
        exception: exception.trim(),
        origin: ref,
        ...(space !== undefined ? { space } : {}),
      })),
    );
  }

  const byKind = [...found.entries()]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([, list]) => list);
  const warnings: AnnotationWarning[] = [];
  // One of each kind in turn: the first lines logged show every kind.
  for (let i = 0; i < MAX_WARNINGS && warnings.length < MAX_WARNINGS; i++) {
    for (const list of byKind) {
      if (i < list.length && warnings.length < MAX_WARNINGS) {
        warnings.push(list[i]);
      }
    }
  }

  return {
    byOrganization,
    warnings,
    omittedWarnings: total - warnings.length,
  };
}

export interface CatalogAnnotationsState {
  /** The last read failed: `annotations` is the previous result, read at `fetchedAt`. */
  stale: boolean;
  /** Absent until a first read succeeded. */
  annotations?: CatalogAnnotations;
  /** The last read found no claim at all where the one before had some. */
  emptied?: boolean;
  fetchedAt?: string;
  checkedAt?: string;
  errorClass?: string;
}

const hasClaims = (annotations: CatalogAnnotations | undefined) =>
  [...(annotations?.byOrganization.values() ?? [])].some(
    o =>
      o.spaces.length ||
      o.lifecycleExceptionClaims.length ||
      o.unreadableExceptions.length ||
      o.lostExceptions.length,
  );

export class TooManyEntitiesError extends Error {
  constructor() {
    super(`More than ${MAX_ENTITIES} annotated entities`);
    this.name = 'TooManyEntitiesError';
  }
}

const FILTER = [
  {
    kind: 'system',
    [`metadata.annotations.${A.space}`]: CATALOG_FILTER_EXISTS,
  },
  {
    kind: ['api', 'component', 'resource', 'system'],
    [`metadata.annotations.${A.proxyName}`]: CATALOG_FILTER_EXISTS,
  },
  {
    kind: ['api', 'component', 'resource'],
    [`metadata.annotations.${A.lifecycleException}`]: CATALOG_FILTER_EXISTS,
  },
];
const FIELDS = [
  'kind',
  'metadata.name',
  'metadata.namespace',
  'metadata.annotations',
  'spec.system',
];

export class CatalogAnnotationsSource {
  private state: CatalogAnnotationsState = { stale: false };

  constructor(
    private readonly options: {
      catalog: Pick<CatalogService, 'queryEntities'>;
      auth: AuthService;
      organizations: OrganizationConfig[];
      /** Bound on one refresh, every page included. */
      timeoutMs: number;
      now?: () => Date;
    },
  ) {}

  getState(): CatalogAnnotationsState {
    return this.state;
  }

  /** One attempt. It never throws: the outcome is the returned state. */
  async refresh(signal?: AbortSignal): Promise<CatalogAnnotationsState> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const at = () => (this.options.now?.() ?? new Date()).toISOString();
    try {
      const annotations = readAnnotations(
        await this.readEntities(bounded),
        this.options.organizations,
      );
      const now = at();
      this.state = {
        stale: false,
        annotations,
        emptied: hasClaims(this.state.annotations) && !hasClaims(annotations),
        fetchedAt: now,
        checkedAt: now,
      };
    } catch (error) {
      const cause = bounded.aborted ? bounded.reason : error;
      const name = (cause as { name?: unknown } | null | undefined)?.name;
      this.state = {
        ...this.state,
        stale: true,
        checkedAt: at(),
        errorClass: typeof name === 'string' ? name : 'unknown',
      };
    }
    return this.state;
  }

  private async queryPage(cursor: string | undefined) {
    const { catalog, auth } = this.options;
    return catalog.queryEntities(
      cursor
        ? { cursor, limit: CATALOG_PAGE_SIZE, fields: FIELDS }
        : {
            filter: FILTER,
            fields: FIELDS,
            limit: CATALOG_PAGE_SIZE,
            totalItems: 'exclude',
          },
      { credentials: await auth.getOwnServiceCredentials() },
    );
  }

  private async readEntities(signal: AbortSignal): Promise<Entity[]> {
    const entities: Entity[] = [];
    let cursor: string | undefined;
    do {
      const page = await raceAbort(this.queryPage(cursor), signal);
      entities.push(...page.items);
      if (entities.length > MAX_ENTITIES) throw new TooManyEntitiesError();
      cursor = page.pageInfo.nextCursor;
    } while (cursor);
    return entities;
  }
}

function report(logger: LoggerService, state: CatalogAnnotationsState) {
  const { annotations } = state;
  if (state.stale || !annotations) {
    const served = state.fetchedAt
      ? `the result read at ${state.fetchedAt} is still served`
      : 'no result is available yet';
    logger.warn(
      `Annotation source: catalog not read (${state.errorClass}); ${served}`,
    );
    return;
  }
  const spaces = new Set<string>();
  let proxies = 0;
  for (const organization of annotations.byOrganization.values()) {
    for (const claim of organization.spaces) {
      spaces.add(claim.space.toLowerCase());
    }
    proxies += new Set(organization.spaces.flatMap(c => c.proxies)).size;
  }
  logger.info(
    `Annotation source: ${spaces.size} Space(s) and ${proxies} proxy name(s) read from the catalog`,
  );
  if (state.emptied) {
    logger.warn(
      'Annotation source: the catalog has no annotated entity left and it had some: check that it is complete',
    );
  }
  for (const w of annotations.warnings.slice(0, LOGGED_WARNINGS)) {
    logger.warn(
      `Annotation source: ${w.code} on ${w.entity}${
        w.other ? ` and ${w.other}` : ''
      }`,
    );
  }
  const more =
    Math.max(0, annotations.warnings.length - LOGGED_WARNINGS) +
    annotations.omittedWarnings;
  if (more) logger.warn(`Annotation source: ${more} more warning(s)`);
}

/** The first few, then how many more: a line stays short whatever the number of entities. */
function few(items: readonly string[], separator: string): string {
  const more = items.length - NAMED_IN_A_LINE;
  const named = items.slice(0, NAMED_IN_A_LINE).join(separator);
  return more > 0 ? `${named} and ${more} more` : named;
}

/** One of each list in turn. */
function interleave<T>(lists: readonly T[][]): T[] {
  const out: T[] = [];
  const longest = lists.reduce((n, list) => Math.max(n, list.length), 0);
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]);
  }
  return out;
}

/**
 * What the claims change once each proxy they name is placed: `spaces.json` first, then the annotations. Lines name
 * entities and Spaces, never a value of an annotation, and one kind does not push the others out of the first ones.
 * The inventory is not needed: placing depends on the name only. Without `spaces` (not read yet), only what does not
 * depend on the placements is said.
 */
export function placementFindings(
  annotations: CatalogAnnotations,
  spaces: SpacesDocument | undefined,
  lifecycleExceptions: boolean,
): string[] {
  const off = new Set<string>();
  const conflicts = new Set<string>();
  const outside = new Set<string>();
  const differing = new Set<string>();
  const joined = new Set<string>();

  let exceptionClaims = 0;
  for (const claims of annotations.byOrganization.values()) {
    exceptionClaims += claims.lifecycleExceptionClaims.length;
  }
  if (!lifecycleExceptions && exceptionClaims) {
    off.add(
      `lifecycle exceptions set by annotation are ignored (${exceptionClaims} claim(s)): apigeeExplorer.annotations.lifecycleExceptions is off`,
    );
  }

  for (const claims of spaces ? annotations.byOrganization.values() : []) {
    const names = [
      ...claims.spaces.flatMap(c => c.proxies),
      ...claims.lifecycleExceptionClaims.map(c => c.proxy),
    ];
    const resolution = resolveSpaces(spaces!, names, claims.spaces);
    const checked = checkAnnotationClaims(
      resolution,
      claims.spaces,
      claims.lifecycleExceptionClaims,
      { lifecycleExceptions },
    );
    for (const conflict of resolution.conflicts) {
      const entities = [
        ...new Set(conflict.claims.flatMap(c => c.detail ?? [])),
      ].sort(byCodeUnit);
      conflicts.add(
        `Spaces ${few(
          conflict.spaces.map(id => `"${id}"`),
          ' and ',
        )} claim one proxy${
          entities.length ? ` (${few(entities, ', ')})` : ''
        }: it is in neither, and its allowed environments are not checked`,
      );
    }
    for (const ignored of checked.ignoredExceptions) {
      if (ignored.reason === 'conflicting') {
        differing.add(
          `lifecycle exceptions of ${ignored.other} and ${ignored.entity} differ for one proxy: none applies`,
        );
      } else if (ignored.reason === 'outside-space') {
        outside.add(
          `lifecycle exception of ${ignored.entity} is ignored: it counts only for a proxy placed in the entity's own Space`,
        );
      }
    }
    for (const join of checked.joined) {
      joined.add(
        `${few(join.entities, ', ')} puts a proxy in Space "${
          join.space
        }", which spaces.json declares`,
      );
    }
  }
  return interleave(
    [off, conflicts, outside, differing, joined].map(kind => [...kind]),
  );
}

/**
 * Creates the source and schedules its refresh, at the period of the Spaces sources. The scope is `local`: the result
 * lives in memory, so every instance reads its own.
 */
export async function createCatalogAnnotationsSource(options: {
  config: ApigeeExplorerConfig;
  catalog: CatalogService;
  auth: AuthService;
  logger: LoggerService;
  scheduler: SchedulerService;
  /** The `spaces.json` source. */
  spaces?: () => DocumentState<SpacesDocument>;
}): Promise<CatalogAnnotationsSource & { reportPlacements(): void }> {
  const { config, catalog, auth, logger, scheduler } = options;
  const { frequencyMinutes, timeoutMinutes } = config.schedules.spaces;
  const source = new CatalogAnnotationsSource({
    catalog,
    auth,
    organizations: config.organizations,
    timeoutMs: timeoutMinutes * 60_000,
  });
  let retries = 0;
  let logged = '';
  // Called after each read of either source; says something only when the findings change.
  const reportPlacements = () => {
    const { annotations } = source.getState();
    const file = options.spaces?.();
    if (!annotations) return;
    // Until the configured spaces.json is read, its placements are unknown: nothing is concluded from them.
    const unread = file && file.status !== 'not-configured' && !file.document;
    const lines = placementFindings(
      annotations,
      unread ? undefined : file?.document ?? NO_SPACES,
      config.annotations.lifecycleExceptions,
    );
    const all = lines.join('\n');
    if (all === logged) return;
    logged = all;
    for (const line of lines.slice(0, LOGGED_WARNINGS)) {
      logger.warn(`Annotation source: ${line}`);
    }
    if (lines.length > LOGGED_WARNINGS) {
      logger.warn(
        `Annotation source: ${lines.length - LOGGED_WARNINGS} more finding(s)`,
      );
    }
  };
  await scheduler.scheduleTask({
    id: ANNOTATIONS_TASK_ID,
    scope: 'local',
    frequency: { minutes: frequencyMinutes },
    timeout: { minutes: timeoutMinutes },
    fn: async signal => {
      const state = await source.refresh(signal);
      report(logger, state);
      reportPlacements();
      if (!state.fetchedAt && retries < FIRST_READ_RETRIES_MS.length) {
        setTimeout(() => {
          // The task may be running or gone: the next period reads anyway.
          scheduler.triggerTask(ANNOTATIONS_TASK_ID).catch(() => undefined);
        }, FIRST_READ_RETRIES_MS[retries++]).unref();
      }
    },
  });
  return Object.assign(source, { reportPlacements });
}
