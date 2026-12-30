import { z } from 'zod';

/**
 * Contracts of the REST API `/api/apigee-explorer/v1` (LOT-011): the backend validates its inputs and its answers with
 * them, `openapi.json` of the backend package is generated from them, and the frontend and the catalog module type
 * their clients with them. Plain JSON: timestamps are RFC 3339 strings.
 */

/** Page size when `limit` is not given. @public */
export const DEFAULT_PAGE_LIMIT = 200;
/** Largest page, and the bound of every other list of an answer; a larger `limit` is clamped. @public */
export const MAX_PAGE_LIMIT = 1000;

/**
 * State of the data of an answer. `ok`: the data is there. `collecting`: nothing to serve yet. `not-configured`: no
 * organisation is configured, or the collector is off and nothing is stored. `no-spaces`: every source was read and
 * none declares a Space. `unavailable`: the database, a configured source, or its configuration cannot be read. With
 * a source not read yet or not readable, the answer is never `ok` (`sources` says which): what it holds is what is
 * known, and nothing absent from it is a fact.
 *
 * @public
 */
export const dataStatusSchema = z.enum([
  'ok',
  'collecting',
  'not-configured',
  'no-spaces',
  'unavailable',
]);
/** @public */
export type DataStatus = z.infer<typeof dataStatusSchema>;

const count = z.number().int().min(0);

/**
 * Why the data of an organisation is not to be read as complete and current. `outdated`: older than two periods and one
 * timeout of the inventory collector.
 *
 * @public
 */
export const freshnessWarningSchema = z.enum([
  'collector-off',
  'last-run-failed',
  'outdated',
  'partial',
  'environments-not-checked',
  'environments-stale',
]);
/** @public */
export type FreshnessWarning = z.infer<typeof freshnessWarningSchema>;

/** The last collection that ended. Its warnings are counted by code: their messages are only in the run log. */
export const lastRunSchema = z.object({
  status: z.enum(['succeeded', 'partial', 'failed', 'skipped']),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  errorClass: z.string().optional(),
  apiCalls: count.optional(),
  warningCounts: z.array(z.object({ code: z.string(), count })),
});

/** How old and how complete the stored inventory of an organisation is. @public */
export const freshnessSchema = z.object({
  collectedAt: z.string().optional(),
  coverage: z.enum(['complete', 'partial']).optional(),
  notCheckedEnvironments: z.array(z.string()),
  unlistedCount: count,
  staleEnvironments: z.array(
    z.object({
      environment: z.string(),
      collectedAt: z.string(),
      errorClass: z.string().optional(),
    }),
  ),
  failedEnvironments: z.array(
    z.object({ environment: z.string(), errorClass: z.string() }),
  ),
  lastRun: lastRunSchema.optional(),
  warnings: z.array(freshnessWarningSchema),
});
/** @public */
export type Freshness = z.infer<typeof freshnessSchema>;

const spacesSourceStatus = z.enum([
  'not-configured',
  'loading',
  'ok',
  'stale',
  'invalid-update',
  'too-large',
  'refused',
  /** `apigeeExplorer.sources` is invalid: whether a file is meant cannot be told. */
  'invalid-configuration',
]);
const annotationsStatus = z.enum([
  'off',
  'loading',
  'ok',
  'stale',
  'unavailable',
]);

/** State of the two Spaces sources. @public */
export const sourcesSchema = z.object({
  spaces: z.object({
    status: spacesSourceStatus,
    fetchedAt: z.string().optional(),
  }),
  annotations: z.object({
    status: annotationsStatus,
    fetchedAt: z.string().optional(),
  }),
});
/** @public */
export type Sources = z.infer<typeof sourcesSchema>;

const sourceDetails = z.object({
  spaces: sourcesSchema.shape.spaces.extend({
    checkedAt: z.string().optional(),
    errorClass: z.string().optional(),
    errorCount: count,
    errors: z.array(z.object({ path: z.string(), message: z.string() })),
    warningCount: count,
  }),
  annotations: sourcesSchema.shape.annotations.extend({
    checkedAt: z.string().optional(),
    errorClass: z.string().optional(),
    warningCount: count,
    warnings: z.array(
      z.object({
        code: z.string(),
        entity: z.string(),
        other: z.string().optional(),
      }),
    ),
  }),
});

const page = z.object({ limit: count, offset: count, total: count });
/** @public */
export type Page = z.infer<typeof page>;

