/**
 * The REST API `/api/apigee-explorer/v1` (LOT-011). Read only, from the stored snapshot and the sources in memory: no
 * request calls Google or the catalog. Every route but health checks `apigee-explorer.read`. Contracts, inputs and
 * answers: `api/rest.ts` of `-common`, `openapi.json`.
 */
import type {
  HttpAuthService,
  LoggerService,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  CandidateCache,
  TRAFFIC,
  usageReport,
  windowsOf,
} from './service/usage';
import type { UsageStore } from './store/usageStore';
import {
  ApigeeExplorerConfig,
  apigeeExplorerReadPermission,
  apigeeExplorerRefreshPermission,
  refreshAcceptedSchema,
  refreshRunSchema,
  RefreshScope,
  ConfigSection,
  DataStatus,
  DEFAULT_PAGE_LIMIT,
  DriftReason,
  driftSummaryResponseSchema,
  driftUnplacedResponseSchema,
  Freshness,
  inventoryResponseSchema,
  MAX_PAGE_LIMIT,
  OrganizationConfig,
  proxyResponseSchema,
  Sources,
  spaceDriftResponseSchema,
  usageResponseSchema,
  DormancySeverity,
  spaceMatrixResponseSchema,
  spacesResponseSchema,
  SpacesDocument,
  StatusResponse,
  statusResponseSchema,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { createRateLimit } from './refresh/rateLimit';
import type { RefreshService } from './refresh/service';
import type { createCiVerifier } from './refresh/verifier';
import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { CatalogAnnotationsState } from './sources/catalogAnnotations';
import type { DocumentState } from './sources/documentSource';
import {
  countsOf,
  desiredSummary,
  driftStatus,
  deviationsFirst,
  DriftService,
  findingReasons,
  placedFor,
  placeFindings,
  proxyOfFinding,
  whyNotClear,
} from './service/drift';
import { freshnessOf } from './service/freshness';
import { key, NO_SPACES, OrganizationView, ViewCache } from './service/views';
import type { StorageProblem } from './store/database';
import type { SnapshotStore } from './store/snapshotStore';

export type CollectorOffReason = NonNullable<
  StatusResponse['collector']['reason']
>;

export interface RouterOptions {
  /** Absent: the plugin is not configured. */
  config?: ApigeeExplorerConfig;
  invalidSections: ConfigSection[];
  invalidKeys: string[];
  logger: LoggerService;
  httpAuth: HttpAuthService;
  permissions: PermissionsService;
  storage: {
    store?: SnapshotStore;
    /** Where the traffic is kept; absent with no database. */
    usage?: UsageStore;
    problem?: StorageProblem;
  };
  /** Absent: no storage, or no organisation. */
  drift?: DriftService;
  /** Why the inventory is not collected; absent: it is. */
  collectorOff?: CollectorOffReason;
  /** A demo was asked for and is not served: why, in words for the pages. */
  demoProblem?: string;
  refresh?: RefreshRoutes;
  spaces?: () => DocumentState<SpacesDocument>;
  annotations?: () => CatalogAnnotationsState;
  now?: () => Date;
}

const SPACES_HELP =
  'No Space is declared. There are two ways: list the Spaces in a spaces.json file named by apigeeExplorer.sources.spaces, ' +
  'or annotate a System of the catalog with apigee.googleapis.com/space and name its proxies with ' +
  'apigee.googleapis.com/proxy-name on that System or on its members (HOW_TO_INTEGRATE.md).';
/** Source errors and warnings shown in the status. */
const SHOWN_ISSUES = 20;

const SPACE_ID = /^[a-zA-Z0-9]([a-zA-Z0-9._-]{0,61}[a-zA-Z0-9])?$/;
const PROXY_NAME = /^[^\s\p{C}]{1,255}$/u;

const digits = z.string().regex(/^\d{1,15}$/);
const listQuery = z.strictObject({
  organization: z.string().min(1).max(255).optional(),
  limit: digits.refine(v => Number(v) > 0).optional(),
  offset: digits.optional(),
});
const proxyQuery = listQuery.pick({ organization: true });

class OrganizationRequired extends InputError {
  constructor(readonly organizations: string[]) {
    super('Several organisations are configured: set "organization"');
  }
}

function input<T>(schema: z.ZodType<T>, value: unknown, name?: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    // Names of parameters only, never their values.
    const names = parsed.error.issues.map(i =>
      i.code === 'unrecognized_keys'
        ? 'unknown parameter'
        : name ?? i.path.join('.'),
    );
    throw new InputError(`Invalid parameter: ${names.join(', ')}`);
  }
  return parsed.data;
}

function pageOf<T>(
  items: readonly T[],
  query: { limit?: string; offset?: string },
) {
  const limit = Math.min(
    query.limit === undefined ? DEFAULT_PAGE_LIMIT : Number(query.limit),
    MAX_PAGE_LIMIT,
  );
  const offset = Number(query.offset ?? 0);
  return {
    items: items.slice(offset, offset + limit),
    page: { limit, offset, total: items.length },
  };
}

const bounded = <T>(items: readonly T[]) => items.slice(0, MAX_PAGE_LIMIT);

function annotationsStatus(
  state: CatalogAnnotationsState | undefined,
): Sources['annotations']['status'] {
  if (!state) return 'off';
  if (state.annotations) return state.stale ? 'stale' : 'ok';
  return state.stale ? 'unavailable' : 'loading';
}

/** How long an answer waits for the drift. */
const DRIFT_WAIT_MS = 5_000;

