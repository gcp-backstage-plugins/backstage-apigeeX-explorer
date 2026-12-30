export interface Config {
  /**
   * Configuration of the Apigee explorer. The only configuration root of the plugin (ADR 0007 §1). Every key is
   * backend-visible: the frontend reads nothing from configuration. There is no credential key: the backend uses
   * the runtime identity (Application Default Credentials, ADR 0003 §2).
   *
   * Merging config files: objects merge deeply; a list (`organizations`, `rules`, ...) from a later file replaces
   * the whole list of an earlier one, so define a list in one file only (ADR 0007 §6).
   *
   * Without this section the plugin starts and logs one warning (`GET /v1/status` says `not-configured`).
   */
  apigeeExplorer?: {
    /**
     * Show an invented organisation instead of yours, with no call to Google, to try the plugin. The configured
     * organisations and sources are ignored. It works from a clone of the repository (`yarn dev`): an installed package
     * holds no demo data, logs an error, serves nothing and says why. A database that holds data other than the demo's
     * is left alone, with the same refusal.
     * @default false
     */
    demo?: boolean;

    /** Apigee API access. Read-only; no credential here. */
    apigee?: {
      /**
       * Base URL of the Apigee API. `https`; plain `http` is accepted for a loopback host only (the OAuth token is
       * sent to it): any other `http` URL is a configuration error. No query, fragment or credentials. The path must be
       * a sequence of plain segments (BREAKING CHANGE, use a plain path): no empty segment (`//`), no `.` or `..` segment,
       * no `;`, no `%`, no backslash, no space or control character; one trailing slash is ignored.
       * Documented here; the check itself is `checkApigeeBaseUrl`'s (`-common`), called by `readApigeeExplorerConfig` and by the client.
       * @default "https://apigee.googleapis.com"
       */
      baseUrl?: string;
      /** Client-side request limits (ADR 0003 §4). */
      rateLimits?: {
        /**
         * Management API requests per minute.
         * @default 600
         */
        managementPerMinute?: number;
        /**
         * Analytics API requests per minute.
         * @default 30
         */
        analyticsPerMinute?: number;
      };
    };

    /**
     * Apigee organisations and their ordered environments. Adopter value, no default; required unless `demo` is
     * true. The environments are the matrix columns, in this order. Define the whole list in one file.
     * Do not write an environment variable as one item of a list: Backstage drops an unset one without a trace.
     */
    organizations?: Array<{
      /** Apigee organisation name. */
      name: string;
      /** Environment names, at least one, in column order; or the string "all", an explicit opt-in. */
      environments: string[] | 'all';
      /**
       * The desired state of this organisation: exactly one of `url` or `path`, under the rules of `sources`. With one
       * organisation `sources.desiredState` is enough; with several, each needs its own.
       */
      desiredState?: { url?: string; path?: string };
    }>;

    /**
     * Where the two contract documents are read from: exactly one of `url` or `path` each. A `url` must be https, on
     * a host of `allowedFetchHosts`, and readable by Backstage's URL reader (an integration, or
     * `backend.reading.allow`).
     */
    sources?: {
      /**
       * Directory a `path` source must stay in, symbolic links resolved. A relative `path` starts from it. Default:
       * the working directory of the backend.
       */
      baseDir?: string;
      spaces?: { url?: string; path?: string };
      desiredState?: { url?: string; path?: string };
    };

    /** Hosts the plugin may fetch documents from (host name, optional port). Adopter value, no default. */
    allowedFetchHosts?: string[];

    /** Collector schedules, in minutes. */
    schedules?: {
      inventory?: {
        /** @default 30 */
        frequencyMinutes?: number;
        /** @default 10 */
        timeoutMinutes?: number;
      };
      usage?: {
        /** @default 360 */
        frequencyMinutes?: number;
        /** @default 30 */
        timeoutMinutes?: number;
      };
      desiredState?: {
        /** @default 30 */
        frequencyMinutes?: number;
        /** @default 10 */
        timeoutMinutes?: number;
      };
      /** The Spaces sources: `spaces.json` and the catalog annotations. */
      spaces?: {
        /** @default 30 */
        frequencyMinutes?: number;
        /** @default 10 */
        timeoutMinutes?: number;
      };
    };

    /** Infrastructure-as-code drift. No built-in tolerance or exclusion. */
    drift?: {
      /**
       * Age in hours after which the desired state is reported stale.
       * @default 48
       */
      maxDesiredAgeHours?: number;
      /**
       * Compare API products with the `apiProducts` of the desired state. Off: they are neither read nor reported.
       * On: the inventory collector reads them (`apigee.apiproducts.list` on the organisation).
       * @default false
       */
      compareApiProducts?: boolean;
      /**
       * Explicit exclusions; each needs a `reason` and exactly one of `name` or `pattern`. A pattern that matches
       * everything (`*`) also needs `acknowledgeAll: true`. Define the whole list in one file.
       */
      exclusions?: Array<{
        resourceType: string;
        environment?: string;
        name?: string;
        pattern?: string;
        reason: string;
        acknowledgeAll?: boolean;
      }>;
    };

    /** "Refresh now" endpoint. The trust (issuer, audience) is Backstage's `backend.auth.externalAccess`. */
    refresh?: {
      /**
       * Turn the endpoint on.
       * @default false
       */
      enabled?: boolean;
      /**
       * Minimum seconds between two refreshes of the same scope and environment.
       * @default 300
       */
      minIntervalSeconds?: number;
      /**
       * Scopes a request may name: inventory, spaces, desired-state. `usage` is taken here and cannot be asked for yet.
       * @default ["inventory","spaces","desired-state"]
       */
      allowedScopes?: string[];
      /** Read by no release: `callers` says who may call. */
      allowedSubjects?: string[];
      /**
       * Refused CI requests per minute and per calling address, and requests per minute and per signed-in user. A
       * valid CI token is not affected. Behind a proxy, set `backend.trustProxy`.
       * @default 30
       */
      maxRequestsPerMinute?: number;
      /**
       * The CI jobs that may call with their own ID token. Empty: no CI may, and the CI route is not opened.
       */
      callers?: Array<{
        provider: 'gitlab' | 'github';
        /** The `iss` of the tokens, an https URL. */
        issuer: string;
        /** The `aud` the job asks for; choose one that names this backend only. */
        audience: string;
        /** Instead of what the issuer's OpenID discovery says. */
        jwksUrl?: string;
        /** The one branch. */
        branch: string;
        /** GitLab: numeric project id. */
        projectId?: string | number;
        /** GitHub: numeric repository id. */
        repositoryId?: string | number;
        /** GitHub: accepted `workflow_ref` values. */
        workflows?: string[];
        /** The environment the job must declare. */
        environment?: string;
        /** Accepted `pipeline_source` (GitLab) or `event_name` (GitHub) values. */
        events?: string[];
      }>;
    };

    /** The traffic of the proxies, read from Apigee Analytics. */
    usage?: {
      /**
       * Read it. Off by default: the identity of the backend needs `apigee.environments.getStats`.
       * @visibility backend
       * @default false
       */
      enabled?: boolean;
      /**
       * Hours after the end of the data read before it says nothing anymore.
       * @visibility backend
       * @default 36
       */
      toleranceHours?: number;
      /**
       * Hours after which the stored inventory is too old to call a proxy unused.
       * @visibility backend
       * @default 36
       */
      inventoryMaxAgeHours?: number;
    };

    /** Dormancy classification. No rule and no exception class is built in. */
    dormancy?: {
      /**
       * Usage windows in days, each from 1 to 90.
       * @default [7,30,90]
       */
      windows?: number[];
      /** Ordered rules; the first match wins. Define the whole list in one file. Empty: nothing is classified. */
      rules?: Array<{
        /** Status name; unique. */
        id: string;
        /** 1 to 90. */
        windowDays: number;
        maxRequests?: number;
        minRequests?: number;
        /** 0 to 1. */
        minErrorRate?: number;
        minDeployedDays?: number;
        /** info, low, medium or high. */
        severity: string;
        /** Restrict to these environment names. */
        environments?: string[];
      }>;
      /** Exception classes by name: rules to skip (rule ids, or "all"), optional window override (1 to 90). */
      exceptions?: {
        [className: string]: {
          skipRules: string[] | 'all';
          windowDaysOverride?: number;
        };
      };
    };

    /**
     * Action-link URL templates by name: https, placeholders {organization}, {environment}, {proxy}, {revision}
     * in the path and query values only. Adopter value; none configured means no link is rendered. Sent to the
     * browser (the frontend package's schema).
     */
    links?: {
      [name: string]: string;
    };

    /**
     * The optional EntityProvider of the catalog module: a System per Space of spaces.json and a Resource per proxy of
     * it. Leave it off when your catalog already has an entity per proxy.
     */
    catalogProvider?: {
      /** @default false */
      enabled?: boolean;
      /** @default 30 */
      frequencyMinutes?: number;
      /**
       * Emit the proxies in no Space too.
       * @default false
       */
      emitUnassigned?: boolean;
      /**
       * The share of its entities one reading may remove, in percent; 100 removes any, the last one included.
       * @default 20
       */
      maxRemovalPercent?: number;
      /** Their owner, an entity reference; required with `emitUnassigned`. */
      defaultOwner?: string;
    };

    /** The catalog annotations the backend reads (ADR 0005). */
    annotations?: {
      /**
       * Take the lifecycle exceptions set by annotation. Turn it on only if you trust everyone who can write a
       * catalog entity. When on, one applies only to a proxy placed in the Space of its entity.
       * @default false
       */
      lifecycleExceptions?: boolean;
    };
  };
}
