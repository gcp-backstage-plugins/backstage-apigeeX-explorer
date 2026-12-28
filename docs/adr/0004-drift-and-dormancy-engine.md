# 0004 — Drift and dormancy engines: pure functions over normalised snapshots

**Status:** Accepted — 2026-11-30 (operator, accepted at the merge of PR #72)

## Context

Two verdicts carry the value of the product and the risk of being wrong: "this differs from the IaC" and "this is
dead, clean it up". A wrong "dormant" on a quarterly batch API destroys trust in the tool; a gap between the IaC
and what runs that is not shown defeats its purpose (operator decision `drift.policy`: every gap is a deviation). These rules must be testable exhaustively, without Backstage, GCP or a
clock.

Inputs available (ADR 0003): the observed snapshot (deployments with revision per environment, shared flows, target
servers, KVM names), daily `message_count` and `is_error` sums per proxy and environment over at most 92 days
([Limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits),
[Analytics reference](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/analytics-reference)), a
persisted last-seen date, and the two adopter documents (ADR 0002). The harness asks that "all testable logic goes
into the engine" (`.harness/docs/ESSENTIALS.md`).

## Options

1. **Logic in the collectors and routes.** Fewer files; every rule test needs HTTP mocks, a database and fake
   timers. Rejected.
2. **Logic in SQL** over the snapshot tables. Fast, but tied to the database engine (SQLite in development,
   PostgreSQL in production) and hard to test rule by rule. Rejected.
3. **A rule DSL or expression language in `app-config.yaml`.** Flexible, but a language to specify, secure and
   document, for rules that are thresholds over windows. Rejected for 0.1.0.
4. **Pure functions in `-common`, declarative threshold rules** (chosen).

## Decision

1. The engines live in `plugins/apigee-explorer-common/src/engine/`. They are **pure**: no I/O, no `Date.now()`
   (the evaluation instant `now` is an argument), no logging, deterministic output order. They import only the
   contract types.

2. **Unit of analysis: the API proxy per environment** `(organization, environment, proxy)`. Decided 2026-11-30 on
   measurement (M6): the unit stays the proxy per environment; **`proxy_pathsuffix` is never queried** (over 10,000
   distinct suffixes on one proxy, built from resource ids in paths: the query truncates at the row limit and hides
   whole proxies), and the `proxy_basepath` dimension adds nothing (one value per proxy everywhere). A finer
   granularity would need a new decision and a superseding ADR.

3. **Spaces resolver** `resolveSpaces(spaces, proxyNames, annotations) → { bySpace, unassigned, conflicts }`.
   Explicit proxy names win over `proxyPatterns`; a proxy matched by the patterns of two Spaces, or named in two
   Spaces, is a `conflict` (reported, non-fatal, assigned to neither); a proxy matched by nothing goes to
   `unassigned`. This is the single place where a double assignment is handled: the contract parser accepts such a
   document (ADR 0002 §7). The pattern syntax and the shape of the result are in ADR 0005 §7 (amended 2026-11-30).

4. **Matrix builder** `buildMatrix(snapshot, environments) → MatrixRow[]`: one row per proxy, one cell per
   configured environment (`deployed` with revision and deploy time, or `absent`), plus per-environment resources.
   The order of `environments` in the configuration is the order of the columns.
   *Amended 2026-11-30 (LOT-010):* the signature is `buildMatrix(snapshot, environments, spaces?) → Matrix`. `Matrix`
   carries `rows` and, with them, the snapshot's `coverage` and `unlisted` (a partial inventory is never read as
   complete), the columns and the organisation's KVM names. There is one row per API proxy **and per shared flow**
   (`kind`); a name that is deployed or in `unlisted` but absent from the list gets a `listed: false` row. A cell is
   `deployed` (every revision observed there, each with its optional deploy time), `absent`, or `unknown` (the
   environment is not in the snapshot, or the snapshot is partial: ADR 0003 §9). The optional third parameter is the
   resolver output of point 3, read as is and never re-evaluated; it only adds each proxy row's assignment.
   `revisionSkew` is `yes` when more than one distinct revision is deployed in the row (across environments or two in
   one; revisions compared as opaque strings), `unknown` when the deployed cells do not differ but a cell is
   `unknown`, `no` otherwise.