const assignment = z.discriminatedUnion('status', [
  z.object({ status: z.literal('assigned'), space: z.string() }),
  z.object({ status: z.literal('unassigned') }),
  z.object({ status: z.literal('conflict'), spaces: z.array(z.string()) }),
]);

const names = z.array(z.string());
const revision = z.object({
  revision: z.string(),
  deployStartTime: z.string().optional(),
});
const cell = z.discriminatedUnion('status', [
  z.object({
    environment: z.string(),
    status: z.literal('deployed'),
    revisions: z.array(revision),
    sharedFlows: names.optional(),
    targetServers: names.optional(),
  }),
  z.object({ environment: z.string(), status: z.literal('absent') }),
  z.object({
    environment: z.string(),
    status: z.literal('unknown'),
    reason: z.enum(['environment-not-collected', 'inventory-incomplete']),
  }),
]);
const row = z.object({
  kind: z.enum(['proxy', 'sharedFlow']),
  name: z.string(),
  listed: z.boolean(),
  cells: z.array(cell),
  revisionSkew: z.enum(['yes', 'no', 'unknown']),
  proxyKeyValueMaps: names.optional(),
  space: assignment.optional(),
});
/** The `Matrix` DTO of `api/matrix.ts`; a test of the backend checks that nothing of it is dropped. */
const matrix = z.object({
  organization: z.string(),
  collectedAt: z.string(),
  coverage: z.enum(['complete', 'partial']),
  unlisted: names,
  notCheckedEnvironments: names,
  environments: z.array(
    z.object({
      name: z.string(),
      collected: z.boolean(),
      resources: z
        .object({
          targetServers: names,
          flowHooks: z.array(
            z.object({
              hookPoint: z.string(),
              sharedFlow: z.string().optional(),
            }),
          ),
          keyValueMaps: names,
        })
        .optional(),
    }),
  ),
  organizationKeyValueMaps: names,
  rows: z.array(row),
});

const spaceDescription = z.object({
  id: z.string(),
  declared: z.boolean(),
  title: z.string().optional(),
  description: z.string().optional(),
  owner: z.string().optional(),
  domain: z.string().optional(),
});

/** A Space of an organisation. @public */
export const spaceSummarySchema = spaceDescription.extend({
  allowedEnvironments: names.optional(),
  proxyCount: count,
  conflictCount: count,
  /** Deployments outside `allowedEnvironments`; absent without a restriction. */
  outsideAllowedCount: count.optional(),
});
/** @public */
export type SpaceSummary = z.infer<typeof spaceSummarySchema>;

const conflict = z.object({
  proxy: z.string(),
  spaces: names,
  layer: z.enum(['name', 'pattern', 'annotation']),
});

const finding = z.object({
  proxy: z.string(),
  space: z.string(),
  environment: z.string(),
  revisions: names,
  allowedEnvironments: names,
});
const restrictionWarning = z.object({
  code: z.literal('unknown-environment'),
  space: z.string(),
  path: z.string(),
});

const overridden = z.object({
  proxy: z.string(),
  space: z.string(),
  claimedSpaces: names,
  entities: names,
});
const joined = z.object({
  proxy: z.string(),
  space: z.string(),
  entities: names,
});
const ignoredException = z.object({
  proxy: z.string(),
  entity: z.string(),
  reason: z.enum(['not-accepted', 'outside-space', 'conflicting']),
  other: z.string().optional(),
});

/** What a stale environment held when it was last read: old content, told as old. */
const staleDeployment = z.object({
  environment: z.string(),
  collectedAt: z.string(),
  kind: z.enum(['proxy', 'sharedFlow']),
  name: z.string(),
  revision: z.string(),
});

const dataAnswer = {
  status: dataStatusSchema,
  organization: z.string().optional(),
  freshness: freshnessSchema.optional(),
  sources: sourcesSchema,
  /**
   * Changes when the snapshot, `spaces.json` or the annotations do: pages of one list that do not share it were read
   * on different data.
   */
  revision: z.string().optional(),
};

