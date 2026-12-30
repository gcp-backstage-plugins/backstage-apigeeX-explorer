# 0003 — Apigee data access: Management API v1 + `stats` API, ADC, read-only, scheduled snapshots in the Backstage database

**Status:** Accepted — 2026-11-30 (operator, accepted at the merge of PR #72)

## Context

The backend needs, for several environments and hundreds of proxies: what is deployed where (revision), which
shared flows, target servers and key value maps exist, and how much traffic each proxy received.

Facts (all read 2026-11-28).

**Management API.** Service endpoint `https://apigee.googleapis.com`, OAuth scope
`https://www.googleapis.com/auth/cloud-platform`
([REST reference](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest),
[organizations.deployments.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.deployments/list)).
Methods the plugin uses, all `GET`:

| Need                                                                             | Method                                                                                                                    | Path                                                                                                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Environments                                                                     | `organizations.environments.list`                                                                                         | `/v1/{parent=organizations/*}/environments`                                                                                                                  |
| Proxies (+ revisions, metadata, `space`)                                         | `organizations.apis.list` (`includeRevisions`, `includeMetaData`, `space`)                                                | `/v1/{parent=organizations/*}/apis`                                                                                                                          |
| Proxy revision metadata (`basepaths`, `sharedFlows`, `targetServers`, `targets`) | `organizations.apis.revisions.get`                                                                                        | `/v1/{name=organizations/*/apis/*/revisions/*}`                                                                                                              |
| Deployments, whole organisation                                                  | `organizations.deployments.list` (`sharedFlows=true` for shared flows)                                                    | `/v1/{parent=organizations/*}/deployments`                                                                                                                   |
| Deployments, one environment                                                     | `organizations.environments.deployments.list` (`sharedFlows`)                                                             | `/v1/{parent=organizations/*/environments/*}/deployments`                                                                                                    |
| Shared flows                                                                     | `organizations.sharedflows.list`                                                                                          | `/v1/{parent=organizations/*}/sharedflows`                                                                                                                   |
| Target servers (`host`, `port`, `isEnabled`, `protocol`, `sSLInfo`)              | `organizations.environments.targetservers.list` / `.get`                                                                  | `/v1/{parent=organizations/*/environments/*}/targetservers`                                                                                                  |
| Flow hooks (`flowHookPoint`, `sharedFlow`)                                       | `organizations.environments.flowhooks.list`, then `.get` per hook point                                                   | `/v1/{parent=organizations/*/environments/*}/flowhooks` (names only), `/v1/{name=organizations/*/environments/*/flowhooks/*}` (amended 2026-11-30, observed) |
| KVM **names** (organisation, environment and proxy scope)                        | `organizations.keyvaluemaps.list`, `organizations.environments.keyvaluemaps.list`, `organizations.apis.keyvaluemaps.list` | `/v1/{parent=organizations/*}/keyvaluemaps`, `/v1/{parent=organizations/*/environments/*}/keyvaluemaps`, `/v1/{parent=organizations/*/apis/*}/keyvaluemaps`  |
| Native Apigee Spaces (optional, ADR 0005)                                        | `organizations.spaces.list`                                                                                               | `/v1/{parent=organizations/*}/spaces`                                                                                                                        |

Sources: the REST reference above;
[organizations.apis.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis/list)
(no pagination parameters documented; it warns that when the `space` attribute is set the response "may not
return all resources");
[ApiProxy](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis);
[ApiProxyRevision](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.revisions)
(the page says `proxyEndpoints`, `targetEndpoints` and `targetServers` are "usually present only" for proxies
created in the UI);
[environments.deployments.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.deployments/list);
[TargetServer](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers);
[FlowHook](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks);
[organizations.apis.keyvaluemaps.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.keyvaluemaps/list)
("Lists key value maps in an API proxy", permission `apigee.keyvaluemaps.list`).

**Analytics.** `GET /v1/{name=organizations/*/environments/*/stats/**}` with `select`, `timeRange`, `timeUnit`
(`second` … `month`), `filter`, `sortby`, `limit`, `offset`; permission `apigee.environments.getStats`
([stats.get](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get)).
Metrics `message_count`, `is_error`, `policy_error`, `target_error` (aggregation `sum`); dimensions `apiproxy`,
`proxy_basepath`, `proxy_pathsuffix`, `apiproxy_revision`
([Analytics reference](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/analytics-reference)).
Data can take "up to 10 minutes" to appear; Pay-as-you-go organisations "must enable the Apigee API Analytics
add-on" to use the API
([Using the metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance)).

**Limits** ([Limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits)): Management API
calls "6,000 per minute"; "Calls to the Analytics Metrics API: 100 calls per minute"; maximum time range of a
synchronous report "14 days for hybrid and 92 days for Apigee"; asynchronous query API "300 calls per day", 365 days
maximum. The Spaces limitations add: list operations for proxy, product and shared flow endpoints "are limited to 10
queries per second", and an organisation has at most 20 Spaces
([Spaces overview](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/apigee-spaces-overview)).

**IAM** ([Apigee roles and permissions](https://docs.cloud.google.com/iam/docs/roles-permissions/apigee)):
`roles/apigee.readOnlyAdmin` ("Viewer of all Apigee resources") holds every permission needed, and also
`apigee.keyvaluemapentries.get` / `.list`, that is, the **values** stored in KVMs.
`roles/apigee.analyticsViewer` holds `apigee.environments.getStats`. Verified method → permission pairs:
`apis.list` → `apigee.proxies.list`; `deployments.list` → `apigee.deployments.list`;
`stats.get` → `apigee.environments.getStats`.

**Authentication.** Application Default Credentials look, in order, at `GOOGLE_APPLICATION_CREDENTIALS` (which may
point to a Workload Identity Federation configuration file), the gcloud ADC file, then the attached service account
through the metadata server
([ADC](https://docs.cloud.google.com/docs/authentication/application-default-credentials)).

**Triggering and external callers.** The scheduler exposes
`POST <pluginBaseURL>/.backstage/scheduler/v1/tasks/<taskId>/trigger`, which "schedules the given task ID for
immediate execution"; the page says nothing about its authorisation
([Scheduler](https://backstage.io/docs/backend-system/core-services/scheduler)). External callers authenticate with
`backend.auth.externalAccess` entries (`type: static` with `options.token` and `options.subject`, or `jwks`), sent
as `Authorization: Bearer <token>`; without `accessRestrictions` such a token has "unlimited access to all
functionality of all plugins"; `accessRestrictions` limit it to a `plugin` and, where permission checks are
enabled, to named `permission`s. A `jwks` entry has `options.url` ("an unauthenticated endpoint that returns the
JWKS"), `issuer`, `algorithm`, `audience` and `subjectPrefix`; the resulting subject is `external:<sub>` (with the
prefix inserted when set). The page describes issuer and audience checks; it does not describe a subject
allow-list, nor state that `exp` is validated
([Service-to-service auth](https://backstage.io/docs/auth/service-to-service-auth)).
GitHub Actions OIDC tokens: issuer `https://token.actions.githubusercontent.com`; `sub` is
`repo:ORG/REPO:ref:refs/heads/BRANCH` or `repo:ORG/REPO:environment:NAME`; the audience defaults to the repository
owner's URL and can be set when the token is requested; the job needs `id-token: write`
([GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)).

**Reference deployment** (operator decision `deploy.reference`, `docs/DECISIONS.md`): Backstage on Google Cloud,
users signed in with Backstage's Google OAuth provider (Workspace), **no Identity-Aware Proxy**; backend → Apigee
with the runtime identity through ADC; GitHub Actions → Google Cloud with Workload Identity Federation. It is the
first documented and tested path, never hard-coded (ADR 0007).

**Backstage services.** The scheduler runs tasks "distributed through instances"; a global task runs "on one worker
node at a time, without overlaps" ([Scheduler](https://backstage.io/docs/backend-system/core-services/scheduler)).
The database service gives each plugin a Knex client, "scoped per plugin", with migrations run at init; without
`backend.database` configuration it falls back to an in-memory SQLite
([Database](https://backstage.io/docs/backend-system/core-services/database)).

## Options

### Traffic source

1. **Analytics `stats` API** (chosen). Same API, same credential, one extra read permission. One query per
   environment with dimension `apiproxy` and `timeUnit=day` returns the daily traffic of every proxy; 92 days covers
   the 7 / 30 / 90-day windows. Limits: 100 calls per minute, 92 days, needs the Analytics add-on on Pay-as-you-go.
2. **Analytics export to BigQuery.** Exports are on demand, "the `dateRange` value can only span one day", need a
   datastore, roles on the Apigee service agent, and "Apigee Analytics Editor and Apigee Org Administrator" to run
   ([Export data](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/export-data)). It breaks the
   read-only promise and asks the adopter to operate a pipeline. Rejected as a default; possible later behind the
   `UsageSource` interface for adopters who already export.
3. **Cloud Monitoring metrics** (`apigee.googleapis.com/proxy/request_count`). A second API and data model; the
   launch stage, labels and retention of these metrics were not verified (Open questions). Rejected for 0.1.0.
4. **Asynchronous query API.** 365 days of range, but 300 calls per day and a create-poll-download flow. Not needed
   while the rules stop at 90 days. Rejected for 0.1.0.

### Freshness and persistence

1. **Call Apigee on each page view.** A matrix for one Space needs calls for every environment; a few users would
   consume the 100 calls per minute of Analytics. Rejected.
2. **In-memory cache per backend instance.** Lost on restart, duplicated per instance (each instance pays the
   quota), and cannot remember a "last seen" date older than the 92-day query window. Rejected.
3. **Scheduled collectors writing snapshots to the plugin's database** (chosen).

### Credentials

1. **ADC only** (chosen): the runtime identity of the reference deployment (attached service account or workload
   identity on Google Cloud), or Workload Identity Federation elsewhere; no credential in `app-config.yaml`.
2. **Service-account key in config.** A long-lived secret in configuration; rejected. An adopter who must use a key
   file sets `GOOGLE_APPLICATION_CREDENTIALS`, which ADC already honours.
3. **The signed-in user's Google token.** Every user would need Apigee roles and the scheduled collectors could not
   run. Rejected.

## Decision

0. **Nothing about the adopter's platform is in code** (ADR 0007): organisations, environments, schedules, limits
   and the API base URL (`apigeeExplorer.apigee.baseUrl`, default the documented endpoint) are configuration; the
   numbers below are technical defaults.
1. **Read-only by construction.** The client exposes only the `GET` methods of the table above plus `stats.get`.
   It has no generic `request(method, …)`; a test fails if any other verb or path is reachable. It **never** calls a
   KVM entries endpoint: the plugin shows KVM names, never values.
2. **Authentication**: `google-auth-library` with ADC and the `cloud-platform` scope. No credential field exists in
   the plugin configuration.
3. **Traffic**: `stats` API, dimension `apiproxy`, `select=sum(message_count),sum(is_error)`, `timeUnit=day`, range
   = the largest configured window, capped at 90 days; paginated with `limit` / `offset` and an explicit `sortby`.
   **A request never spans more than 92 days** (amended 2026-11-30: the API refuses a longer range with HTTP 400):
   a longer range, such as a first-run backfill of `last_seen`, is split into consecutive ranges of at most 92 days
   and the daily buckets are merged. Never the dimensions `proxy_pathsuffix` or `proxy_basepath` (ADR 0004 §2).
   Behind an interface `UsageSource` so another source can be added without touching the engine.
4. **Quotas**: a client-side rate limiter per API family, defaults well under the documented limits (Management
   600 per minute, Analytics 30 per minute, both configurable), retries with exponential backoff and jitter on 429
   and 5xx, at most 3 attempts, then the collector run fails and the previous snapshot stays.
5. **Collectors** on `coreServices.scheduler`, scope `global`, with configurable frequency and timeout:
   `inventory` (default every 30 minutes), `usage` (default every 6 hours), `desired-state` (default every 30
   minutes, ADR 0004). Revision metadata is cached by (proxy, revision) and refreshed at most daily.
6. **Persistence**: `coreServices.database`, Knex migrations shipped in the backend package. Tables hold the latest
   snapshot per organisation and environment, the daily usage buckets, a `last_seen` date per (organisation,
   environment, proxy) that survives beyond the 92-day window, and the run log (start, end, status, error, calls
   made). Migrations are forward-only and additive within a major version, so data written by a published version
   stays readable by later ones.
7. **Staleness is visible**: every API response carries `collectedAt` and the status of the last run; the UI shows
   "data from <time>" and a warning when the last run failed.
8. **IAM guidance** (`docs/iam-permissions.md`, LOT-027): a **custom role** limited to the permissions the client
   uses is the only recommendation (amended 2026-11-30): **never `roles/apigee.readOnlyAdmin` for the plugin**,
   because it also grants `apigee.keyvaluemapentries.get` and `.list`, which read KVM values. The document lists
   `readOnlyAdmin` only to say what it over-grants. The permission list is derived from the methods actually
   called, each with its reference page; the list measured on the first use case is under "Measurements of the
   first use case (2026-11-30)" below.
9. **An incomplete inventory is said, not hidden.** Because `apis.list` may omit proxies that belong to a native
   Apigee Space when the identity is not granted at organisation level, the identity **must** be granted at
   project/organisation level (documented in `docs/iam-permissions.md`), and the collector cross-checks: a proxy
   named by a deployment, by `spaces.json` or by the desired state but absent from `apis.list` marks the snapshot
   `coverage: partial` with the list of such proxies. The snapshot is also `partial`, with that list possibly empty,
   when a proxy or a shared flow deployment listing, at organisation or environment level, was truncated (decision 2,
   `coverage.truncated-listing` for proxies, `coverage.truncated-shared-flow-listing` for shared flows).
   With a partial snapshot the engines answer `unknown`
   (`inventory-incomplete`) where they would otherwise say `missing`, and the UI and `/status` show the warning
   (ADR 0004).
10. **Scope of 0.1.0**: Apigee X. Apigee hybrid is not a target (its synchronous Analytics range is 14 days); the
    client does not refuse it, the dormancy windows are simply capped by what the API returns.
11. **Refresh now** (operator decision `refresh.trigger`; LOT-037, LOT-038). The scheduled pull stays the
    baseline; a refresh only brings the next pull forward.
    - `POST /api/apigee-explorer/refresh?scope=<inventory|spaces|desired-state|usage>[&environment=<name>]`.
      **No request body is accepted** (a non-empty body is a 400): the endpoint never receives state, it triggers a
      re-read from the configured sources. Towards Apigee it runs the same `GET`-only collectors under the same
      rate limiter.
    - Authentication is Backstage's, with **short-lived federated tokens, no static secret on the primary path**:
      1. _Users_ (button in the Space tab): the Backstage session of the Google OAuth sign-in.
      2. _CI, primary_: the job's **GitHub Actions OIDC token presented directly to the backend**, validated by a
         `backend.auth.externalAccess` entry of `type: jwks` in the adopter's Backstage configuration (GitHub's
         issuer and JWKS URL, an adopter-specific `audience`, a `subjectPrefix`), with `accessRestrictions` to
         plugin `apigee-explorer` and permission `apigee-explorer.refresh`.
      3. _CI, documented alternative_: a Google-signed ID token obtained through Workload Identity Federation and
         service-account impersonation, validated by a second `jwks` entry (Google's issuer, configurable audience).
      4. _Fallback only_: a `static` external access token, documented with its drawbacks (long-lived secret,
         rotation), never the default of a template.
      5. _Behind Identity-Aware Proxy_ (not the reference, not tested): the request must first pass IAP with a
         Google ID token for the IAP audience; a short note in the integration guide, no lot.
    - Authorisation, checked server-side on every call:
      - users: the permission `apigee-explorer.refresh`, distinct from `apigee-explorer.read`, decided by the
        adopter's permission policy; users and groups come from the adopter's own ingestion of their directory
        into the catalog, and no group name exists in this repository;
      - external callers: Backstage's `accessRestrictions`, **and** a subject allow-list enforced by the endpoint
        itself (`apigeeExplorer.refresh.allowedSubjects`, patterns over the `external:…` subject, for example the
        adopter's repository and branch or environment). This second check is mandatory: GitHub's issuer signs
        tokens for every repository on GitHub, and Backstage documents no subject filter on `jwks` entries. With
        an empty allow-list every external caller is refused.
    - This plugin's configuration holds no token, issuer or URL; the trust (issuer, JWKS URL, audience) is
      Backstage configuration in the adopter's repository.
    - Abuse control: a request for a scope (and environment) that is already queued or running is coalesced (same
      run id returned); a request for another scope or environment gets its own run; after a run, a minimum
      interval applies to the same scope and environment, the key used for coalescing
      (`refresh.minIntervalSeconds`, 429 with `Retry-After`); scopes are
      limited by `refresh.allowedScopes` (`usage` is off unless listed, since it spends Analytics quota);
      `refresh.enabled` turns the endpoint off. All are configuration with neutral defaults (ADR 0007).
    - Answer: `202` with a run id; `GET /api/apigee-explorer/runs/<id>` gives `queued | running | succeeded | failed`
      and the error class. With several backend instances a run executes once (trigger through the scheduler or
      the database, never in-memory state).
    - Rejected: exposing the scheduler's built-in trigger endpoint to CI (no documented authorisation model, no
      scope, no debounce, task ids become public API); a webhook that carries the new document (the plugin would
      accept pushed state, against GitOps and the read-only model).

## Consequences

- The backend works with no inbound access to Apigee data beyond one read-only identity; nothing in this plugin can
  change an Apigee organisation.
- Data is up to one collector period old unless a refresh is triggered (§11); the UI always shows its time.
- "Last call date" has day granularity, and "never seen" means "not within the observed history" until the plugin
  has run for longer than the window.
- Organisations on Pay-as-you-go without the Analytics add-on get the matrix and drift, and usage is reported
  `unknown` (ADR 0004), never "dormant".
- The proxy → KVM link is not available from metadata: the matrix shows KVMs per environment and per proxy scope,
  not "KVMs used by this proxy". The proxy → target server link depends on `targetServers[]` of the revision, which
  the reference says is not always filled.

## Open questions

- _Closed 2026-11-30:_ fields of the `Deployment` object (`environment`, `apiProxy`, `revision`, `deployStartTime`,
  `state`) → observed on `organizations.deployments.list`: `environment`, `apiProxy`, `revision`, `deployStartTime`
  (an epoch-milliseconds string) and `proxyDeploymentType`; `state` was not among them. LOT-005 builds the fixtures
  on this shape, with synthetic names, and checks it against the reference page.
- _Closed 2026-11-30 (LOT-005, amendment):_ **fields of `Deployment` and of the `stats` response.** The method pages
  ([deployments.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.deployments/list),
  [stats.get](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get))
  name the response types (`ListDeploymentsResponse`, `Stats`) but do not list their fields; the
  [stats resource page](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats)
  lists `Stats`, `EnvironmentStats`, `DimensionMetric` and `Metric`. The fields below are those of the REST API
  definition the reference is generated from (`https://apigee.googleapis.com/$discovery/rest?version=v1`, revision
  20261112, read 2026-11-30). `ListDeploymentsResponse`: `deployments[]`. `Deployment`: `revision`, `environment`,
  `apiProxy`, `deployStartTime` (int64, milliseconds since epoch), `proxyDeploymentType` (`STANDARD`, `EXTENSIBLE`,
  `PROXY_DEPLOYMENT_TYPE_UNSPECIFIED`), `state` (`READY`, `PROGRESSING`, `ERROR`, `RUNTIME_STATE_UNSPECIFIED`; "displayed
  only when viewing deployment status", which agrees with its absence from the observed items), `serviceAccount`,
  `errors`, `routeConflicts`, `instances`, `pods`; the definition has no shared-flow field. `Stats`: `environments[]`
  (`name`, `metrics[]`, `dimensions[]`), `hosts[]`, `metaData` (`notices[]`, `errors[]`); `DimensionMetric`: `name`
  (deprecated), `individualNames[]`, `metrics[]`; `Metric`: `name`, `values[]` as strings or `{ value, timestamp }`.
  `fixtures/README.md` cites every field and lists what stays unverified (element types of the `ListValue` responses,
  empty Analytics buckets, error bodies); `fixtures/apigee/` records them with synthetic names and the strict schemas of
  `plugins/apigee-explorer-common/src/model/rawSchemas.ts` reject any other field.
- Per-method permission for the methods not listed as verified above, and whether every one of those permissions is
  supported in a custom role: LOT-027. _Partly closed 2026-11-30:_ the per-method permissions are listed under
  "Measurements of the first use case" below; that every one of them is accepted in a custom role is still to be
  tested live (LOT-027).
- Whether `organizations.deployments.list` is subject to the same Spaces caveat as `apis.list` (its page does not
  say): LOT-007 treats it as possibly partial too and LOT-027 documents what was observed. _Closed 2026-11-30 for an
  organisation-level identity:_ no deployed proxy was missing from `apis.list` (gap 0); the caveat stays for an
  identity granted per Space, hence the rule of §9.
- _Closed 2026-11-30:_ HTTP path, response shape and permission of `organizations.environments.flowhooks.list` →
  `GET /v1/organizations/{org}/environments/{env}/flowhooks` returns a JSON array of hook-point names (strings),
  permission `apigee.flowhooks.list`; the attachment is read with `GET …/flowhooks/{flowhook}`, which returns
  `{flowHookPoint, continueOnError, sharedFlow?}`, permission `apigee.flowhooks.getSharedFlow` (note the name).
  LOT-005 builds the fixtures on these shapes; LOT-007 confirms them against the method pages.
- Whether Backstage rejects an expired token on a `jwks` entry, and the exact subject string the plugin receives:
  not stated on the page read. LOT-037 proves both with tests before the design ships; if expiry is not enforced,
  the lot stops and the alternative (Google ID token) or an in-plugin verification is decided in a superseding ADR.
- GitHub's JWKS URL and the lifetime of its OIDC tokens are not on the page read; LOT-037 cites them from GitHub's
  OpenID configuration document.
- _Closed 2026-11-28 by the operator:_ Identity-Aware Proxy versus Google OAuth provider for the reference
  deployment → Google OAuth provider, no IAP.
- Whether a plugin can start one of its own scheduled tasks immediately through the scheduler service (the page
  shows `triggerTask` only on the test mock) or must call the documented trigger endpoint: LOT-037.
- Whether `organizations.deployments.list` alone is reliable at 6,000 deployments (no pagination documented) or the
  per-environment variant is safer: LOT-007 decides with a recorded response. _Answered 2026-11-30 for the size
  measured only_ (about 600 deployments: one response, no `nextPageToken`, with the per-environment call too): the
  organisation-level call is the default, the per-environment call the fallback if a later adopter shows a
  truncated or incomplete list. No pagination is documented, and none was observed at this size. 6,000 deployments
  stays unmeasured and this question stays open for that size. _Amended 2026-11-30 (LOT-007): the
  behaviour at that limit is decided, see "Amendment 2026-11-30 (LOT-007)" at the end; the size stays unmeasured._
- Cloud Monitoring metrics for Apigee X (stage, labels, retention) if a second `UsageSource` is wanted.
- Deep-link URL patterns of the Apigee pages in the Google Cloud console: no documented pattern was found (the
  [UI overview](https://docs.cloud.google.com/apigee/docs/api-platform/fundamentals/ui-overview) describes menus,
  not URLs); see ADR 0005.

## Measurements of the first use case (2026-11-30)

Source: the measurements M1, M2, M7 and M8 of [FIRST-USE-CASE.md](../FIRST-USE-CASE.md), taken on the first real use
case with an operator identity (orders of magnitude only, ADR 0007).

**M1, size and paging.** One active organisation (a second one exists, empty), 4 environments, about 300 API
proxies, about 70 shared flows, about 460 proxy deployments and about 130 shared-flow deployments, about 140 target
servers and about 170 KVMs across the environments. `organizations.deployments.list` returned every deployment in
**one response with no `nextPageToken`**, also with `sharedFlows=true`, which is needed to include shared-flow
deployments; the per-environment `environments.deployments.list` returned no `nextPageToken` either. Latency was
100 to 600 ms per call, with no HTTP 429 over about 200 sequential `GET`s. What it changes:

- The default is the **organisation-level** `deployments.list`: the collector reads it without and with
  `sharedFlows=true` and tells proxies and shared flows apart by **which call returned the item**.
  `proxyDeploymentType` is only an observed field of the items (it carries the proxy type, standard or extensible);
  it does not tell a proxy from a shared flow (LOT-007 confirms the parameter semantics on the method page). The per-environment call is the documented fallback.
  No pagination is documented for `deployments.list`, and none was observed at this size; the client therefore does
  not specify any page-token handling.
- The default limiter (Management 600 per minute, Analytics 30 per minute, §4) is unchanged: about 200 sequential
  calls at these latencies were far below any limit. The collector schedule (§5) and its timeouts are unchanged.
- 6,000 deployments is unmeasured; the question stays open for that size (above).

**M2, visibility.** With an organisation-level read identity every deployed proxy appears in `apis.list` (gap 0),
and some proxies exist that are deployed nowhere (the matrix shows them with every cell `absent`). The official
[manage Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/manage-space-resources)
page says a list without a Space filter returns the resources that are in no Space and those in the Spaces the principal can access. **Rule, confirmed: grant
the plugin's role at organisation or project level, never per Space**, or coverage becomes partial (§9). §9 stands
as written.

**M7, shapes.** `GET /v1/organizations/{org}/deployments` items carry `environment`, `apiProxy`, `revision`,
`deployStartTime` (an epoch-milliseconds string) and `proxyDeploymentType`; permission `apigee.deployments.list`.
`GET /v1/organizations/{org}/environments/{env}/flowhooks` returns a JSON array of hook-point names (strings);
permission `apigee.flowhooks.list`. `GET …/flowhooks/{flowhook}` returns `{flowHookPoint, continueOnError,
sharedFlow?}`; permission `apigee.flowhooks.getSharedFlow`. The attachment of a hook is therefore one extra `GET`
per hook point (four per environment). `continueOnError` is not a compared attribute (ADR 0004 §5). The table of
the Context is amended accordingly.

**M6, Analytics (the part that bears on access).** `stats.get` refuses a range longer than 92 days (HTTP 400 "time
range exceeds maximum 92 days"): §3 amended, a longer range is chunked. A `stats/apiproxy` query over 90 days took
2 to 8 s per environment, so one run per environment fits well inside the 30 per minute default and the collector
timeout can stay generous. The observed Analytics retention was about 14 months. The dimensions are the subject of
ADR 0004 §2.

**M8, least privilege.** No HTTP 403 under the operator identity. `roles/apigee.readOnlyAdmin` covers every
permission needed, **but** also grants `apigee.keyvaluemapentries.get` and `apigee.keyvaluemapentries.list`, which
read KVM values. The plugin shows KVM names only (§1). Recommendation (§8 amended): a **custom role** with only
these permissions:

| Permission                                                              | Used by                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apigee.organizations.list`, `apigee.organizations.get`                 | organisation discovery and check                                                                                                                                                                                                       |
| `apigee.environments.list`                                              | environments                                                                                                                                                                                                                           |
| `apigee.proxies.list`                                                   | `apis.list`                                                                                                                                                                                                                            |
| _to verify, LOT-027_                                                    | `organizations.apis.revisions.get` (revision metadata); the permission name is not established                                                                                                                                         |
| _to verify, LOT-027_                                                    | `organizations.apis.keyvaluemaps.list` and `organizations.environments.keyvaluemaps.list`, if their permission differs from the one listed below for `keyvaluemaps.list` (only the proxy-scope page states `apigee.keyvaluemaps.list`) |
| `apigee.sharedflows.list`                                               | `sharedflows.list`                                                                                                                                                                                                                     |
| `apigee.deployments.list`                                               | `deployments.list` (organisation and environment level)                                                                                                                                                                                |
| `apigee.spaces.list`                                                    | native Apigee Spaces, only if that optional source is enabled (ADR 0005)                                                                                                                                                               |
| `apigee.targetservers.list`, `apigee.targetservers.get`                 | target servers                                                                                                                                                                                                                         |
| `apigee.flowhooks.list`, `apigee.flowhooks.getSharedFlow`               | flow hooks                                                                                                                                                                                                                             |
| `apigee.keyvaluemaps.list`                                              | KVM names (never entries)                                                                                                                                                                                                              |
| `apigee.environments.getStats`                                          | Analytics `stats`                                                                                                                                                                                                                      |
| `serviceusage.services.use` (`roles/serviceusage.serviceUsageConsumer`) | only when a quota project header is sent                                                                                                                                                                                               |

The measurement ran under an operator identity, not under this custom role: that every permission above is accepted
in a custom role, and that nothing else is needed, is **still to be tested live** (LOT-027). Until then the list is
the recommendation, not a proof.

## Amendment 2026-11-30 (LOT-007, issue #14): the deployments listing, and what the method pages state

Sources: the REST API definition (`https://apigee.googleapis.com/$discovery/rest?version=v1`, revision 20261112) and
the method pages under `https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/`, all read
2026-11-30. Nothing below comes from a live organisation: the client is tested on the recorded fixtures through an
injected transport (no network in CI).

**Deployments listing (the open question "organisation-wide versus per-environment", answered for the design).**
`organizations.deployments.list` and `organizations.environments.deployments.list` have one query parameter,
`sharedFlows`, and no `pageSize` or `pageToken`; their response `ListDeploymentsResponse` has one field,
`deployments`. The client therefore sends no paging parameter. Decision:

1. The default is the organisation-level call, made twice: without `sharedFlows` (proxy deployments) and with
   `sharedFlows=true` (shared flow deployments). The definition states the parameter: "Set to `true` to return shared
   flow deployments; set to `false` to return API proxy deployments. Defaults to `false`." Telling proxies from shared
   flows by which call returned the item is therefore the documented behaviour, not an observation.
2. A non-empty `nextPageToken` in either answer is undocumented. It is **never followed**; it is read as "this list may
   be truncated". The collector then reads the same deployments with the per-environment call (once per environment
   for each kind whose answer carried a token, same parameter) for the configured environments: the other kind keeps
   its complete organisation-level rows. The run carries the warning
   `deployments-truncated`. If a per-environment answer carries a token too, the warning says which environment and
   the token is still not followed.
   **Coverage (operator decision 2026-12-14, `coverage.truncated-listing`, issue #91).** When the proxy listing was
   truncated, the snapshot is `coverage: partial`, never `complete`, and the run carries an `inventory-partial` warning
   that says so: the fallback reads the configured environments only, so a proxy deployed only in another environment
   and absent from `apis.list` may be missing. *Amended 2026-12-16 (operator, issue #106, `coverage.truncated-shared-flow-listing`):* a truncated shared flow
   listing, at organisation or environment level, makes the snapshot `partial` too, with an `inventory-partial`
   warning, on the same rule as the proxy listings (a shared flow deployed only in another environment may be missing).
   Residual risk: the result stays `partial` even when nothing is in fact missing,
   because truncation cannot be ruled out; this is the intended direction (an incomplete inventory is shown, not hidden).
3. The deployments are limited to the configured environments before the snapshot is built, so an environment that is
   not a matrix column does not make a proxy look deployed or listed.
4. Whether the organisation-level call stays complete at about 6,000 deployments (the size the open question names)
   is still **unmeasured**. What is decided is the behaviour at that limit: detect the signal, fall back, say it; not
   that the signal will ever appear.

**Permissions, as the method pages state them.** `organizations.apis.revisions.get` requires
`apigee.proxyrevisions.get` (the page states it: this closes the "to verify, LOT-027" row of M8 for the name, not
the question whether a custom role accepts it). The three `keyvaluemaps.list` methods (organisation, environment and
proxy scope) all require `apigee.keyvaluemaps.list`. The others are as in the M8 table: `environments.list`
`apigee.environments.list`; `apis.list` `apigee.proxies.list`; `sharedflows.list` `apigee.sharedflows.list`;
`deployments.list` (both levels) `apigee.deployments.list`; `targetservers.list` and `.get`
`apigee.targetservers.list` and `apigee.targetservers.get`; `flowhooks.list` `apigee.flowhooks.list`; `flowhooks.get`
`apigee.flowhooks.getSharedFlow`. The client names the permission in its authorisation errors from this table
(`src/apigee/requests.ts`).

**Shapes confirmed against the pages.** The HTTP paths of the thirteen methods of the client are those of the table
of the Context. `environments.list`, `targetservers.list`, `flowhooks.list` and the three `keyvaluemaps.list` answer
with a `ListValue` (the pages say so; `targetservers.list` says "as a JSON array"); `flowhooks.list` "always returns"
the four hook point names; `flowhooks.get` returns no name, and no error, when nothing is attached, which is the
fixture shape. The definition has **no list method** for environments, target servers, flow hooks or key value maps
(only their `get`), so it cannot settle the element type of those lists: it stays unverified
(`fixtures/README.md`, "Unverified" 1). `apis.revisions.get` has the response type `GoogleApiHttpBody` (the JSON
body of a revision is not typed there): unverified, and the client takes the revision's name and number from the
request when the answer omits them.

**Client behaviour decided here** (all in `plugins/apigee-explorer-backend/src/apigee/`):

- Authentication: `google-auth-library` with Application Default Credentials and the `cloud-platform` scope (decision
  2). Backstage's `coreServices` (`@backstage/backend-plugin-api` 1.12.0: auth, auditor, cache, database, discovery,
  httpAuth, httpRouter, lifecycle, logger, permissions, permissionsRegistry, pluginMetadata, rootConfig, rootHealth,
  rootHttpRouter, rootInstanceMetadata, rootLifecycle, rootLogger, rootSystemMetadata, scheduler, urlReader,
  userInfo) has no service for Google credentials or for outbound API calls; `urlReader` reads files from the
  configured integrations ([Url Reader](https://backstage.io/docs/backend-system/core-services/url-reader)). The
  library is already in the lockfile through Backstage's own packages (9.15.1); the transport is the global `fetch`,
  so no HTTP library is added. A redirect is an error, never followed, so the bearer token cannot go to another
  host. The base URL must be `https`, or `http` for a loopback host (a local stub): the client refuses any other
  when it is built, before a token is asked for, so the token never travels in clear text to a named host. One check
  of `-common` (`checkApigeeBaseUrl`), called by the client and by the configuration reader, also refuses a query, a
  fragment, credentials and a percent-encoded path. The path of the base URL must be a sequence of plain
  segments (BREAKING CHANGE of the configuration contract, operator decision `base-url.plain-path`, 2026-12-17: use a
  plain path): an empty segment (`//`, one trailing slash is trimmed), a `.` or `..` segment, a `;`, a `%`, a backslash,
  a space and a control character are refused when the client is built and when the configuration is read, so that no
  server, gateway or chain of them can read the prefix in a way that differs from another (the earlier attempts listed
  the readings of an ambiguous path one by one, and each round found one more). The value is the origin plus the path as
  written, which the URL parser leaves untouched: the URL that is sent is the one that was checked. The guard on the URL
  that is sent stays as defence in depth and refuses a plain prefix that spells an entries path (`.../keyvaluemaps/m/entries`,
  in any case). The token
  is looked up before a slot of the limiter is taken (a slot reserved before a slow lookup would not be the moment of
  the send), then read again once the slot is granted, so that a token which expired during the wait is not the one
  that is sent (the library caches and refreshes it: an unexpired token costs nothing); both waits end when the caller's
  own signal aborts. A credentials error of the first read takes no slot; one of the second read, like an abort after
  the grant, gives the slot back (nothing was sent, so no quota is spent). An answer whose body cannot be read keeps its
  status unless it is a 2xx (a 401, 403, 404 or 5xx is mapped and retried as such; a 2xx is retried).
- Requests: only the thirteen allow-listed `GET` methods, each built by one function; the HTTP layer checks the
  method name, the path pattern, the query parameters and the absence of `/entries` again before sending. A name that
  would leave its path (`.`, `..`, empty) is refused, any other is percent-encoded.
- Limits: one limiter per client, a sliding window of `managementPerMinute` (default 600, LOT-006) started requests
  per minute, retries included; at most 4 reads in flight; 30 s per request; the run limit is the configured
  inventory timeout (default 10 minutes). 429, 5xx and network errors are retried up to 3 attempts with full-jitter
  exponential backoff (500 ms base, 8 s cap); 401 and 403 are not retried (`ApigeeAuthError`, with the method and the
  permission); 404 names the organisation, the environment or the proxy.
- Tolerance: unknown fields, and values of an enum the reference lists, are accepted in an answer (a later release may
  add either); a missing required field or a wrong type is an `ApigeeResponseError` with the JSON path.
- An environment named by the configuration that the organisation does not have is reported in the result and left out
  of the snapshot; the others are collected. A proxy revision or proxy key value map list that answers 404 after the
  proxy was listed, or a target server or flow hook that answers 404 after its list named it, is skipped with a
  warning (`resource-vanished`); only the per-environment list calls can report an environment as not found. A 403 on
  the revision metadata or the key value map names of a proxy that `apis.list` omitted skips that read with a warning
  (`proxy-unreadable`, which names the refused read; the deployments of the proxy and the read that succeeded stay
  in the snapshot) and keeps the snapshot `partial`: this is a choice made without live verification (whether such
  a proxy can be read at all is open, #77 and LOT-027); a 403 anywhere else ends the run. Any other error ends the run,
  with no further request started.
- Coverage (decision 9): the snapshot is `partial` when a deployment, or a proxy name given by the caller from
  another source (`spaces.json`, the desired state), is absent from `apis.list`; `unlisted` lists the names and the
  warning `inventory-partial` names the organisation-level grant (`docs/iam-permissions.md`). The revision metadata and
  the key value map names of such a proxy are still read when a configured environment deploys it; a name that only
  an unconfigured environment, or only the caller, names counts toward `unlisted` and the partial coverage and gets no
  detail read.

## Amendment, LOT-008 (proposed, awaiting the operator): PostgreSQL only, and how a partial run is stored

- **PostgreSQL only** (suite contract, SUITE.md §3: "SQLite is never a target"). Issue #15 asked for SQLite and
  PostgreSQL in the test matrix; the migrations and the store are tested on PostgreSQL 16 only, and with another
  client the plugin logs why and collects nothing. Consequence for demo mode (LOT-012): it needs PostgreSQL or a store
  of its own.
- **One row per organisation**, the snapshot as JSON with the previous content of the environments the last run could
  not read (`staleEnvironments`, each with its date). A stale environment is **not** merged back into the snapshot: the
  engines keep saying "not checked" or "unknown" for it, and the API (LOT-011) shows the old content as old.
- **One lock** besides the global scheduler scope: a PostgreSQL session-level advisory lock, as `withAdvisoryLock` of
  gcp-core does, so a task that outlives its scheduler timeout cannot write at the same time as the next one.
- **One environment that fails** (403, a request that keeps failing or times out, on a read of that environment) does
  not end the run: it is left out with its deployments, listed in `notCheckedEnvironments`, the snapshot is `partial`,
  and the reason class is stored. A failure of an organisation-level or per-proxy read, a response of an unexpected
  shape, or no readable environment still fails the run.

## Amendment, issue #126 (2026-12-24): `Deployment.serviceAccount`

Source: the REST API definition (`https://apigee.googleapis.com/$discovery/rest?version=v1`, revision 20261212).

- `Deployment.serviceAccount`: "The full resource name of Cloud IAM Service Account that this deployment is using, eg,
  `projects/-/serviceAccounts/{email}`."
- `organizations.deployments.list` and `organizations.environments.deployments.list`, for proxies and, with
  `sharedFlows=true`, for shared flows, answer with a list of `Deployment`. Unlike `state`, `errors`, `instances`,
  `pods` and `routeConflicts`, the field is not marked "displayed only when viewing deployment status". No new call
  and no new permission.
- **Unverified:** whether those listings actually fill it. The items observed for M7 did not carry it, and it is not
  known whether those deployments had a service account. To check with one recorded response of a deployment made with
  a service account; until then an absent value is `unknown` in drift (ADR 0004).

## Amendment, issue #127 (2026-12-24): API products

Only with `apigeeExplorer.drift.compareApiProducts`, the collector reads (see the amendment of #154):

| Call | Permission |
|---|---|
| `GET /v1/organizations/{org}/apiproducts?expand=true` | `apigee.apiproducts.list` |

Source:
[organizations.apiproducts.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts/list)
(read 2026-12-24): permission on the organisation, `expand=true` for the details, at most 1,000 products per answer,
paged with `startKey` and `count`; the response carries no page token, so a full page means there may be more. "If the
resource has the `space` attribute set, the response may not return all resources": grant at organisation level (§9).
A refused or truncated read is `partial`, never `complete`.

## Amendment, issue #154 (2026-12-25): the API products are listed when asked

With `apigeeExplorer.drift.compareApiProducts` on, and only then, the client calls a fourteenth method,
[`organizations.apiproducts.list`](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts/list)
(`apigee.apiproducts.list` on the organisation), with `expand=true`, `count=1000` ("The limit is 1000") and, past a
full page, `startKey`, the name of the product the next page starts with (the parameter "gets a list of API products
starting with a specific API product"; the repeated product is counted once). A page that is not full is confirmed by one more call, the page not saying that a short
answer is the last one. At most 21 calls, within a quarter of the run's time limit. A refused or failed
read, a product whose compared field has another type, or the bound reached, leaves the products `partial` (warning `api-products-partial`) and the rest of the
inventory whole. The page warns that a resource with the `space` attribute may be left out.

## Amendment, issue #39 (2026-12-26): the permissions of the reference deployment

[docs/iam-permissions.md](../iam-permissions.md) lists one row per method the client calls; a test ties it, the custom
role and the Terraform example to the allow-list. Each of the eleven permissions is listed as `SUPPORTED` in custom
roles ([support level](https://docs.cloud.google.com/iam/docs/custom-roles-permissions-support), read 2026-12-26),
which closes the open question of §Open. That the role is enough has not been tried on a real organization.

## Amendment, issue #30 (2026-12-28): the backend checks the CI token itself

**Accepted** by the owner on 2026-12-30, on this question only (`docs/DECISIONS.md` › `refresh.verifier`: "yes"): the
plugin checks the CI token itself.

Section 11 had the CI token checked by a `backend.auth.externalAccess` entry of `type: jwks` plus a subject allow-list.
That entry checks issuer and audience, not the claims that say the branch is protected, how the run started or which
workflow runs. So the plugin verifies the token itself, GitLab first and GitHub second, on one route of its own
(`POST /api/apigee-explorer/v1/refresh/ci`) opened in the backend's authentication policy only when a caller is
configured. `apigeeExplorer.refresh.callers` therefore holds an issuer and an audience, which section 11 kept out of
the plugin's configuration; they are the adopter's values and no secret. `allowedSubjects` is read by nothing. A
request during a run gets the next one, which starts after the minimum interval.

**Proposed**, our choices, not yet put to the owner:

- the Google ID token and static token alternatives of section 11 are not accepted by this route;
- a request names a scope only: `environment` is not taken, the collector reading all of them;
- a token serves once per scope, and is told the same run again.