5. **Drift** `computeDrift(desired, observed, { now, maxDesiredAgeHours, exclusions }) → DriftReport`, under the
   operator's standing decision `drift.policy` (`docs/DECISIONS.md`): **Apigee X is the truth of what runs; the
   desired state is compared to it and the slightest gap on any compared attribute is a deviation.** No tolerance,
   no silent ignore.
   - **Compared attributes** (the complete list; it is also the content of the desired-state contract, ADR 0002).
     All comparisons are exact: case-sensitive, no trimming, no default-value equivalence.

     | Resource (per environment unless said) | Identity | Compared attributes |
     |---|---|---|
     | API proxy deployment | proxy name | presence; `revision`, `serviceAccount` |
     | Shared-flow deployment | shared flow name | presence; `revision`, `serviceAccount` |
     | Target server | name | presence; `host`, `port`, `enabled`, `protocol`, `tls.enabled`, `tls.clientAuthEnabled`, `tls.ignoreValidationErrors`, `tls.enforce`, `tls.protocols`, `tls.ciphers`, `tls.keyStore`, `tls.keyAlias`, `tls.trustStore`, `tls.commonName.value`, `tls.commonName.wildcardMatch` |
     | Flow hook | hook point (`PreProxyFlowHook`, `PostProxyFlowHook`, `PreTargetFlowHook`, `PostTargetFlowHook`) | attached shared flow (or none) |
     | Key value map (names only; environment, organisation and proxy scope) | scope + name | presence |
     | API product (organisation; only with `drift.compareApiProducts`) | name | presence; `displayName`, `approvalType`, `environments`, `proxies`, `quota.limit`, `quota.interval`, `quota.timeUnit` |

     Sources of the observed side:
     [TargetServer and TlsInfo](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers)
     (`host`, `port`, `isEnabled`, `protocol`, `sSLInfo.enabled`, `sSLInfo.clientAuthEnabled`,
     `sSLInfo.ignoreValidationErrors`, `sSLInfo.enforce`, `sSLInfo.protocols[]`, `sSLInfo.ciphers[]`,
     `sSLInfo.keyStore`, `sSLInfo.keyAlias`, `sSLInfo.trustStore`, `sSLInfo.commonName.value`,
     `sSLInfo.commonName.wildcardMatch`; `sSLInfo.ciphers[]` is compared element by element, order included; the
     order of `sSLInfo.protocols[]` is ignored since 2026-12-26, amendment at the end),
     [FlowHook](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks)
     (`flowHookPoint`, `sharedFlow`), deployments and KVM lists (ADR 0003). KVM entries and the content of keystores
     and truststores (keys, certificates) are never read and therefore not compared: `keyStore`, `keyAlias` and
     `trustStore` are the resource identifiers (strings) the target server refers to, `commonName.value` the
     expected certificate common name (a string) and `commonName.wildcardMatch` a boolean (whether that name is
     matched as a wildcard), as `TlsInfo` and `CommonName` define them.
   - **Findings**, per resource and environment. The first three are **deviations**:

     | Kind | Deviation | Meaning |
     |---|---|---|
     | `missing` | yes | declared in the IaC, not observed in Apigee |
     | `unmanaged` | yes | observed in Apigee, not declared in the IaC: **always**, whether or not the export says it covers that resource kind or environment |
     | `changed` | yes | both present, at least one compared attribute differs; one entry per attribute with `expected` and `actual` |
     | `in-sync` | no | declared and observed, every declared attribute equal |
     | `excluded` | no | matches an explicit exclusion of the configuration; still listed, with the exclusion's reason |
     | `unknown` | no | comparison impossible for this item (see report-level deviations) |

   - **`coverage` in the desired state is metadata of the export only** (what the adopter's job says it exported).
     It is displayed; it never suppresses a finding.
   - **Exclusions exist only as explicit configuration** (`apigeeExplorer.drift.exclusions[]`: resource type,
     optional environment, name or pattern, mandatory `reason`; ADR 0007). An excluded item is reported as
     `excluded`, shown in the UI, and not counted as a deviation. An exclusion that matches nothing is reported as
     unused. There is no other way to silence a finding.
   - **An attribute the document does not declare for an item** (for example a deployment without `revision`)
     cannot be compared: the finding lists it under `notDeclared` and the UI shows it; it is never assumed equal.
     **Not declared means "not managed", and it is not a deviation** (stated 2026-11-30): `notDeclared` entries do
     not count in the deviation counts of the report and do not turn an `in-sync` item into `changed`; they are
     information. Every attribute of the table above beyond an item's identity is optional in the desired-state
     contract (ADR 0002 §8), including whole arrays (for example no `flowHooks[]`). Two things stay deviations,
     under the standing decision `drift.policy` and whatever `coverage` says: an observed **item** the document
     does not declare (`unmanaged`: a proxy, shared flow, target server or KVM absent from the document, or a flow
     hook with a shared flow attached when the document declares no `flowHooks[]`), and a declared attribute whose
     value differs (`changed`). A hook point with nothing attached is not an item: the four hook points are fixed
     by the platform, so nothing is reported for one that has no shared flow and is not declared.
   - **Report-level deviations.** When comparison is impossible the pipeline gap is itself a deviation, shown as a
     red banner: `desired-state-stale` (older than `maxDesiredAgeHours`), `desired-state-invalid`,
     `desired-state-absent` (drift is configured and no document could be loaded), `inventory-incomplete`
     (ADR 0003 §9). In the first three cases every item is `unknown`; with an incomplete inventory, observed items
     are compared normally and a declared item that is not observed is `unknown` instead of `missing`.
     Drift that is simply not configured (no desired-state source) is not a deviation: the feature is off and the
     UI says so.
   - Every finding carries `kind`, `resourceType`, `name`, `environment`, the attribute entries, `notDeclared`, and
     the `sourceUrl` of the declaration when the desired state gives one (action link "IaC source"). The report
     carries deviation counts per Space and per environment.
   - **Display rule** (LOT-020): deviations are the default view and sort, with red badges and counts per Space and
     environment; nothing collapses or hides deviations by default.

6. **Dormancy** `classifyUsage(deployments, usage, lastSeen, rules, exceptions, now) → UsageVerdict[]`.
   - Per `(environment, proxy)` it computes, for each configured window (default 7, 30, 90 days): requests, errors,
     error rate = `sum(is_error) / sum(message_count)`, and `lastCallDate` (the last day with traffic in the data or
     the persisted last-seen date).
   - Rules are evaluated in order; the first that matches gives the status. **No rule and no exception class is
     built in** (ADR 0007): with no `rules`, usage is shown and nothing is classified. Rule ids, exception classes
     and environment names are opaque strings chosen by the adopter. Shape in `app-config.yaml` (the values are an
     illustration, as in `templates/app-config.example.yaml`):

     ```yaml
     apigeeExplorer:
       dormancy:
         windows: [7, 30, 90]            # days, each <= 90 (the only built-in default)
                                         # one request spans <= 92 days, longer ranges are chunked (ADR 0003 §3)
         rules:
           - id: dead                    # status name shown in the UI
             windowDays: 90
             maxRequests: 0              # matches when requests <= maxRequests over the window
             minDeployedDays: 90         # grace period: a recent deployment never matches
             severity: high              # info | low | medium | high
           - id: dormant
             windowDays: 30
             maxRequests: 0
             minDeployedDays: 30
             severity: medium
           - id: failing
             windowDays: 7
             minRequests: 100
             minErrorRate: 0.5
             severity: medium
             environments: ["<env-name>"] # optional restriction, names from organizations[].environments
         exceptions:
           batch:                        # value of lifecycleException
             skipRules: [dormant]        # or "all"
             windowDaysOverride: 90      # optional, applied to the remaining rules: can only remove matches
     ```

   - Result status: the matching rule id, or `active`, or `exempt` (an exception removed every matching rule; the
     exception and the rule it silenced are kept in the verdict), or `unknown`.
   - **`unknown`, never dormant, when data is missing**: Analytics unavailable or failing for the environment, usage
     run older than the configured tolerance, or **coverage shorter than the window of a rule that could still
     match**. `dataCoverageDays` is the number of consecutive days, ending at `now`, for which usage data was
     collected (the stored daily buckets); each verdict states it. A rule matches only when its whole window is
     covered (`dataCoverageDays >= windowDays`). With a shorter coverage, a rule is decided only by evidence that it
     cannot match (for a `maxRequests` rule: more requests than `maxRequests` in the covered days; for a rule with
     `maxRequests: 0` only, also a last-seen date inside the window, which proves at least one request but not how
     many); otherwise it is undecided, and since rules are evaluated in order, the verdict is
     `unknown` and names that rule. A persisted last-seen date **older** than the window is never evidence of zero
     traffic over the days not covered: it proves when traffic was last seen, not that nothing came since. A partial
     inventory (ADR 0003 §9) does not change a verdict by itself, but every list of candidates carries the
     `inventory-incomplete` warning, since proxies may be missing from it.
   - **Exceptions** are declared per proxy as `lifecycleException: "<class>"` in `spaces.json`, or with the
     annotation `apigee.googleapis.com/lifecycle-exception` on the entity (ADR 0005); `spaces.json` wins on conflict.
     A class not defined in `exceptions` is a configuration warning and exempts nothing. An exception may carry
     `expiresAt`; once expired it no longer applies and the verdict says so.
   - **An exception can only make a verdict less severe** (severity order: `active` and `exempt`, then `info`,
     `low`, `medium`, `high`; an exception never turns a verdict into `unknown`). `skipRules` removes rules;
     `windowDaysOverride` adds a condition, it never replaces one: a remaining rule matches only if it matches over
     its own window **and** over the override window, and an override window the data does not cover makes the rule
     not match (never `unknown`). If, with the exception applied (`skipRules`, `windowDaysOverride` or both), the
     first matching rule is more severe than the verdict without the exception (a rule id is always more severe than
     `active`, `exempt` or `unknown`), the verdict is `exempt` and names the rule the exception silenced. If, with the
     exception applied, evaluation stops on a rule left undecided by coverage, the verdict stays `unknown` only when
     it was `unknown` without the exception; otherwise (a rule matched before it without the exception) the verdict
     is `exempt` and names the rule the exception silenced, never `unknown`.
   - Configuration is validated at start-up (window over 90, duplicate rule id, unknown rule in `skipRules`): the
     backend refuses to start the usage collector with a precise message, the rest of the plugin keeps working.

7. **Tests** are table-driven, written first, and include property checks: adding an exception never makes a
   verdict more severe (skipped rules and window override alike); every observed resource that is neither declared
   nor excluded yields `unmanaged`; changing one compared attribute yields exactly one `changed` entry; with no
   usage data no proxy is `dead`; with coverage shorter than a zero-traffic rule's window and no traffic seen, the
   verdict is `unknown`, whatever the last-seen date before the window; adding an exception never turns a verdict
   into `unknown`.
   The synthetic organisation in `fixtures/` contains one case per finding and status.

## Consequences

- The verdicts can be reproduced from stored inputs: a user who disputes "dead" gets the windows, the rule and the
  data coverage that led to it.
- The same engine runs in the backend, in tests and, later, in a CLI report, with identical results.
- New rule types mean a contract change of the configuration (`config.d.ts`) and of the engine: deliberate friction.
- The plugin never deletes or undeploys anything: "clean up" is a report and action links.

## Decided after review

- Target-server TLS attributes (`ignoreValidationErrors`, `enforce`, `protocols`, `ciphers`, and the references
  `keyStore`, `keyAlias`, `trustStore`, `commonName`) are compared in 0.1.0,
  per `drift.policy` (docs/DECISIONS.md: the slightest gap is a deviation): they are in the table of §5 and in the
  desired-state contract (ADR 0002 §8); LOT-004 and LOT-018 carry them. Like every attribute, one the export omits is
  reported under `notDeclared`.

## Open questions

- *Closed 2026-11-30:* **endpoint granularity** (operator): the brief says "per proxy/endpoint". The unit is the
  proxy per environment (§2); measured cardinality rules out the path suffix and the base path adds nothing. The
  decision DEC-2 (#3) is answered by this.
- *Closed 2026-11-30:* the response shape and permission of `flowhooks.list` → `GET …/flowhooks` returns an array of
  hook-point names, permission `apigee.flowhooks.list`; `GET …/flowhooks/{flowhook}` returns
  `{flowHookPoint, continueOnError, sharedFlow?}`, permission `apigee.flowhooks.getSharedFlow` (ADR 0003, M7).
  LOT-005 records the fixtures, LOT-027 the permissions.

## Measurements of the first use case (2026-11-30)

Source: the measurements M5, M6 and M7 of [FIRST-USE-CASE.md](../FIRST-USE-CASE.md), taken on the first real use
case (orders of magnitude only, ADR 0007).

**M5, what the IaC can export (drift).** Exportable now: the proxy and shared-flow revision, the target server
`host`, `port` and `tls.enabled`, the KVM names. With effort: the other target-server TLS attributes, all unused live
today. Not exportable: flow hooks (not codified; live, the four hook points exist with nothing attached). What it
changes:

- **Amended (§5): every attribute beyond an item's identity is optional, and an attribute the adopter does not
  declare is "not managed", not drift.** The text already reported it under `notDeclared` and never assumed it
  equal; it now says in addition that it is not a deviation and not counted, and what stays a deviation (an
  observed item that is not declared, a declared attribute that differs). `coverage` still never suppresses a
  finding.
- Consequence on the first use case: the TLS attributes beyond `tls.enabled` and the flow hooks are `notDeclared`
  until the adopter's export grows; with the four hook points empty live, no `unmanaged` hook is raised.
- The deviation counts of LOT-020 exclude `notDeclared`; the detail panel still lists them.
- The drift table of §5 and the contract stay the same list (a test compares them, ADR 0002 §8); only the
  required-ness changes.

**M6, traffic (dormancy).**

- `stats.get` refuses a range over 92 days (HTTP 400): a request spans at most 92 days and a longer range is
  chunked (ADR 0003 §3). The configured windows stay at most 90 days (§6).
- **The unit stays the proxy per environment** (§2 amended): `proxy_pathsuffix` explodes and truncates, `proxy_basepath`
  has one value per proxy. Never query either.
- A `stats/apiproxy` query over 90 days took 2 to 8 s per environment; the observed retention was about 14 months.
- Zero-call proxies are a large share in non-production and a smaller one in production, so the feature has real
  value on this use case.
- The adopter wants, as its own configuration: dormant = no call in 30 days, dead = no call in 90 days, with
  exceptions, and thresholds overridable **hierarchically**: global, then Space, then proxy, the most specific
  winning. **§6 is unchanged: no rule is built in**, and the two classes above are the adopter's configuration (the
  example of §6 already shows that shape, with placeholder values). The hierarchical override is an additive
  extension of the configuration, not decided here: issue #67, extending LOT-022 (#33); until it ships, the
  global rules and the per-proxy exceptions of §6 apply.

**M7, shapes.** The `flowhooks` shapes and permissions are recorded in ADR 0003; the compared attribute of a hook
point stays its attached shared flow (`sharedFlow`), read with one `GET` per hook point.

## Amendment, LOT-018 (2026-11-30): choices the drift engine had to make

What §5 left open, decided while building `computeDrift` (`plugins/apigee-explorer-common/src/engine/drift.ts`, PR #84).
None changes the policy or the compared list; each is additive and can be revisited by a later amendment.

- **Input.** `computeDrift(desired, observed, { now, maxDesiredAgeHours, exclusions })` takes `desired` as a tagged
  value: `{ status: 'loaded', document }`, `{ status: 'invalid' }` or `{ status: 'absent' }`. The loader (LOT-017)
  produces it; "drift not configured" never reaches the engine. `now` is a `Date` or an RFC 3339 string; an invalid
  `now` or a negative `maxDesiredAgeHours` is a programming error (`RangeError`).
- **`generatedAt`.** A document with an unreadable `generatedAt`, or dated more than five minutes after `now`, is
  `desired-state-invalid` (report `desiredState.reason`: `unreadable-generated-at` or `generated-at-in-future`), never
  fresh and never clamped: a distant future date means the export clock is wrong. Within the allowance
  (`GENERATED_AT_FUTURE_SKEW_MS`, 5 minutes inclusive, a fixed constant and not a configuration key) the clock of the
  CI runner may run ahead of the plugin's, and the age is taken as 0. A document exactly `maxDesiredAgeHours` old is
  not stale.
- **Incomplete inventory.** `coverage: partial` (a deployed proxy absent from `apis.list`, or a truncated proxy or shared flow deployment listing: ADR 0003 §9) is global: every declared item that is
  not observed is `unknown` (`inventory-incomplete`), whatever its resource kind or environment. A declared
  environment the snapshot did not observe makes only the items of that environment `unknown`; `missing` elsewhere
  stays `missing`. Both add the report-level deviation `inventory-incomplete`.
- **Exclusions.** An exclusion matches the resource type exactly, the environment if it names one (an
  environment-specific exclusion never matches an organisation-scope item), and the name exactly or by `pattern`. The
  pattern syntax is not defined by ADR 0007: until the shared name-pattern compiler is used, `*` matches any run of
  characters, every other character is literal, the whole name must match, case-sensitively. An exclusion applies to
  any item of its type, declared or not; the first match in configuration order gives the reason and every match counts
  as used. Under a stale, invalid or absent document an item stays `unknown` (the exclusion still counts as used).
- **Flow hooks.** A hook declared without `sharedFlow` is in sync whether or not something is attached, with
  `sharedFlow` under `notDeclared` (the four points always exist, so nothing is missing). A hook declared with a shared
  flow and nothing attached is `missing`.
- **Key value maps.** The identity of a proxy-scope map is `<proxy>/<map>`. Apigee lists them per proxy, so a map is
  observed in each environment where its proxy is deployed; a map of a proxy deployed nowhere is observed once, with
  `environment: null`, and is `unmanaged` unless declared or excluded. A declared proxy map is compared only where its
  proxy is deployed (elsewhere the finding on the proxy speaks for it, so nothing is counted twice); for a proxy
  deployed nowhere it is matched with the map Apigee lists for it, if any.
- **Findings and counts.** A finding carries the `sourceUrl` of the declared proxy, `hint` when a name or a value differs
  only in case or whitespace, and `reason` (the exclusion's, or the cause of an `unknown`). Report-level deviations count
  in the report's deviation total, not in the per-environment counts. Counts per Space are computed by LOT-019 from the
  findings (`countDriftFindings`) and the Spaces resolver (LOT-009), since the engine does not take the Spaces.

## Amendment, issue #125 (2026-12-24): environments a Space may deploy in

`spaces.json` 1.1 adds `spaces[].allowedEnvironments` (ADR 0002). `checkAllowedEnvironments(spaces, resolution,
observed, { knownEnvironments })`, a pure function of `-common`, gives one finding per proxy and environment outside the
list of the proxy's Space. It is an additional finding: `computeDrift`, its counts and the decision `drift.policy` are
unchanged, and `drift.exclusions[]` does not apply to it.

- A Space without the list has no restriction; neither has a Space known only from the catalog annotations.
- A proxy in a conflict between Spaces, or unassigned, is not evaluated.
- Shared flows are not in a Space and are not evaluated.
- Environment names are compared exactly. A name of the list that is not in `knownEnvironments` (all the environments
  of the organisation, not only the configured ones) is a warning with its JSON pointer.
- The report lists in `notCheckedEnvironments` the environments that exist and that the snapshot did not read
  (`knownEnvironments`, the snapshot's own list and those its deployments name): a deployment there gives no finding,
  so they are "not checked". Its `coverage` is then `partial`, as with a partial snapshot: no finding does not mean no
  deployment outside.

The API serves it since LOT-011 (issue #20), with "not checked: conflict" for a proxy claimed by several Spaces; the
screens are issue #23. The API gives the engine, as known environments, the configured ones and every one the collection
names.

## Amendment, issue #126 (2026-12-24): the service account of a deployment

`serviceAccount` is a compared attribute of a proxy and of a shared-flow deployment (table of §5). The REST API
definition writes one account two ways: `Deployment.serviceAccount` is `projects/-/serviceAccounts/{email}`, the
`serviceAccount` parameter of `deploy` is the bare `{ACCOUNT_ID}@{PROJECT}.iam.gserviceaccount.com`. That exact prefix
is removed on both sides and the e-mails are compared exactly; the report shows the values as written. A prefix that
names a project (`projects/{PROJECT_ID}/serviceAccounts/…`, a form of the IAM API that the Apigee reference does not
show) is not removed: it is `changed`, with a hint. **Accepted** (`docs/DECISIONS.md` › `drift.same-value`), a
clarification of `drift.policy`. One difference from the other attributes: when the document declares it and the response has none, it is
not `changed`, it is listed under `unobserved` on the finding, which is then `unknown` (`attribute-not-observed`)
unless another attribute already makes it `changed`. Never `in-sync`. The reason: no reference says that the listings
fill the field, so its absence proves neither a gap nor a match. It does not count as a deviation.

## Amendment, issue #127 (2026-12-24): API products, behind a switch

Decision `drift.api-products` (docs/DECISIONS.md). `computeDrift` takes `compareApiProducts`
(`apigeeExplorer.drift.compareApiProducts`), **false by default**.

- **Off:** observed and declared products are ignored; findings, counts and deviations are what they were. A document
  that declares `apiProducts` gets the report warning `api-products-not-compared`.
- **On:** products are items of the organisation scope (`environment: null`) with the attributes of the table of §5,
  under `drift.policy`: `missing`, `unmanaged` (whatever `coverage` says), `changed`, exclusions as for any item.
- **Partial:** a product list that was not read, refused or truncated (`apiProducts.coverage` of the snapshot, or no
  `apiProducts` at all) gives `apiProducts.coverage: partial` in the report and the report deviation
  `inventory-incomplete`; a declared product that is not observed is `unknown`. Other resources are unaffected.
- **Lists:** `environments` and `proxies` are bindings and are compared as sets (order and repetition mean nothing):
  **accepted** (`docs/DECISIONS.md` › `drift.same-value`), a clarification of `drift.policy`. The other compared lists,
  `tls.protocols` and `tls.ciphers`, stay compared in order (§5; `tls.protocols` changed on 2026-12-26).
- **Not compared:** operation groups and their quotas, `apiResources`, `scopes`, `attributes`, the description and the
  other fields of `ApiProduct`. A product that binds its proxies through operation groups is not covered by `proxies`:
  its finding has `notCompared: ['operationGroups']`.

## Amendment, PR #140 (2026-12-24): environments that are not checked

The plugin reads the configured environments only (ADR 0003). Nothing about the others is an all-clear:

- The snapshot carries `notCheckedEnvironments` (absent when empty): the environments that a deployment listing names
  and that the run did not read, and those that answered 404. It is part of the completeness of the snapshot and does
  not change `coverage`, which says whether what was read is complete.
- `computeDrift`, `buildMatrix` and `checkAllowedEnvironments` each give `notCheckedEnvironments`: the snapshot's
  list, the environments of its deployments and those they are asked about (declared ones, columns, known ones) that
  the snapshot did not read. `computeDrift` counts no deviation for one that is not declared.
- Limit: the names come from the deployment listings, so an environment that holds no deployment (only target
  servers, flow hooks or key value maps) is not listed unless it is named otherwise; with a truncated listing
  (`coverage: partial`) a name may be missing too.

## Amendment, LOT-034 (2026-12-25): exceptions set by annotation are a setting

Section 6 takes a lifecycle exception from `spaces.json` or from the annotation of an entity. **Accepted**
(`docs/DECISIONS.md` › `annotations.lifecycle-exception`): the annotation is taken only when
`apigeeExplorer.annotations.lifecycleExceptions` is `true`, **off by default**, because it is for whoever can write a
catalog entity to set. `spaces.json` is unchanged.

**Proposed, awaiting the operator:** when on, it applies only to a proxy placed in the entity's own Space, and two
different classes there apply neither.

## Amendment (2026-12-26): order of the TLS lists

Decision of the owner (`docs/DECISIONS.md` › `drift.tls-lists`,
[#127](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/issues/127#issuecomment-8097172885)): the
order is ignored for `tls.protocols` and kept for `tls.ciphers`. Both sides of `tls.protocols` are sorted before they
are compared; a value repeated on one side only is still a difference, and a finding shows the two lists as written.

## Amendment (2026-12-28): when a proxy is called unused

Proposed (`docs/DECISIONS.md` › `dormancy.too-recent`, `dormancy.read-date`, `dormancy.traffic`), issue #33. It
narrows §6 and never widens it:

- a rule with `maxRequests` holds only for a proxy deployed for its whole window (and `minDeployedDays`); when nothing
  else holds, the verdict is `unknown` with `too-recent:<rule>`, or `deploy-date-unknown:<rule>` without a date;
- windows and `dataCoverageDays` end at the day of the read; a read in part, failed, too old or absent gives no rule;
- every call counted by Apigee is traffic, whatever its outcome or its caller.