const driftKind = z.enum([
  'missing',
  'unmanaged',
  'changed',
  'in-sync',
  'excluded',
  'unknown',
]);
const driftDeviation = z.enum([
  'desired-state-stale',
  'desired-state-invalid',
  'desired-state-absent',
  'inventory-incomplete',
]);
const resourceType = z.enum([
  'proxy',
  'sharedFlow',
  'targetServer',
  'flowHook',
  'keyValueMap',
  'apiProduct',
]);
/** The `DriftFinding` of the engine; `attributes` hold the values as declared and as observed. */
const driftFinding = z.object({
  kind: driftKind,
  resourceType,
  environment: z.string().nullable(),
  name: z.string(),
  scope: z.enum(['organization', 'environment', 'proxy']).optional(),
  attributes: z.array(
    z.object({
      attribute: z.string(),
      expected: z.unknown().optional(),
      actual: z.unknown().optional(),
      hint: z.string().optional(),
    }),
  ),
  notDeclared: z.array(z.string()),
  notCompared: z.array(z.literal('operationGroups')).optional(),
  unobserved: z.array(z.string()).optional(),
  reason: z.string().optional(),
  hint: z.string().optional(),
  sourceUrl: z.string().optional(),
});
const driftCounts = z.object({
  missing: count,
  unmanaged: count,
  changed: count,
  inSync: count,
  excluded: count,
  unknown: count,
  deviations: count,
});
/** @public */
export type DriftKindCounts = z.infer<typeof driftCounts>;

/**
 * The desired state of an organisation as this instance holds it now. `loading`: not read yet, as after a restart.
 * `absent`: never readable. `invalid`: nothing usable was read. `lastRead` other than `ok` with `loaded` or `stale`:
 * the last read failed and an earlier document is kept.
 *
 * @public
 */
export const desiredStateSummarySchema = z.object({
  status: z.enum([
    'not-configured',
    'loading',
    'loaded',
    'stale',
    'invalid',
    'absent',
  ]),
  /** When the export was generated. */
  generatedAt: z.string().optional(),
  reason: z.string().optional(),
  lastRead: z.string(),
  fetchedAt: z.string().optional(),
  errorClass: z.string().optional(),
  errorCount: count,
});
/** @public */
export type DesiredStateSummary = z.infer<typeof desiredStateSummarySchema>;

const driftEvaluation = z.object({
  evaluatedAt: z.string().optional(),
  /** `collectedAt` of the snapshot compared. */
  observedAt: z.string().optional(),
  desiredGeneratedAt: z.string().optional(),
  /** What is served is an earlier evaluation than the data now held asks for. */
  outdated: z.boolean(),
  /** The last evaluation failed. */
  failedAt: z.string().optional(),
  errorClass: z.string().optional(),
});

/**
 * Why `allClear` is `false`, one code per condition that holds.
 *
 * @public
 */
export const driftReasonSchema = z.enum([
  'not-configured',
  'not-ok',
  'drift-unavailable',
  'nothing-compared',
  'evaluation-failed',
  'outdated',
  'desired-not-current',
  'desired-not-read-again',
  'spaces-not-current',
  'annotations-not-current',
  'configuration-invalid',
  'report-deviation',
  'environment-not-checked',
  'no-freshness',
  'inventory-partial',
  'inventory-not-current',
  'collector-off',
  'products-partial',
  'products-not-compared',
  'deviations',
  'unknown-items',
  'shared-deviations',
  'shared-unknown-items',
]);
/** @public */
export type DriftReason = z.infer<typeof driftReasonSchema>;

const driftAnswer = {
  status: dataStatusSchema,
  organization: z.string().optional(),
  freshness: freshnessSchema.optional(),
  sources: sourcesSchema,
  desired: desiredStateSummarySchema.optional(),
  evaluation: driftEvaluation.optional(),
  /** Report-level deviations: why the comparison is impossible or incomplete. */
  deviations: z.array(driftDeviation),
  /** `operation-groups-not-compared`: a product binds proxies through operation groups, which are not compared. */
  warnings: z.array(
    z.enum(['api-products-not-compared', 'operation-groups-not-compared']),
  ),
  coverage: z.enum(['complete', 'partial']),
  notCheckedEnvironments: z.array(z.string()),
  apiProducts: z
    .object({ coverage: z.enum(['complete', 'partial']) })
    .optional(),
  /**
   * The one word for "nothing differs": everything was compared, on a current inventory and a current desired state.
   * `false` in every other case; it is never to be inferred from an empty list.
   */
  allClear: z.boolean(),
  /** Empty exactly when `allClear` is `true`. */
  reasons: z.array(driftReasonSchema),
};

const environmentCounts = z.object({
  environment: z.string().nullable(),
  counts: driftCounts,
});

/**
 * `GET /v1/drift/summary`: `counts.total` adds the report-level deviations to those of the findings. `bySpace` counts
 * the proxies of each Space and their key value maps; `outsideSpaces` what no Space holds (`/v1/drift/unplaced`).
 *
 * @public
 */
