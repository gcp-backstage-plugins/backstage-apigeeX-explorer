/**
 * Typed shape of the `apigeeExplorer` configuration root once validated (ADR 0007 §1). Adopter values have no
 * default; technical tunables carry the neutral default of `defaults.ts`. The raw shape the adopter writes is
 * declared for Backstage in `plugins/apigee-explorer-backend/config.d.ts`.
 */

/**
 * The top-level keys of `apigeeExplorer`; an issue belongs to one of them, and `root` is the root object itself.
 *
 * @public
 */
export type ConfigSection =
  | 'root'
  | 'demo'
  | 'apigee'
  | 'organizations'
  | 'sources'
  | 'allowedFetchHosts'
  | 'schedules'
  | 'drift'
  | 'refresh'
  | 'dormancy'
  | 'usage'
  | 'links'
  | 'annotations'
  | 'catalogProvider';

/**
 * One validation failure: the exact configuration key and what is allowed there.
 *
 * @public
 */
export interface ConfigIssue {
  /** Section of the key, so the plugin can leave only the affected part off (ADR 0004 §6). */
  section: ConfigSection;
  /** Exact key, for example `apigeeExplorer.organizations[0].environments`. */
  path: string;
  /** What is wrong and what is allowed. */
  message: string;
}

/**
 * An Apigee organisation and its ordered environments (the matrix columns, in this order), or `'all'` when the
 * adopter explicitly asks for every environment of the organisation (ADR 0007 §5).
 *
 * @public
 */
export interface OrganizationConfig {
  name: string;
  environments: string[] | 'all';
  /**
   * The desired state of this organisation. With one organisation, `sources.desiredState` is used when this is absent;
   * with several, only this.
   */
  desiredState?: SourceConfig;
}

/**
 * Where a contract document is read from: exactly one of `url` or `path`.
 *
 * @public
 */
export type SourceConfig = { url: string } | { path: string };

/**
 * A scheduled collector's frequency and timeout.
 *
 * @public
 */
export interface ScheduleConfig {
  frequencyMinutes: number;
  timeoutMinutes: number;
}

/**
 * An explicit, visible drift exclusion: a reason is mandatory (ADR 0004 §5).
 *
 * @public
 */
export interface DriftExclusion {
  resourceType: string;
  environment?: string;
  /** Exactly one of `name` and `pattern` is set. */
  name?: string;
  pattern?: string;
  reason: string;
  /** Required `true` when the entry matches everything. */
  acknowledgeAll?: boolean;
}

/**
 * Scopes a refresh request can name (ADR 0003 §11).
 *
 * @public
 */
export type RefreshScope = 'inventory' | 'spaces' | 'desired-state' | 'usage';

/**
 * A CI job that may ask for a refresh with its own ID token (#30): the platform that signs it, what it is meant for, and
 * the one project and branch it comes from.
 *
 * @public
 */
export interface RefreshCaller {
  provider: 'gitlab' | 'github';
  issuer: string;
  audience: string;
  /** Where the signing keys are; by default, what the issuer's OpenID discovery says. */
  jwksUrl?: string;
  branch: string;
  /** GitLab: the numeric id of the project. */
  projectId?: string;
  /** GitHub: the numeric id of the repository. */
  repositoryId?: string;
  /** GitHub: the `workflow_ref` values accepted, the workflow file at its branch. */
  workflows: string[];
  /** The environment the job must declare, when set. */
  environment?: string;
  /** How the run may have started: `pipeline_source` (GitLab) or `event_name` (GitHub). */
  events: string[];
}

/**
 * Severity of a dormancy rule (ADR 0004 §6).
 *
 * @public
 */
export type DormancySeverity = 'info' | 'low' | 'medium' | 'high';

/**
 * A dormancy rule; rules are evaluated in order, the id is the status name (ADR 0004 §6).
 *
 * @public
 */
export interface DormancyRule {
  id: string;
  windowDays: number;
  maxRequests?: number;
  minRequests?: number;
  minErrorRate?: number;
  minDeployedDays?: number;
  severity: DormancySeverity;
  environments?: string[];
}

/**
 * A lifecycle exception class (ADR 0004 §6).
 *
 * @public
 */
export interface DormancyException {
  skipRules: string[] | 'all';
  windowDaysOverride?: number;
}

/**
 * The validated configuration. A section that has an issue holds its neutral value (`organizations`: `[]`,
 * `links`: `{}`) and is listed in `invalidSections`: the plugin leaves what depends on it off.
 *
 * @public
 */
export interface ApigeeExplorerConfig {
  demo: boolean;
  apigee: {
    baseUrl: string;
    rateLimits: { managementPerMinute: number; analyticsPerMinute: number };
  };
  organizations: OrganizationConfig[];
  sources: {
    spaces?: SourceConfig;
    desiredState?: SourceConfig;
    /** Directory a `path` source must stay in; absent: the working directory of the backend. */
    baseDir?: string;
  };
  allowedFetchHosts: string[];
  schedules: {
    inventory: ScheduleConfig;
    usage: ScheduleConfig;
    desiredState: ScheduleConfig;
    spaces: ScheduleConfig;
  };
  drift: {
    maxDesiredAgeHours: number;
    /** Compare API products too (decision `drift.api-products`). Off by default. */
    compareApiProducts: boolean;
    exclusions: DriftExclusion[];
  };
  refresh: {
    enabled: boolean;
    minIntervalSeconds: number;
    allowedScopes: RefreshScope[];
    /** Read by no release: the exact claims of `callers` say who may call. */
    allowedSubjects: string[];
    maxRequestsPerMinute: number;
    callers: RefreshCaller[];
  };
  /** The traffic of the proxies (Apigee Analytics). Off unless `enabled`: it needs a permission of its own. */
  usage: {
    enabled: boolean;
    toleranceHours: number;
    inventoryMaxAgeHours: number;
  };
  dormancy: {
    windows: number[];
    rules: DormancyRule[];
    exceptions: Record<string, DormancyException>;
  };
  links: Record<string, string>;
  /** The optional EntityProvider of the catalog module (ADR 0005 §3). */
  catalogProvider: {
    enabled: boolean;
    frequencyMinutes: number;
    emitUnassigned: boolean;
    /** The share of its entities one reading may remove; 100 removes any. */
    maxRemovalPercent: number;
    /** The owner of the proxies in no Space, needed with `emitUnassigned`. */
    defaultOwner?: string;
  };
  annotations: {
    /** Whether a lifecycle exception set by a catalog annotation is taken. */
    lifecycleExceptions: boolean;
  };
}

/**
 * Result of reading the configuration: either the plugin is not configured (no `apigeeExplorer` section), or the
 * validated config with every issue found.
 *
 * @public
 */
export type ApigeeExplorerConfigResult =
  | { configured: false }
  | {
      configured: true;
      config: ApigeeExplorerConfig;
      issues: ConfigIssue[];
      /** Sections with at least one issue (`root` excluded: a stray key voids nothing). */
      invalidSections: ConfigSection[];
    };
