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
  OrganizationConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { raceAbort } from '../apigee/abort';

export const ANNOTATIONS_TASK_ID = 'annotations-refresh';
export const CATALOG_PAGE_SIZE = 500;
/** Over this many annotated entities, a refresh fails rather than serve a part of them. */
export const MAX_ENTITIES = 50_000;
export const MAX_NAMES_PER_ENTITY = 100;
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

export type AnnotationWarningCode =
  | 'invalid-space'
  | 'duplicate-space'
  | 'invalid-proxy-name'
  | 'too-many-proxy-names'
  | 'missing-organization'
  | 'unknown-organization'
  | 'invalid-lifecycle-exception'
  | 'conflicting-lifecycle-exception';

export interface AnnotationWarning {
  code: AnnotationWarningCode;
  /** Entity reference. */
  entity: string;
  /** The other entity, for a rule that spans two. */
  other?: string;
}

export interface LifecycleExceptionClaim {
  proxy: string;
  exception: string;
  origin: string;
}

export interface OrganizationAnnotations {
  /** The `annotations` input of `resolveSpaces`. A System gives a claim even with no proxy of its own. */
  spaces: AnnotationSpaceClaim[];
  lifecycleExceptions: LifecycleExceptionClaim[];
}

export interface CatalogAnnotations {
  /** One entry per configured organisation. */
  byOrganization: Map<string, OrganizationAnnotations>;
  warnings: AnnotationWarning[];
  /** Warnings beyond the first {@link MAX_WARNINGS}. */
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

/** Pure: the annotated entities, whatever their order, as the claims of each configured organisation. */
export function readAnnotations(
  entities: readonly Entity[],
  organizations: readonly OrganizationConfig[],
): CatalogAnnotations {
  const byOrganization = new Map<string, OrganizationAnnotations>(
    organizations.map(o => [o.name, { spaces: [], lifecycleExceptions: [] }]),
  );
  const warnings: AnnotationWarning[] = [];
  let omittedWarnings = 0;
  const warn = (
    code: AnnotationWarningCode,
    entity: string,
    other?: string,
  ) => {
    if (warnings.length >= MAX_WARNINGS) omittedWarnings++;
    else warnings.push({ code, entity, ...(other ? { other } : {}) });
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

  /** `null` once two entities disagree on the class of a proxy. */
  const exceptions = new Map<
    string,
    Map<string, LifecycleExceptionClaim | null>
  >(organizations.map(o => [o.name, new Map()]));

  for (const { entity, ref } of sorted) {
    const annotations = entity.metadata.annotations ?? {};
    const isSystem = entity.kind.toLowerCase() === 'system';
    const systemRef = isSystem ? ref : systemOf(entity);
    const space = systemRef ? systems.get(systemRef) : undefined;

    const names: string[] = [];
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
      names.push(...valid.slice(0, MAX_NAMES_PER_ENTITY).sort(byCodeUnit));
    }

    let organization = annotations[A.organization];
    if (organization === undefined && organizations.length === 1) {
      organization = organizations[0].name;
    }
    if (organization !== undefined && !byOrganization.has(organization)) {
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
    if (exception === undefined || isSystem) continue;
    if (!EXCEPTION_CLASS.test(exception.trim())) {
      warn('invalid-lifecycle-exception', ref);
      continue;
    }
    if (!organization) continue;
    const known = exceptions.get(organization)!;
    for (const proxy of names) {
      const previous = known.get(proxy);
      if (previous === undefined) {
        known.set(proxy, { proxy, exception: exception.trim(), origin: ref });
      } else if (previous && previous.exception !== exception.trim()) {
        // An exception only makes a verdict less severe: in doubt, none.
        warn('conflicting-lifecycle-exception', ref, previous.origin);
        known.set(proxy, null);
      }
    }
  }

  for (const [organization, known] of exceptions) {
    byOrganization.get(organization)!.lifecycleExceptions = [...known.values()]
      .filter((c): c is LifecycleExceptionClaim => c !== null)
      .sort((a, b) => byCodeUnit(a.proxy, b.proxy));
  }

  return { byOrganization, warnings, omittedWarnings };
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
    o => o.spaces.length || o.lifecycleExceptions.length,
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
}): Promise<CatalogAnnotationsSource> {
  const { config, catalog, auth, logger, scheduler } = options;
  const { frequencyMinutes, timeoutMinutes } = config.schedules.spaces;
  const source = new CatalogAnnotationsSource({
    catalog,
    auth,
    organizations: config.organizations,
    timeoutMs: timeoutMinutes * 60_000,
  });
  let retries = 0;
  await scheduler.scheduleTask({
    id: ANNOTATIONS_TASK_ID,
    scope: 'local',
    frequency: { minutes: frequencyMinutes },
    timeout: { minutes: timeoutMinutes },
    fn: async signal => {
      const state = await source.refresh(signal);
      report(logger, state);
      if (!state.fetchedAt && retries < FIRST_READ_RETRIES_MS.length) {
        setTimeout(() => {
          // The task may be running or gone: the next period reads anyway.
          scheduler.triggerTask(ANNOTATIONS_TASK_ID).catch(() => undefined);
        }, FIRST_READ_RETRIES_MS[retries++]).unref();
      }
    },
  });
  return source;
}