export const driftSummaryResponseSchema = z.object({
  ...driftAnswer,
  counts: z.object({ total: count, byKind: driftCounts }).optional(),
  byEnvironment: z.array(environmentCounts),
  bySpace: z.array(z.object({ space: z.string(), counts: driftCounts })),
  outsideSpaces: driftCounts.optional(),
  unusedExclusions: z.array(
    z.object({
      resourceType: z.string(),
      environment: z.string().optional(),
      name: z.string().optional(),
      pattern: z.string().optional(),
      reason: z.string(),
    }),
  ),
});
/** @public */
export type DriftSummaryResponse = z.infer<typeof driftSummaryResponseSchema>;

/**
 * `GET /v1/drift/unplaced`: the findings that belong to no Space: proxies in none, shared flows nothing is told to
 * use. Deviations first.
 *
 * @public
 */
export const driftUnplacedResponseSchema = z.object({
  ...driftAnswer,
  findings: z.array(driftFinding),
  counts: driftCounts.optional(),
  page: page,
});
/** @public */
export type DriftUnplacedResponse = z.infer<typeof driftUnplacedResponseSchema>;

/**
 * `GET /v1/spaces/{id}/drift`: the findings of the proxies of the Space and of their key value maps, and those it
 * shares (shared flows, environment and organisation resources), deviations first. The page is over `findings`;
 * `counts` (the Space's own) and `sharedCounts` count them all.
 *
 * @public
 */
export const spaceDriftResponseSchema = z.object({
  ...driftAnswer,
  space: z.object({ id: z.string(), title: z.string().optional() }).optional(),
  findings: z.array(driftFinding),
  counts: driftCounts.optional(),
  sharedCounts: driftCounts.optional(),
  page: page,
});
/** @public */
export type SpaceDriftResponse = z.infer<typeof spaceDriftResponseSchema>;

/** The drift of the rows of a matrix page. */
const matrixDrift = z.object({
  status: dataStatusSchema,
  deviations: z.array(driftDeviation),
  allClear: z.boolean(),
  reasons: z.array(driftReasonSchema),
  cells: z.array(
    z.object({
      kind: z.enum(['proxy', 'sharedFlow']),
      name: z.string(),
      environment: z.string(),
      finding: driftKind,
      /** `unknown` only: why it was not checked. */
      reason: z.string().optional(),
    }),
  ),
});

/** `GET /v1/health`. @public */
export const healthResponseSchema = z.object({ status: z.literal('ok') });

/** `GET /v1/status`. @public */
export const statusResponseSchema = z.object({
  status: dataStatusSchema,
  /** Present for a signed-in user who may ask for a refresh, when it is enabled: what can be asked for. */
  refresh: z
    .object({
      scopes: z.array(
        z.enum(['inventory', 'spaces', 'desired-state', 'usage']),
      ),
    })
    .optional(),
  configured: z.boolean(),
  /** Whether what is served is the invented data of the demo. */
  demo: z.boolean(),
  /** A demo was asked for and is not served: why. */
  demoProblem: z.string().optional(),
  invalidSections: names,
  /** The configuration keys at fault, never their values. */
  invalidKeys: names,
  storage: z.object({
    status: z.enum(['ok', 'unavailable', 'not-used']),
    reason: z
      .enum(['setup-failed', 'unsupported-database', 'schema-behind'])
      .optional(),
  }),
  collector: z.object({
    enabled: z.boolean(),
    reason: z
      .enum([
        'no-organization',
        'demo-mode',
        'invalid-apigee-section',
        'storage-unavailable',
      ])
      .optional(),
  }),
  /** Whether the traffic is read: the pages ask for it only then. */
  usage: z.object({ enabled: z.boolean() }).optional(),
  organizations: z.array(
    z.object({
      name: z.string(),
      environments: z.union([names, z.literal('all')]),
      freshness: freshnessSchema.optional(),
      desiredState: desiredStateSummarySchema.optional(),
    }),
  ),
  sources: sourceDetails,
  /** How to declare a Space, when none is. */
  help: z.string().optional(),
});
/** @public */
export type StatusResponse = z.infer<typeof statusResponseSchema>;