async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('the drift took too long');
      error.name = 'TimeoutError';
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface RefreshRoutes {
  service: RefreshService;
  /** Present when at least one CI caller is configured. */
  verify?: ReturnType<typeof createCiVerifier>;
  /** Refused requests of the CI route, by address: past it they are answered 429 and no longer logged. */
  refusals: ReturnType<typeof createRateLimit>;
  /** Requests of the users' route, by user. */
  users: ReturnType<typeof createRateLimit>;
}

const refreshQuery = z.strictObject({
  scope: z.enum(['inventory', 'spaces', 'desired-state', 'usage']),
});

export function createRouter(options: RouterOptions): Router {
  const { config, logger, httpAuth, permissions, storage, collectorOff } =
    options;
  const organizations = config?.organizations ?? [];
  const now = options.now ?? (() => new Date());
  const views = new ViewCache(config?.annotations.lifecycleExceptions ?? false);

  const sourcesInvalid = options.invalidSections.includes('sources');

  /**
   * The two sources as they are now. A request takes them once, before anything it waits for, and answers from that
   * alone: a source that ends a read meanwhile shows in the next answer, never in half of this one.
   */
  function capture() {
    const file = options.spaces?.();
    const catalog = options.annotations?.();
    const fileStatus = file?.status ?? 'not-configured';
    const claims = annotationsStatus(catalog);
    const sources: Sources = {
      spaces: {
        status: sourcesInvalid ? 'invalid-configuration' : fileStatus,
        fetchedAt: file?.fetchedAt,
      },
      annotations: { status: claims, fetchedAt: catalog?.fetchedAt },
    };

    // `spaces.json`, when one is configured and none was read yet, or when its configuration is invalid: nothing is
    // concluded about the placements.
    let fileMissing: DataStatus | undefined;
    if (sourcesInvalid) fileMissing = 'unavailable';
    else if (fileStatus !== 'not-configured' && !file?.document) {
      fileMissing = fileStatus === 'loading' ? 'collecting' : 'unavailable';
    }
    // The annotation claims, when they were never read.
    let claimsMissing: DataStatus | undefined;
    if (claims === 'loading') claimsMissing = 'collecting';
    else if (claims === 'unavailable') claimsMissing = 'unavailable';

    const document = file?.document ?? NO_SPACES;
    const claimsOf = (organization: string) =>
      catalog?.annotations?.byOrganization.get(organization);
    return {
      file,
      catalog,
      sources,
      document,
      claimsOf,
      fileMissing,
      claimsMissing,
      /** Why the Spaces sources are not all read. */
      missing: fileMissing ?? claimsMissing,
      /** Whether a Space is declared for one of these organisations: else why it cannot be told, or `no-spaces`. */
      declaredStatus(names: OrganizationConfig[]): DataStatus | undefined {
        if (
          document.spaces.length ||
          names.some(o => claimsOf(o.name)?.spaces.length)
        ) {
          return undefined;
        }
        return claimsMissing ?? 'no-spaces';
      },
    };
  }
  type Captured = ReturnType<typeof capture>;

  function selectOrganization(
    name: string | undefined,
  ): OrganizationConfig | undefined {
    if (!organizations.length) return undefined;
    if (name === undefined) {
      if (organizations.length === 1) return organizations[0];
      throw new OrganizationRequired(organizations.map(o => o.name));
    }
    const found = organizations.find(o => o.name === name);
    if (!found) throw new NotFoundError('Unknown organisation');
    return found;
  }

  interface Loaded {
    status: DataStatus;
    organization?: OrganizationConfig;
    freshness?: Freshness;
    view?: OrganizationView;
  }

  /**
   * The data of one organisation, or why there is none. With a Spaces source not read the status is never `ok`: the
   * Space routes keep what `spaces.json` alone says, and nothing when the file is the one missing; a proxy keeps what
   * Apigee says of it; the inventory, which a consumer may mirror, holds nothing.
   */
  async function load(
    seen: Captured,
    organization: OrganizationConfig | undefined,
    route: 'status' | 'spaces' | 'matrix' | 'proxy' | 'inventory',
  ): Promise<Loaded> {
    if (!organization) return { status: 'not-configured' };
    const { store } = storage;
    if (!store) return { status: 'unavailable', organization };
    try {
      const lastRun = await store.lastRun('inventory', organization.name);
      const view = await views.get(
        store,
        organization,
        seen.document,
        seen.claimsOf(organization.name),
      );
      const freshness = freshnessOf({
        organization,
        stored: view?.stored ?? {
          staleEnvironments: [],
          failedEnvironments: [],
        },
        lastRun,
        collecting: !collectorOff,
        schedule: config!.schedules.inventory,
        now: now(),
      });
      const loaded = { organization, freshness };
      const missing = route === 'status' ? undefined : seen.missing;
      let early: DataStatus | undefined;
      if (route === 'spaces') {
        early = seen.fileMissing ?? seen.declaredStatus([organization]);
      } else if (route === 'matrix') {
        early = seen.fileMissing;
      } else if (route === 'inventory') {
        early = missing;
      }
      if (early) return { status: early, ...loaded };
      if (!view) {
        return {
          status: missing ?? (collectorOff ? 'not-configured' : 'collecting'),
          ...loaded,
        };
      }
      return { status: missing ?? 'ok', ...loaded, view };
    } catch (error) {
      logger.warn(
        `The stored inventory cannot be read (${(error as Error)?.name})`,
      );
      return { status: 'unavailable', organization };
    }
  }

  const head = (seen: Captured, loaded: Loaded) => ({
    status: loaded.status,
    organization: loaded.organization?.name,
    freshness: loaded.freshness,
    sources: seen.sources,
    revision: loaded.view?.revision,
  });

  async function authorize(req: Request, allow: Array<'user' | 'service'>) {
    const credentials = await httpAuth.credentials(req, { allow });
    const [decision] = await permissions.authorize(
      [{ permission: apigeeExplorerReadPermission }],
      { credentials },
    );
    if (decision.result !== AuthorizeResult.ALLOW) {
      throw new NotAllowedError('Not allowed to read the Apigee explorer');
    }
  }

  const router = express.Router();

  const refresh = options.refresh;
  if (refresh) mountRefresh(router, refresh);

  function get<T>(
    path: string,
    schema: z.ZodType<T>,
    answer: (req: Request) => Promise<T>,
    allow: Array<'user' | 'service'> = ['user', 'service'],
  ) {
    router.get(path, (req: Request, res: Response, next) => {
      authorize(req, allow)
        .then(() => answer(req))
        .then(body => res.json(schema.parse(body)))
        .catch(next);
    });
  }

  /**
   * The refresh routes (#30). Nothing here reads a body, and none is accepted. The route of the CI is the only one of
   * the plugin, with /v1/health, that Backstage does not authenticate: its caller is checked here, by its own token,
   * and every refusal is answered the same; the reason goes to the log of the backend alone.
   */
  function mountRefresh(target: Router, on: RefreshRoutes) {
    const hasBody = (req: Request) =>
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.headers['content-length'] ?? 0) !== 0;
    const later = (res: Response, seconds: number) => {
      res
        .status(429)
        .set('Retry-After', String(seconds))
        .json({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Try later',
            // A page on another origin cannot read the header.
            details: { retryAfterSeconds: seconds },
          },
        });
    };
    // Only what is refused counts: a valid token is never turned away for what others sent.
    const refused = (req: Request, res: Response, reason: string) => {
      if (!on.refusals(req.ip ?? '')) {
        later(res, 60);
        return;
      }
      logger.warn(`Refresh refused: ${reason}`);
      res.status(401).json({ error: { code: 'REFUSED', message: 'Refused' } });
    };
    const scopeOf = (req: Request): RefreshScope => {
      const { scope } = input(refreshQuery, req.query);
      if (!on.service.scopes().includes(scope)) {
        throw new InputError(
          `This backend cannot read "${scope}" again; it can: ${on.service
            .scopes()
            .join(', ')}`,
        );
      }
      if (!config?.refresh.allowedScopes.includes(scope)) {
        throw new NotAllowedError(
          `The scope "${scope}" is not in apigeeExplorer.refresh.allowedScopes`,
        );
      }
      return scope;
    };
    const accept = async (
      res: Response,
      scope: RefreshScope,
      token?: { id: string; expiresAt: Date },
    ) => {
      const answer = await on.service.request(scope, token);
      if (answer.kind === 'too-soon') {
        later(res, answer.retryAfterSeconds);
        return;
      }
      res.status(202).json(
        refreshAcceptedSchema.parse({
          runId: answer.runId,
          coalesced: answer.coalesced,
        }),
      );
      // Not waited for: the answer says it is asked, the run says how it ended.
      on.service
        .tick(scope)
        .catch(error =>
          logger.warn(`Refresh not run yet (${(error as Error)?.name})`),
        );
    };

    const verify = on.verify;
    if (verify) {
      target.post('/v1/refresh/ci', (req: Request, res: Response, next) => {
        const handle = async () => {
          if (hasBody(req)) return refused(req, res, 'a body');
          const [scheme, token, more] = (req.headers.authorization ?? '').split(
            ' ',
          );
          const verdict = await verify(
            scheme.toLowerCase() === 'bearer' && !more ? token : undefined,
          );
          if (!verdict.ok) return refused(req, res, verdict.reason);
          const scope = scopeOf(req);
          logger.info(`Refresh of ${scope} asked by a ${verdict.provider} job`);
          return accept(res, scope, {
            id: verdict.tokenId,
            expiresAt: verdict.expiresAt,
          });
        };
        handle().catch(next);
      });
    }

    const allowed = async (req: Request) => {
      const credentials = await httpAuth.credentials(req, { allow: ['user'] });
      const [decision] = await permissions.authorize(
        [{ permission: apigeeExplorerRefreshPermission }],
        { credentials },
      );
      if (decision.result !== AuthorizeResult.ALLOW) {
        throw new NotAllowedError('Not allowed to refresh the Apigee explorer');
      }
      return credentials.principal.userEntityRef;
    };
    target.post('/v1/refresh', (req: Request, res: Response, next) => {
      const handle = async () => {
        const user = await allowed(req);
        if (!on.users(user)) return later(res, 60);
        if (hasBody(req)) throw new InputError('No body is accepted');
        return accept(res, scopeOf(req));
      };
      handle().catch(next);
    });
    target.get('/v1/runs/:id', (req: Request, res: Response, next) => {
      const handle = async () => {
        await allowed(req);
        const id = input(z.string().uuid(), req.params.id, 'id');
        const run = await on.service.get(id);
        if (!run) throw new NotFoundError('Unknown run');
        res.json(refreshRunSchema.parse(run));
      };
      handle().catch(next);
    });
  }

  // Liveness only, and public (SUITE.md §5). `/health` is the path of earlier releases, behind the default policy.
  router.get(['/health', '/v1/health'], (_req, res) => {
    res.json({ status: 'ok' });
  });

  /** What to do about a status, never asking for a key that is there and invalid. */
  function helpOf(status: DataStatus): string | undefined {
    const help = [];
    if (status !== 'ok' && options.invalidKeys.length) {
      help.push(
        `Invalid configuration, fix: ${options.invalidKeys
          .slice(0, SHOWN_ISSUES)
          .join(', ')} (the backend log says what is allowed there).`,
      );
    }
    if (status === 'no-spaces') help.push(SPACES_HELP);
    return help.join(' ') || undefined;
  }

  /** What this caller may ask to read again; nothing for a service, or without the permission. */
  async function refreshOffered(req: Request) {
    if (!refresh) return undefined;
    try {
      const credentials = await httpAuth.credentials(req, { allow: ['user'] });
      const [decision] = await permissions.authorize(
        [{ permission: apigeeExplorerRefreshPermission }],
        { credentials },
      );
      if (decision.result !== AuthorizeResult.ALLOW) return undefined;
    } catch {
      // A service, or a permission backend that does not answer: the action is not offered, the status is.
      return undefined;
    }
    return {
      scopes: refresh.service
        .scopes()
        .filter(s => config?.refresh.allowedScopes.includes(s)),
    };
  }

  get('/v1/status', statusResponseSchema, async req => {
    input(z.strictObject({}), req.query);
    const seen = capture();
    const { file, catalog } = seen;
    const short = seen.sources;
    const warnings = catalog?.annotations?.warnings ?? [];
    const states = await Promise.all(
      organizations.map(o => load(seen, o, 'status')),
    );
    const worst = (wanted: DataStatus) =>
      states.some(s => s.status === wanted) ? wanted : undefined;
    const status: DataStatus = organizations.length
      ? worst('unavailable') ??
        seen.missing ??
        seen.declaredStatus(organizations) ??
        worst('collecting') ??
        worst('not-configured') ??
        'ok'
      : 'not-configured';
    let storageStatus: StatusResponse['storage']['status'] = 'not-used';
    if (organizations.length) {
      storageStatus = storage.store ? 'ok' : 'unavailable';
    }
    return {
      status,
      refresh: await refreshOffered(req),
      configured: Boolean(config),
      demo: config?.demo ?? false,
      demoProblem: options.demoProblem,
      invalidSections: options.invalidSections,
      invalidKeys: bounded(options.invalidKeys),
      storage: { status: storageStatus, reason: storage.problem },
      collector: { enabled: !collectorOff, reason: collectorOff },
      usage: { enabled: config?.usage.enabled ?? false },
      organizations: organizations.map((o, i) => ({
        name: o.name,
        environments: o.environments,
        freshness: states[i].freshness,
        desiredState:
          options.drift && desiredSummary(options.drift.desired(o.name)),
      })),
      sources: {
        spaces: {
          ...short.spaces,
          checkedAt: file?.checkedAt,
          errorClass: file?.errorClass,
          errorCount: file?.errors.length ?? 0,
          errors: (file?.errors ?? [])
            .slice(0, SHOWN_ISSUES)
            .map(({ path, message }) => ({ path, message })),
          warningCount: file?.warnings.length ?? 0,
        },
        annotations: {
          ...short.annotations,
          checkedAt: catalog?.checkedAt,
          errorClass: catalog?.errorClass,
          warningCount:
            warnings.length + (catalog?.annotations?.omittedWarnings ?? 0),
          warnings: warnings.slice(0, SHOWN_ISSUES),
        },
      },
      help: helpOf(status),
    };
  });

  get('/v1/spaces', spacesResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'spaces',
    );
    // `no-spaces` and the other states come with no view: nothing is listed with them.
    const { view } = loaded;
    const { items, page } = pageOf(
      [...(view?.spaces.values() ?? [])].map(s => s.summary),
      query,
    );
    const conflicts = view?.resolution.conflicts ?? [];
    // A proxy is in no Space only once every configured source was read.
    const unassigned =
      loaded.status === 'ok' ? view?.resolution.unassigned : undefined;
    const ignored = view
      ? view.claims.ignoredExceptions.filter(e => {
          const at = view.proxyRows.get(e.proxy)?.space?.status;
          return at === 'unassigned' || at === 'conflict';
        })
      : [];
    return {
      ...head(seen, loaded),
      spaces: items,
      conflicts: bounded(conflicts),
      conflictCount: conflicts.length,
      unassigned: unassigned && bounded(unassigned),
      unassignedCount: unassigned?.length,
      ignoredExceptions: bounded(ignored),
      ignoredExceptionCount: ignored.length,
      page,
    };
  });

  function restrictionOf(seen: Captured, view: OrganizationView, id: string) {
    const allowed = view.spaces.get(id)!.summary.allowedEnvironments;
    if (!allowed) return undefined;
    const { restriction, resolution } = view;
    const findings = restriction.findings.filter(f => key(f.space) === id);
    const notCheckedProxies = resolution.conflicts
      .filter(c => c.spaces.some(s => key(s) === id))
      .map(c => ({ proxy: c.proxy, reason: 'conflict' as const }));
    return {
      allowedEnvironments: allowed,
      // A source not read may hold proxies of this Space.
      coverage:
        notCheckedProxies.length || seen.missing
          ? ('partial' as const)
          : restriction.coverage,
      notCheckedEnvironments: restriction.notCheckedEnvironments,
      notCheckedProxies: bounded(notCheckedProxies),
      findings: bounded(findings),
      findingCount: findings.length,
      warnings: bounded(restriction.warnings.filter(w => key(w.space) === id)),
    };
  }

  function overridesOf(view: OrganizationView, id: string) {
    const inSpace = new Set([
      ...view.spaces.get(id)!.rows.map(r => r.name),
      ...view.resolution.conflicts
        .filter(c => c.spaces.some(s => key(s) === id))
        .map(c => c.proxy),
    ]);
    const { overridden, joined, ignoredExceptions } = view.claims;
    return {
      overridden: bounded(
        overridden.filter(
          o => key(o.space) === id || o.claimedSpaces.some(s => key(s) === id),
        ),
      ),
      joined: bounded(joined.filter(j => key(j.space) === id)),
      ignoredExceptions: bounded(
        ignoredExceptions.filter(e => inSpace.has(e.proxy)),
      ),
    };
  }

  function staleOf(
    view: OrganizationView,
    wanted: (kind: string, name: string) => boolean,
  ) {
    return bounded(
      view.stored.staleEnvironments.flatMap(e =>
        e.deployments
          .filter(d => wanted(d.kind, d.name))
          .map(d => ({
            environment: e.environment,
            collectedAt: e.collectedAt,
            kind: d.kind,
            name: d.name,
            revision: d.revision,
          })),
      ),
    );
  }

  /**
   * The drift of the organisation of a loaded answer; absent when no desired state is configured for it. A drift that
   * cannot be had is `unavailable` and never fails the rest of the answer.
   */
  async function driftOf(loaded: Loaded, seen: Captured) {
    const { drift } = options;
    const name = loaded.organization?.name;
    if (!drift || !name) return undefined;
    const state = drift.desired(name);
    if (state.status === 'not-configured') return undefined;
    let result: Awaited<ReturnType<typeof drift.evaluate>> | undefined;
    try {
      // The whole wait is bounded, whatever each statement and the pool take.
      result = await within(drift.evaluate(name, state), DRIFT_WAIT_MS);
    } catch (error) {
      logger.warn(`The drift cannot be had (${(error as Error)?.name})`);
    }
    const report = result?.evaluation?.report;
    const deviations = report?.deviations ?? [];
    const { freshness } = loaded;
    const status = driftStatus(loaded.status, result);
    const complete =
      !deviations.includes('inventory-incomplete') &&
      !report?.notCheckedEnvironments.length &&
      freshness?.coverage === 'complete';
    return {
      report,
      status,
      head: {
        status,
        organization: name,
        freshness,
        desired: desiredSummary(state),
        evaluation: {
          evaluatedAt: result?.evaluation?.evaluatedAt,
          observedAt: result?.evaluation?.observedAt,
          desiredGeneratedAt: report?.desiredState.generatedAt,
          outdated: result?.outdated ?? false,
          failedAt: result?.failedAt,
          errorClass: result?.errorClass,
        },
        deviations,
        warnings: [
          ...(report?.warnings ?? []),
          ...(report?.findings.some(f => f.notCompared)
            ? ['operation-groups-not-compared' as const]
            : []),
        ],
        coverage: complete ? ('complete' as const) : ('partial' as const),
        notCheckedEnvironments: report?.notCheckedEnvironments ?? [],
        apiProducts: report?.apiProducts,
      },
      /** Why "nothing differs" may not be said, before the findings in question are counted. */
      reasons: whyNotClear({
        status,
        now: now().getTime(),
        result,
        desired: state,
        freshness,
        sources: seen.sources,
        invalidSections: options.invalidSections,
        schedules: config!.schedules,
      }),
    };
  }
  type Drift = NonNullable<Awaited<ReturnType<typeof driftOf>>>;

  /** The findings of the report, each in the Spaces that hold it. */
  const placementOf = (drift: Drift, seen: Captured, view: OrganizationView) =>
    drift.report
      ? placedFor(
          drift.report,
          view,
          seen.claimsOf(drift.head.organization)?.spaces,
        )
      : placeFindings([], view, seen.claimsOf(drift.head.organization)?.spaces);

  /** `allClear` with its reasons: the one is true when there is none of the other. */
  const verdict = (reasons: DriftReason[]) => ({
    allClear: !reasons.length,
    reasons,
  });

  function matrixDrift(
    drift: Drift,
    seen: Captured,
    view: OrganizationView,
    id: string,
    rows: OrganizationView['matrix']['rows'],
  ) {
    const shown = new Set(rows.map(r => `${r.kind}\n${r.name}`));
    const { own, shared } = placementOf(drift, seen, view).spaces.get(id)!;
    return {
      status: drift.status,
      deviations: drift.head.deviations,
      ...verdict([
        ...drift.reasons,
        ...findingReasons(countsOf(own), countsOf(shared)),
      ]),
      cells: (drift.report?.findings ?? []).flatMap(f =>
        (f.resourceType === 'proxy' || f.resourceType === 'sharedFlow') &&
        f.environment !== null &&
        shown.has(`${f.resourceType}\n${f.name}`)
          ? [
              {
                kind: f.resourceType,
                name: f.name,
                environment: f.environment,
                finding: f.kind,
                ...(f.kind === 'unknown' && f.reason
                  ? { reason: f.reason }
                  : {}),
              },
            ]
          : [],
      ),
    };
  }

  /** An answer of a drift route with nothing compared. */
  const noDrift = (status: DataStatus) => ({
    status,
    deviations: [],
    warnings: [],
    coverage: 'partial' as const,
    notCheckedEnvironments: [],
    ...verdict([
      status === 'not-configured'
        ? ('not-configured' as const)
        : ('not-ok' as const),
    ]),
  });

  get('/v1/spaces/:id/drift', spaceDriftResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const id = key(input(z.string().regex(SPACE_ID), req.params.id, 'id'));
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'matrix',
    );
    const { view } = loaded;
    const nothing = {
      sources: seen.sources,
      findings: [],
      page: pageOf([], query).page,
    };
    const drift = view && (await driftOf(loaded, seen));
    // A Space of which only declared proxies are left has drift and no matrix.
    const space = drift && placementOf(drift, seen, view).spaces.get(id);
    if (view && !space && !view.spaces.has(id)) {
      if (seen.missing) return { ...noDrift(seen.missing), ...nothing };
      throw new NotFoundError('Unknown Space');
    }
    if (!view || !drift || !space) {
      // With a view and no drift: no desired state is configured.
      return {
        ...noDrift(view ? 'not-configured' : loaded.status),
        organization: loaded.organization?.name,
        freshness: loaded.freshness,
        ...nothing,
      };
    }
    const { own, shared } = space;
    const { items, page } = pageOf(deviationsFirst([...own, ...shared]), query);
    const counts = drift.report && countsOf(own);
    const sharedCounts = drift.report && countsOf(shared);
    const summary = view.spaces.get(id)?.summary;
    const definition = view.document.spaces.find(s => key(s.id) === id);
    return {
      ...drift.head,
      sources: seen.sources,
      space: {
        id: summary?.id ?? definition?.id ?? id,
        title: summary?.title ?? definition?.title,
      },
      findings: items,
      counts,
      sharedCounts,
      page,
      ...verdict([
        ...drift.reasons,
        ...findingReasons(countsOf(own), countsOf(shared)),
      ]),
    };
  });

  const usageQuery = listQuery.extend({
    severity: z.enum(['info', 'low', 'medium', 'high']).optional(),
  });

  const candidateCache = new CandidateCache();

  /** The exceptions by annotation that two entities disagree on, or that come from outside the Space. */
  const notApplied = (view: OrganizationView) =>
    view.claims.ignoredExceptions.flatMap(e => {
      if (e.reason === 'conflicting') {
        return [
          {
            proxy: e.proxy,
            cause: `the exception annotations of ${e.other} and ${e.entity} disagree: keep one`,
          },
        ];
      }
      return e.reason === 'outside-space'
        ? [
            {
              proxy: e.proxy,
              cause: `the exception annotation of ${e.entity} is outside the Space of ${e.proxy}`,
            },
          ]
        : [];
    });

  /** The traffic of the proxies `names` picks, or why there is none. */
  async function usage(
    query: z.infer<typeof listQuery>,
    route: 'matrix' | 'proxy',
    pick: (view: OrganizationView) => ReadonlySet<string>,
    lowest?: DormancySeverity,
  ) {
    const organization = selectOrganization(query.organization);
    const seen = capture();
    const loaded = await load(seen, organization, route);
    const rules = (config?.dormancy.rules ?? []).map(
      ({ id, windowDays, severity }) => ({ id, windowDays, severity }),
    );
    const nothing = {
      organization: organization?.name,
      demo: config?.demo || undefined,
      traffic: TRAFFIC,
      windows: config ? windowsOf(config) : [],
      rules,
      environments: [],
      proxies: [],
      inventory: 'partial' as const,
      undefinedExceptionClasses: [],
      silencedBy: [],
      page: pageOf([], query).page,
    };
    if (!config?.usage.enabled) {
      return { status: 'disabled' as const, ...nothing };
    }
    if (!organization) return { status: 'not-configured' as const, ...nothing };
    if (!storage.usage) return { status: 'unavailable' as const, ...nothing };
    const { view } = loaded;
    if (!view) {
      const status =
        loaded.status === 'unavailable' ? 'unavailable' : 'collecting';
      return { status: status as 'unavailable' | 'collecting', ...nothing };
    }
    // A source that is late or lost may hold an exception nobody sees: nothing is concluded then. The catalog
    // counts only where exceptions by annotation are on.
    const { spaces, annotations } = seen.sources;
    const byAnnotation = config.annotations.lifecycleExceptions;
    const exceptionsRead =
      ['ok', 'not-configured'].includes(spaces.status) &&
      (!byAnnotation || ['ok', 'off'].includes(annotations.status));
    const { offset, limit } = pageOf([], query).page;
    const report = await usageReport({
      config,
      organization: organization.name,
      view,
      store: storage.usage,
      names: pick(view),
      exceptionsRead,
      unreadable: byAnnotation
        ? [
            ...(seen.claimsOf(organization.name)?.unreadableExceptions ?? []),
            ...notApplied(view),
          ]
        : [],
      lost: byAnnotation
        ? seen.claimsOf(organization.name)?.lostExceptions ?? []
        : [],
      freshness: loaded.freshness,
      cache: candidateCache,
      lowest,
      offset,
      limit,
      now: now(),
    });
    return {
      ...nothing,
      status: 'ok' as const,
      environments: report.environments,
      proxies: report.proxies,
      inventory: report.inventory,
      inventoryReadAt: report.inventoryReadAt,
      silencedBy: report.silencedBy,
      undefinedExceptionClasses: report.undefinedExceptionClasses,
      page: { limit, offset, total: report.total },
    };
  }

  get('/v1/spaces/:id/usage', usageResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const id = key(input(z.string().regex(SPACE_ID), req.params.id, 'id'));
    return usage(query, 'matrix', view => {
      const space = view.spaces.get(id);
      if (!space) throw new NotFoundError('Unknown Space');
      return new Set(
        space.rows.filter(r => r.kind === 'proxy').map(r => r.name),
      );
    });
  });

  get('/v1/usage/proxies/:name', usageResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const name = input(z.string().min(1).max(255), req.params.name, 'name');
    return usage(query, 'proxy', () => new Set([name]));
  });

  get('/v1/usage/candidates', usageResponseSchema, async req => {
    const { severity, ...query } = input(usageQuery, req.query);
    return usage(
      query,
      'proxy',
      view => new Set(view.proxyRows.keys()),
      severity ?? 'info',
    );
  });

  get('/v1/drift/unplaced', driftUnplacedResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'matrix',
    );
    const { view } = loaded;
    const drift = view && (await driftOf(loaded, seen));
    if (!view || !drift) {
      return {
        ...noDrift(view ? 'not-configured' : loaded.status),
        organization: loaded.organization?.name,
        freshness: loaded.freshness,
        sources: seen.sources,
        findings: [],
        page: pageOf([], query).page,
      };
    }
    const { outside } = placementOf(drift, seen, view);
    const { items, page } = pageOf(deviationsFirst(outside), query);
    return {
      ...drift.head,
      sources: seen.sources,
      findings: items,
      counts: drift.report && countsOf(outside),
      page,
      ...verdict([...drift.reasons, ...findingReasons(countsOf(outside))]),
    };
  });

  get('/v1/drift/summary', driftSummaryResponseSchema, async req => {
    const query = input(proxyQuery, req.query);
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'matrix',
    );
    const { view } = loaded;
    const nothing = {
      sources: seen.sources,
      byEnvironment: [],
      bySpace: [],
      unusedExclusions: [],
    };
    const drift = view && (await driftOf(loaded, seen));
    if (!view || !drift) {
      return {
        ...noDrift(view ? 'not-configured' : loaded.status),
        organization: loaded.organization?.name,
        freshness: loaded.freshness,
        ...nothing,
      };
    }
    const { report } = drift;
    if (!report)
      return { ...drift.head, ...nothing, ...verdict(drift.reasons) };
    const { spaces, outside } = placementOf(drift, seen, view);
    return {
      ...drift.head,
      sources: seen.sources,
      counts: {
        total: report.counts.deviations,
        byKind: report.counts.byKind,
      },
      byEnvironment: report.counts.byEnvironment,
      bySpace: [...spaces].map(([id, { own }]) => ({
        space: view.spaces.get(id)?.summary.id ?? id,
        counts: countsOf(own),
      })),
      outsideSpaces: countsOf(outside),
      unusedExclusions: report.unusedExclusions,
      ...verdict([...drift.reasons, ...findingReasons(report.counts.byKind)]),
    };
  });

  get('/v1/spaces/:id/matrix', spaceMatrixResponseSchema, async req => {
    const query = input(listQuery, req.query);
    const id = key(input(z.string().regex(SPACE_ID), req.params.id, 'id'));
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'matrix',
    );
    const { view } = loaded;
    const none = {
      ...head(seen, loaded),
      page: pageOf([], query).page,
      conflicts: [],
      staleDeployments: [],
    };
    if (!view) return none;
    const space = view.spaces.get(id);
    if (!space) {
      // It may be declared by an annotation that was not read yet.
      const { missing } = seen;
      if (missing) return { ...none, status: missing };
      throw new NotFoundError('Unknown Space');
    }
    const { items, page } = pageOf(space.rows, query);
    const drift = await driftOf(loaded, seen);
    const shown = new Set(items.map(r => `${r.kind}\n${r.name}`));
    return {
      ...head(seen, loaded),
      space: space.summary,
      matrix: {
        ...view.matrix,
        unlisted: bounded(view.matrix.unlisted),
        rows: items,
      },
      page,
      conflicts: bounded(
        view.resolution.conflicts.filter(c =>
          c.spaces.some(s => key(s) === id),
        ),
      ),
      environmentRestriction: restrictionOf(seen, view, id),
      drift: drift && matrixDrift(drift, seen, view, id, items),
      overrides: overridesOf(view, id),
      staleDeployments: staleOf(view, (kind, name) =>
        shown.has(`${kind}\n${name}`),
      ),
    };
  });

  /** The class of `spaces.json` for the Space that holds the proxy, else the accepted annotation. */
  function exceptionOf(view: OrganizationView, proxy: string, space?: string) {
    const declared = view.document.spaces
      .find(s => space !== undefined && key(s.id) === key(space))
      ?.proxies?.find(p => p.name === proxy)?.lifecycleException;
    return (
      declared ??
      view.claims.lifecycleExceptions.find(e => e.proxy === proxy)?.exception
    );
  }

  function proxyOf(seen: Captured, view: OrganizationView, name: string) {
    const row = view.proxyRows.get(name);
    if (!row) throw new NotFoundError('Unknown API proxy');
    const { snapshot } = view.stored;
    const info = snapshot.proxies.find(p => p.name === name);
    // With a source not read the placement is unknown, the rest of the proxy is not. What `spaces.json` alone places
    // stands without the catalog; nothing stands without the file, which would win.
    const source = view.resolution.bySpace
      .flatMap(s => s.proxies)
      .find(p => p.name === name)?.source;
    const conflict = view.resolution.conflicts.find(c => c.proxy === name);
    const byFile = (conflict?.layer ?? source ?? 'annotation') !== 'annotation';
    const known = !seen.fileMissing && (byFile || !seen.claimsMissing);
    const placed = known ? row.space : undefined;
    const spaceId = placed?.status === 'assigned' ? placed.space : undefined;
    const space =
      spaceId === undefined ? undefined : view.spaces.get(key(spaceId));
    let restriction;
    if (placed?.status === 'conflict') {
      restriction = { status: 'not-checked-conflict' as const };
    } else if (space?.summary.allowedEnvironments) {
      restriction = {
        status: 'checked' as const,
        allowedEnvironments: space.summary.allowedEnvironments,
        coverage: seen.missing
          ? ('partial' as const)
          : view.restriction.coverage,
        notCheckedEnvironments: view.restriction.notCheckedEnvironments,
        findings: view.restriction.findings.filter(f => f.proxy === name),
      };
    } else if (placed) {
      restriction = { status: 'not-restricted' as const };
    }
    const { space: _, ...withoutSpace } = row;
    return {
      name,
      listed: row.listed,
      revisions: (info?.revisions ?? []).slice(-MAX_PAGE_LIMIT),
      latestRevisionId: info?.latestRevisionId,
      createdAt: info?.createdAt,
      lastModifiedAt: info?.lastModifiedAt,
      environments: view.columns,
      row: placed ? row : withoutSpace,
      revisionInfo: bounded(
        snapshot.revisionInfo.filter(r => r.proxy === name),
      ),
      space: placed,
      spaceOwner: space?.summary.owner,
      placedBy: spaceId === undefined ? undefined : source,
      lifecycleException: placed ? exceptionOf(view, name, spaceId) : undefined,
      environmentRestriction: restriction,
      override: view.claims.overridden.find(o => o.proxy === name),
      ignoredExceptions: seen.fileMissing
        ? []
        : bounded(view.claims.ignoredExceptions.filter(e => e.proxy === name)),
      staleDeployments: staleOf(
        view,
        (kind, proxy) => kind === 'proxy' && proxy === name,
      ),
    };
  }

  get('/v1/proxies/:name', proxyResponseSchema, async req => {
    const query = input(proxyQuery, req.query);
    const name = input(z.string().regex(PROXY_NAME), req.params.name, 'name');
    const seen = capture();
    const loaded = await load(
      seen,
      selectOrganization(query.organization),
      'proxy',
    );
    const { view } = loaded;
    const drift = view && (await driftOf(loaded, seen));
    const findings = deviationsFirst(
      (drift?.report?.findings ?? []).filter(f => proxyOfFinding(f) === name),
    );
    // A proxy that is declared and that Apigee does not hold has findings and nothing else.
    const proxy =
      view && (view.proxyRows.has(name) || !findings.length)
        ? proxyOf(seen, view, name)
        : undefined;
    return {
      ...head(seen, loaded),
      proxy,
      drift: drift && {
        status: drift.status,
        deviations: drift.head.deviations,
        ...verdict([...drift.reasons, ...findingReasons(countsOf(findings))]),
        warnings: drift.head.warnings,
        findings: findings.slice(0, MAX_PAGE_LIMIT),
      },
    };
  });

  get(
    '/v1/inventory',
    inventoryResponseSchema,
    async req => {
      const query = input(listQuery, req.query);
      const seen = capture();
      const loaded = await load(
        seen,
        selectOrganization(query.organization),
        'inventory',
      );
      const { view } = loaded;
      const rows = [...(view?.proxyRows.values() ?? [])].sort((a, b) =>
        a.name < b.name ? -1 : 1,
      );
      const { items, page } = pageOf(rows, query);
      const ids = new Set(
        items.flatMap(r =>
          r.space?.status === 'assigned' ? [key(r.space.space)] : [],
        ),
      );
      return {
        ...head(seen, loaded),
        spaces: [...ids].sort().map(id => view!.spaces.get(id)!.summary),
        proxies: items.map(r => ({
          name: r.name,
          listed: r.listed,
          assignment: r.space!,
          deployedEnvironments: r.cells
            .filter(c => c.status === 'deployed')
            .map(c => c.environment),
        })),
        page,
      };
    },
    ['service'],
  );

  // Under `/v1` only: other paths of the plugin belong to the framework.
  router.use('/v1', (_req, _res, next) => {
    next(new NotFoundError('No such route'));
  });

  router.use(
    (error: unknown, _req: Request, res: Response, _next: unknown): void => {
      const { name, message, status } = (error ?? {}) as {
        name?: string;
        message?: string;
        status?: number;
      };
      const send = (code: number, body: object) => {
        res.status(code).json({ error: body });
      };
      if (error instanceof OrganizationRequired) {
        send(400, {
          code: 'INVALID_REQUEST',
          message,
          details: { organizations: error.organizations },
        });
      } else if (name === 'InputError') {
        send(400, { code: 'INVALID_REQUEST', message });
      } else if (name === 'NotAllowedError') {
        send(403, { code: 'FORBIDDEN', message: 'Not allowed' });
      } else if (name === 'NotFoundError') {
        send(404, { code: 'NOT_FOUND', message });
      } else if (name === 'AuthenticationError') {
        send(401, {
          code: 'UNAUTHENTICATED',
          message: 'Authentication required',
        });
      } else if (status === 400) {
        // A path that does not decode, refused by Express.
        send(400, { code: 'INVALID_REQUEST', message: 'Invalid request' });
      } else {
        logger.error(`A request failed (${name ?? 'unknown'})`);
        send(500, { code: 'INTERNAL', message: 'Internal error' });
      }
    },
  );

  return router;
}