/** `GET /v1/spaces`: the page is over `spaces`; the other lists are bounded and counted. @public */
export const spacesResponseSchema = z.object({
  ...dataAnswer,
  spaces: z.array(spaceSummarySchema),
  conflicts: z.array(conflict),
  conflictCount: count,
  /** Present with `ok` only: a proxy is in no Space only once every configured source was read. */
  unassigned: names.optional(),
  unassignedCount: count.optional(),
  /** Ignored lifecycle exceptions of the proxies in no Space or in a conflict. */
  ignoredExceptions: z.array(ignoredException),
  ignoredExceptionCount: count,
  page,
});
/** @public */
export type SpacesResponse = z.infer<typeof spacesResponseSchema>;

/**
 * `GET /v1/spaces/{id}/matrix`: the page is over the rows of `matrix` (the proxies of the Space, then the shared flows
 * they name). Findings and overrides are those of the proxies of the whole Space, bounded and counted.
 *
 * @public
 */
export const spaceMatrixResponseSchema = z.object({
  ...dataAnswer,
  space: spaceSummarySchema.optional(),
  matrix: matrix.optional(),
  page,
  conflicts: z.array(conflict),
  environmentRestriction: z
    .object({
      allowedEnvironments: names,
      /** `partial`: the absence of a finding proves nothing. */
      coverage: z.enum(['complete', 'partial']),
      notCheckedEnvironments: names,
      notCheckedProxies: z.array(
        z.object({ proxy: z.string(), reason: z.literal('conflict') }),
      ),
      findings: z.array(finding),
      findingCount: count,
      warnings: z.array(restrictionWarning),
    })
    .optional(),
  overrides: z
    .object({
      overridden: z.array(overridden),
      joined: z.array(joined),
      ignoredExceptions: z.array(ignoredException),
    })
    .optional(),
  staleDeployments: z.array(staleDeployment),
  /** Absent when no desired state is configured for the organisation. */
  drift: matrixDrift.optional(),
});
/** @public */
export type SpaceMatrixResponse = z.infer<typeof spaceMatrixResponseSchema>;

/** `GET /v1/proxies/{name}`. @public */
export const proxyResponseSchema = z.object({
  ...dataAnswer,
  proxy: z
    .object({
      name: z.string(),
      listed: z.boolean(),
      revisions: names,
      latestRevisionId: z.string().optional(),
      createdAt: z.string().optional(),
      lastModifiedAt: z.string().optional(),
      environments: names,
      row,
      /** Metadata of the revisions deployed somewhere; a list the API did not fill is absent. */
      revisionInfo: z.array(
        z.object({
          revision: z.string(),
          basepaths: names.optional(),
          sharedFlows: names.optional(),
          targetServers: names.optional(),
        }),
      ),
      /** Absent while the placement is unknown (`spaces.json` not read yet). */
      space: assignment.optional(),
      /** The owner of that Space, an entity reference as declared. */
      spaceOwner: z.string().optional(),
      placedBy: z.enum(['name', 'pattern', 'annotation']).optional(),
      /** The class that counts: of `spaces.json`, else of an accepted annotation. */
      lifecycleException: z.string().optional(),
      environmentRestriction: z
        .object({
          status: z.enum(['checked', 'not-restricted', 'not-checked-conflict']),
          allowedEnvironments: names.optional(),
          coverage: z.enum(['complete', 'partial']).optional(),
          notCheckedEnvironments: names.optional(),
          findings: z.array(finding).optional(),
        })
        .optional(),
      override: overridden.optional(),
      ignoredExceptions: z.array(ignoredException),
      staleDeployments: z.array(staleDeployment),
    })
    .optional(),
  /** Absent when no desired state is configured for the organisation: the findings about this proxy. */
  drift: z
    .object({
      status: dataStatusSchema,
      deviations: z.array(driftDeviation),
      allClear: z.boolean(),
      reasons: z.array(driftReasonSchema),
      warnings: driftAnswer.warnings,
      findings: z.array(driftFinding),
    })
    .optional(),
});
/** @public */
export type ProxyResponse = z.infer<typeof proxyResponseSchema>;

/**
 * `GET /v1/inventory`, for services (the catalog module): the page is over `proxies`; `spaces` are those of the proxies
 * of the page. A consumer that replaces what it holds does so only with `status: ok`, every page read with the same
 * `revision`, and knows that with `coverage: partial` a proxy may be missing.
 *
 * @public
 */
export const inventoryResponseSchema = z.object({
  ...dataAnswer,
  spaces: z.array(spaceDescription),
  proxies: z.array(
    z.object({
      name: z.string(),
      listed: z.boolean(),
      assignment,
      deployedEnvironments: names,
    }),
  ),
  page,
});
/** @public */
export type InventoryResponse = z.infer<typeof inventoryResponseSchema>;

/** The error envelope of the suite (SUITE.md §5). @public */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.enum([
      'INVALID_REQUEST',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'INTERNAL',
    ]),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
/** @public */
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** `POST /v1/refresh` and `POST /v1/refresh/ci`: the run that will read, and whether it was already asked for. @public */
export const refreshAcceptedSchema = z.object({
  runId: z.string(),
  coalesced: z.boolean(),
});
/** @public */
export type RefreshAccepted = z.infer<typeof refreshAcceptedSchema>;

/** `GET /v1/runs/{id}`. @public */
export const refreshRunSchema = z.object({
  id: z.string(),
  scope: z.enum(['inventory', 'spaces', 'desired-state', 'usage']),
  state: z.enum(['queued', 'running', 'succeeded', 'failed']),
  requestedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  errorClass: z.string().optional(),
  /** A waiting run: not before this time, because of the minimum interval. */
  startsAt: z.string().optional(),
  /** A waiting run: after the one of the same scope that is reading. */
  afterCurrent: z.boolean().optional(),
});
/** @public */
export type RefreshRun = z.infer<typeof refreshRunSchema>;

const usageWindow = z.object({ requests: count, errors: count });

const usageVerdict = z.object({
  environment: z.string(),
  /** A rule id of the configuration, or `active` (no rule matches), `exempt` or `unknown`. */
  status: z.string(),
  reason: z.string().optional(),
  severity: z.enum(['info', 'low', 'medium', 'high']).optional(),
  silencedRule: z.string().optional(),
  /** The last day with a call that is known; null when none is. */
  /** For `exempt`, or an exception applied: its class. */
  exceptionClass: z.string().optional(),
  lastCallDate: z.string().nullable(),
  /** Days covered, ending at `to`; 0 when nothing can be said. */
  dataCoverageDays: count,
  /** "No call" is proved through this day, never today; absent when nothing can be said. */
  through: z.string().optional(),
  /** Calls of the N days that end at `to`, and any made since. */
  windows: z.record(z.string(), usageWindow),
  from: z.string().optional(),
  to: z.string().optional(),
  readAt: z.string().optional(),
});

const usageEnvironment = z.object({
  environment: z.string(),
  status: z.enum(['ok', 'partial', 'failed', 'not-read']),
  readAt: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  days: count,
  /** Why it was not read, or not whole. */
  because: z.array(z.string()).optional(),
});

/**
 * `GET /v1/spaces/{id}/usage` and `GET /v1/usage/candidates`: per proxy, one verdict for every environment it is
 * deployed in. A candidate is a proxy that a rule names somewhere; the other environments are beside it.
 *
 * @public
 */
export const usageResponseSchema = z.object({
  status: z.enum([
    'ok',
    'disabled',
    'not-configured',
    'unavailable',
    'collecting',
  ]),
  organization: z.string().optional(),
  /** The figures are the invented ones of the demo. */
  demo: z.boolean().optional(),
  /** What counts as a call. */
  traffic: z.string(),
  windows: z.array(count),
  rules: z.array(
    z.object({
      id: z.string(),
      windowDays: count,
      severity: z.enum(['info', 'low', 'medium', 'high']),
    }),
  ),
  environments: z.array(usageEnvironment),
  proxies: z.array(
    z.object({
      name: z.string(),
      /** Unused everywhere it is deployed: only then is the proxy as a whole to be looked at. */
      candidate: z.boolean(),
      /** Where a rule names it and no call was read in the period of the rule. */
      unusedIn: z.array(z.string()),
      /** Where calls are known. */
      usedIn: z.array(z.string()),
      environments: z.array(usageVerdict),
    }),
  ),
  /** Why some verdicts are unknown: the environment when it is one, and the reason. */
  silencedBy: z.array(
    z.object({ environment: z.string().optional(), reason: z.string() }),
  ),
  /** When the oldest part of the inventory used was read. */
  inventoryReadAt: z.string().optional(),
  /** `partial`: proxies may be missing from the inventory. */
  inventory: z.enum(['complete', 'partial']),
  undefinedExceptionClasses: z.array(
    z.object({ proxy: z.string(), class: z.string() }),
  ),
  page: page,
});
/** @public */
export type UsageResponse = z.infer<typeof usageResponseSchema>;
/** @public */
export type UsageProxy = UsageResponse['proxies'][number];
