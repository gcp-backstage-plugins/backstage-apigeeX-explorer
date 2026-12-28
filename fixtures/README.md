# Fixtures

Recorded-style responses of a **synthetic, generic Apigee X organisation**, shared by the engine tests, the client tests
(LOT-007) and the demo mode (LOT-012, #21). Nothing here comes from a real platform: organisation `my-org`, environments
`env-dev`, `env-test` and `env-prod`, proxies named after a made-up shop (`orders-api`, `payments-api`, ...), hosts under
`*.example` (RFC 2606). Placeholders only (ADR 0007, `docs/DECISIONS.md` › `repo.genericity`).

The fixtures are **raw Apigee API responses**, not plugin contracts, with one exception: `expected/declared.json` (and
its invalid variant) is a `desired-state` contract document. The `spaces` and `desired-state` contracts are LOT-004
(`schemas/`), and nothing here changes them.

## Layout

```text
fixtures/apigee/
  dataset.json              the index: `now`, every raw file with the request it answers, the cases, the variants
  raw/organizations/my-org/ one JSON file per recorded response, at the path of its request
  raw/variants/             responses that replace one of the above in a variant (a partial inventory)
  expected/
    snapshot.json           the expected normalised `ObservedSnapshot` (`src/model/types.ts`)
    usage-series.json       the expected `UsageSeries` and the state of each Analytics run
    api-products.json       the expected API products, read only when their comparison is on
    usage.json              expected window totals, last call date and verdict per proxy and environment
    declared.json           what the adopter's IaC intends, a valid `desired-state` document
    drift.json              the expected finding of every observed or declared item
```

`dataset.json` lists each raw file with `kind` (which response schema applies) and `request` (`GET`, path, query). **A
raw file that is not listed, or a listed file that is missing, fails the self-test.**

## The self-test

`plugins/apigee-explorer-common/src/model/fixtures.test.ts` (run by `yarn test`) checks that:

- every raw response parses with the strict schemas of `src/model/rawSchemas.ts`, written from the reference pages
  below; **a field the reference does not document is an error**, and the message names the file and the JSON path;
- every request is a `GET` under `/v1/organizations/my-org`, never reads KVM entries, never names the dimensions
  `proxy_pathsuffix` or `proxy_basepath` (ADR 0004 section 2), and every `stats` request spans at most 92 days
  (ADR 0003 section 3);
- the age of a deployment (the grace period) is derived from `deployStartTime` and `dataset.now`, never read from the
  expected verdicts;
- all dates are relative to `dataset.now` (nothing is after it, every usage bucket is inside the 92-day range), and the
  test gives the same result under two different wall clocks;
- no value looks like a secret, an e-mail address or a host outside `example`, `example.com` or `example.org`;
- the expected snapshot and usage series equal what the raw responses normalise to (`src/model/normalize.ts`), the
  partial-inventory variant is detected, the window totals follow from the daily buckets, each verdict is re-derived
  from the rules of ADR 0004 section 6, and each drift finding is re-derived from the two sides;
- the index has at least one case for every finding kind and dormancy status of ADR 0004, and each case is found in
  the expected results.

## Conventions

- **`now`** is `dataset.now` (`2026-11-30T12:00:00.000Z`). A window of N days is the N UTC dates ending with the date of
  `now` (the current day is partial). Never read the wall clock when using these fixtures.
- **Usage buckets** are the `stats` response of `apiproxy` with `timeUnit=day`,
  `select=sum(message_count),sum(is_error)` (ADR 0003 section 3), one query per environment. The `Metric` description
  of the reference shows a bucket with `"value": "0.0"`, so a zero bucket is a documented form: `partner-sync-api` and
  `new-api` (prod) and `internal-tools-api` (dev) carry explicit zero buckets for their silent days, while other
  proxies have no bucket for a day without traffic and a proxy without any traffic is absent (see "Unverified").
  **The last call date is the last day with `requests` above zero**, never the newest bucket.
- **Data coverage** is the number of consecutive days collected, ending at `now`: 92 in `env-prod`, 20 in `env-dev`
  (collection started recently), 0 in `env-test` (its Analytics run failed: verdict `unknown`, no raw file, the error
  body of an unavailable API is not recorded). The variant `usage-run-stale` makes the last run of `env-prod` older
  than `illustrativeConfig.usageToleranceHours` (24, an illustrative key: ADR 0004 says only "the configured
  tolerance"): every verdict of that environment is then `unknown`.
- **The rules** behind the expected verdicts (`dataset.illustrativeConfig`) are the illustration of ADR 0004
  section 6: `dead` (90 days, no request, deployed at least 90 days), `dormant` (30 days), `failing` (7 days, at least
  100 requests, error rate 0.5 or more, `env-prod` only), exception classes `batch` (skips `dormant`), `longview`
  (`windowDaysOverride: 90`) and `quiet` (`skipRules: all`). An adopter
  configures its own; no rule is built in.
- **`expected/declared.json`** is the desired state, a valid `desired-state` document of the published contract
  (`schemas/desired-state.schema.json`, ADR 0002 section 8): `schemaVersion`, `generatedAt`, `generator`, `organization`,
  `source`, `coverage`, and `environments` as an array. It carries exactly the attributes of ADR 0004 section 5. The
  fixture test (`fixtures.test.ts`) reads it with `parseDesiredState` and with the independent JSON Schema validator
  that the contract's conformance tests use, so the file cannot drift away from the contract (issue
  [#78](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/issues/78)). The `generator`, `source` and `coverage`
  values are placeholders.

## Cast of proxies

40 proxies in `apis.list`; 14 are the cast below, 26 filler proxies (`customers-api`, ...) are deployed in the three
environments (a few not in production), in sync with the declared state and active where there is Analytics data.

| Proxy | Where | Case it exhibits |
|---|---|---|
| `orders-api` | dev, test, prod | `in-sync`; `active` in prod (steady traffic) and in dev (evidence in the 20 covered days); `unknown` in test (Analytics failed); has a proxy-scope KVM and a revision with `sharedFlows` and `targetServers` |
| `payments-api` | dev, test, prod | `changed` in prod: declared revision 3, observed 4; proxy-scope KVM `payments-limits` not declared (`unmanaged`) |
| `inventory-api` | dev, test | `missing` in prod (declared there, deployed nowhere in prod); in the `partial-inventory` variant `apis.list` omits it and the finding is `unknown` |
| `shipping-api` | prod | `unmanaged`: deployed, never declared |
| `legacy-orders-api` | prod | `dead`: no bucket in 92 days, deployed 400 days, last seen persisted on 2026-02-11 (outside the window) |
| `partner-sync-api` | prod | `dormant`: no traffic for 30 days, traffic earlier in the 90-day window; explicit zero buckets for the last 45 days, so the last call is 45 days before `now`, not the newest bucket |
| `quarterly-reports-api` | prod | `exempt`: would be `dormant`, exception class `batch` skips that rule |
| `retired-reports-api` | prod | `dormant`: the `batch` exception expired 29 days before `now` and no longer applies |
| `flaky-api` | prod | `failing`: last 7 days over 100 requests with an error rate of 0.5 or more |
| `new-api` | prod | `unknown` (`too-recent:dead`) with no traffic: deployed 10 days (derived from `deployStartTime` and `now`), after the start of the period; ten explicit zero buckets |
| `undeployed-api` | nowhere | listed by `apis.list`, deployed nowhere: every matrix cell is `absent` |
| `sandbox-api` | dev | `excluded`: matches the exclusion in `dataset.illustrativeConfig.driftExclusions`, which carries a reason; for usage, `unknown`: 20 covered days, no traffic and a persisted last call 150 days ago, which is outside the window and no evidence, so not `dead` |
| `internal-tools-api` | dev, test | `unknown` in dev: 20 covered days (all explicit zero buckets) cannot decide the 90-day rule; `unknown` in test (Analytics failed) |
| `ratings-api` | prod | `exempt`: would be `dormant`; class `longview` adds a 90-day window in which the proxy has traffic, so the rule no longer matches (`windowDaysOverride`) |
| `taxes-api` | prod | `exempt`: would be `dormant`; class `quiet` skips every rule (`skipRules: all`) |
| `wishlists-api` | prod | `dormant`: its `lifecycleException` names a class that is not defined, a configuration warning that exempts nothing |
| `legacy-orders-api`, `flaky-api` | prod | service account (drift): `changed` for the first, `unknown` for the second, which declares one that its deployment does not report; `orders-api` and `common-auth` are `in-sync` |
| `tracking-api` | dev, test, prod | declared without `revision` in dev: `in-sync` with `revision` under `notDeclared` |

Other resources: shared flows `common-auth` (all environments, also attached as the `PreProxyFlowHook` of `env-prod`),
`audit-log`, `rate-guard`, `dev-debug`, `trace-tail`, `unused-flow` (deployed nowhere), `error-handler` (`changed` in
prod), `cors-policy` (`unmanaged`), plus `legacy-auth-flow` declared and deployed nowhere (`missing`). Target servers
cover a changed host, two changed attributes at once, a protocol list in another order, a changed `tls.enabled`, a
fully declared TLS configuration (`in-sync`), a missing and an unmanaged server, a `GRPC_TARGET` protocol, and one
response without `isEnabled`, `protocol` or `sSLInfo`. The four flow hook points of each environment are recorded, with
one shared flow attached in each (`in-sync`, `missing`, `changed` and `unmanaged` cases). KVM names exist at
organisation, environment and proxy scope (names only, never entries).

The full list of cases (id, finding or status, environment, proxy, note) is `cases` in `dataset.json`; variants
(`partial-inventory`, `desired-state-stale`, `desired-state-invalid`, `desired-state-absent`) are `variants`.

## Sources: reference pages per response

All pages are under `https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/`; a page is cited by
its path after that prefix. Where the reference page does not show the response schema, the **REST API definition** it
is generated from, `https://apigee.googleapis.com/$discovery/rest?version=v1` (revision 20261112, read 2026-11-30), is
the source, named "definition" below. "ADR" is a measurement recorded in ADR 0003 or 0004.

| Kind (`dataset.json`) | Request | Fields used | Source |
|---|---|---|---|
| `environments.list` | `organizations.environments.list` | JSON array of environment names | `organizations.environments/list` (response `ListValue`); element type: see "Unverified" |
| `apiproducts.list` | `organizations.apiproducts.list` with `expand=true` | `apiProduct[]`: `name`, `displayName`, `approvalType`, `environments[]`, `proxies[]`, `quota`, `quotaInterval`, `quotaTimeUnit` | `organizations.apiproducts/list`, `organizations.apiproducts` (`ApiProduct`); an omitted list is empty |
| `apis.list` | `organizations.apis.list` with `includeRevisions`, `includeMetaData` | `proxies[]`: `name`, `revision[]`, `latestRevisionId`, `metaData.createdAt`, `metaData.lastModifiedAt`, `readOnly`, `apiProxyType` | `organizations.apis/list` (`ListApiProxiesResponse`), `organizations.apis` (`ApiProxy`); `EntityMetadata`: definition |
| `sharedflows.list` | `organizations.sharedflows.list` | `sharedFlows[]`: `name`, `revision[]`, `latestRevisionId`, `metaData.createdAt`, `metaData.lastModifiedAt` | `organizations.sharedflows/list`; `SharedFlow`: definition |
| `deployments.list` | `organizations.deployments.list`, without and with `sharedFlows=true` | `deployments[]`: `environment`, `apiProxy`, `revision`, `deployStartTime` (epoch milliseconds as an int64 string), `proxyDeploymentType`, `serviceAccount` (a few items; whether a listing returns it is unverified, ADR 0003) | `organizations.deployments/list` (parameters); `ListDeploymentsResponse` and `Deployment`: definition; observed shape: ADR 0003, M7 |
| `apis.revisions.get` | `organizations.apis.revisions.get` | `name`, `revision`, `displayName`, `createdAt`, `lastModifiedAt`, `basepaths[]`, `policies[]`, `sharedFlows[]`, `targetServers[]`, `type` | `organizations.apis.revisions` (`ApiProxyRevision`) |
| `keyvaluemaps.list` | `organizations.keyvaluemaps.list`, `organizations.environments.keyvaluemaps.list`, `organizations.apis.keyvaluemaps.list` | JSON array of map names | `organizations.environments.keyvaluemaps/list` (`ListValue`); the three scopes: ADR 0003 table; element type: see "Unverified" |
| `targetservers.list` | `organizations.environments.targetservers.list` | JSON array of names | `organizations.environments.targetservers/list` ("as a JSON array", `ListValue`) |
| `targetservers.get` | `organizations.environments.targetservers.get` | `name`, `host`, `port`, `isEnabled`, `protocol`, `sSLInfo` with `enabled`, `clientAuthEnabled`, `keyStore`, `keyAlias`, `trustStore`, `ignoreValidationErrors`, `protocols[]`, `ciphers[]`, `commonName.value`, `commonName.wildcardMatch`, `enforce` | `organizations.environments.targetservers` (`TargetServer`, `TlsInfo`, `CommonName`, `Protocol`) |
| `flowhooks.list` | `organizations.environments.flowhooks.list` | the four hook point names, which the page states it "always returns" | `organizations.environments.flowhooks/list`; ADR 0003, M7 |
| `flowhooks.get` | `organizations.environments.flowhooks.get` | `flowHookPoint`, `continueOnError`, `sharedFlow` (absent when nothing is attached) | `organizations.environments.flowhooks` (`FlowHook`); ADR 0003, M7 |
| `stats.get` | `organizations.environments.stats.get`, dimension `apiproxy` | `environments[].name`, `dimensions[].name`, `dimensions[].individualNames[]`, `dimensions[].metrics[]` with `name` and `values[]` of `{ timestamp, value }` | `organizations.environments.stats` (`Stats`, `EnvironmentStats`, `DimensionMetric`, `Metric`) and `organizations.environments.stats/get` (query parameters, `timeRange` example `04/15/2017 00:00~05/15/2017 23:59`); `Metric` value formats and the example bucket `{ "timestamp": 1548997200000, "value": "0.0" }`: the `Metric` description of the definition, also shown on the stats resource page |

The `apiproxy.end.json` files answer the one request the client sends after a page (`offset` = the rows received): an
environment with no dimension. What an empty page looks like is not documented (Unverified, item 5).

The `total.json` files are the total of each environment, asked without a dimension over the days that were over: the
sums of the recorded rows.

Metric names `sum(message_count)` and `sum(is_error)` are those of ADR 0003 section 3; the Analytics reference is
`https://docs.cloud.google.com/apigee/docs/api-platform/analytics/analytics-reference`.

## Unverified

What neither the reference pages, the definition nor the ADRs state. The fixtures take the most conservative reading
below; checking each item against a recorded or live response is issue
[#77](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/issues/77); what LOT-007 could check offline is in
"Status after LOT-007" at the end of this section.

1. **Elements of the `ListValue` responses** (`environments.list`, `targetservers.list`, the three `keyvaluemaps.list`):
   the pages say `ListValue` or "a JSON array" and type no element. The fixtures use name strings, as ADR 0003 records
   for `flowhooks.list` only.
2. **`apis.revisions.get`**: the method's response type in the definition is `HttpBody`; the fixtures take the JSON body
   to be the `ApiProxyRevision` of the resource page. Which fields of it are filled is not documented: the fixtures
   fill `sharedFlows[]` and `targetServers[]` for two proxies only, as the reference says they are not always present.
3. **Shared-flow deployments**: `Deployment` has no shared-flow field, so the fixtures put the shared flow name in
   `apiProxy` and omit `proxyDeploymentType`. ADR 0003 records only that the two kinds are told apart by which call
   returned the item.
4. **`proxyDeploymentType`**: the definition says a proxy revision is `EXTENSIBLE` when it uses extensible policies or
   its environment has a flow hook configured; every fixture environment has one attached, so every proxy deployment is
   `EXTENSIBLE`. The values seen live are not recorded.
5. **Analytics buckets**: a zero bucket (`"value": "0.0"`) is documented by the `Metric` example, and the fixtures use
   it for some silent days. Not documented: whether every day without traffic is returned or only some, whether a proxy
   without any traffic appears at all (the fixtures omit it, as for `legacy-orders-api`), and the alignment of the
   `timestamp` of a day bucket (UTC midnight here; the `tzo` parameter is not sent). The response `metaData` is omitted.
6. **Error bodies**: the HTTP 400 for a range over 92 days (ADR 0003) and the failure of Analytics on a Pay-as-you-go
   organisation without the add-on have no recorded body; the pages read give none. The "Analytics unavailable" case
   is a run status in `expected/usage-series.json`, with no raw file.
7. **Presence of optional target server fields** (`isEnabled`, `protocol`, `sSLInfo`) in a real `targetservers.get`
   response: only `legacy-backend` omits them, to exercise the optional path.
8. **Proxy-scope KVMs in drift**: ADR 0004 section 5 names three KVM scopes and ADR 0002 section 8 places the proxy
   scope under each environment's `proxies[]`; the fixtures compare a proxy's KVM names once per environment where the
   proxy is declared and deployed. Whether that is the intended identity is for LOT-004 and LOT-018 to confirm.
9. **Not covered, outside ADR 0004**: native Apigee Spaces (`ApiProxy.space`, `organizations.spaces.list`, ADR 0005,
   LOT-040), a chunked backfill over more than 92 days (a single request per environment is recorded), pagination of
   `stats` (`limit` and `offset`: one page), and Apigee hybrid.

### Status after LOT-007 (issue #77, 2026-11-30)

The client of LOT-007 was written and tested offline: on these fixtures through an injected transport, with no live
Apigee organisation and no recorded real response available. So **no item above is closed by a recorded or live
response**; what the client work could check was checked against the method pages and the REST definition (revision
20261112, read 2026-11-30), and is recorded here and in the amendment of ADR 0003.

| Item | Status | What was checked, and what the client does meanwhile |
|---|---|---|
| 1. `ListValue` elements | open | The definition has **no list method** for environments, target servers, flow hooks or key value maps (only `get`), so it cannot type their elements; the pages say `ListValue` and, for target servers, "as a JSON array". The client validates the elements as strings: if a real answer holds objects, the first run fails with an `ApigeeResponseError` naming `$[0]`, never a silent misread. |
| 2. `apis.revisions.get` | open | The definition types the response `GoogleApiHttpBody` (confirmed); which fields are filled is not documented. The client reads `basepaths`, `sharedFlows`, `targetServers` only if present, and takes the name and the number from the request when the answer omits them. |
| 3. Shared-flow deployment items | narrowed | **Confirmed:** `sharedFlows` selects "shared flow" or "API proxy" deployments (default `false`), on both `deployments.list` methods, so the two calls and "told apart by which call returned the item" are documented. **Open:** which field of a shared-flow item names the shared flow (the definition has only `apiProxy`, "API proxy"). |
| 4. `proxyDeploymentType` values | open, not relied on | The enum and its meaning are in the definition (`STANDARD`, `EXTENSIBLE`, `PROXY_DEPLOYMENT_TYPE_UNSPECIFIED`); which values come back is unrecorded. The client does not read the field, and tolerates any value of it. |
| 5. Analytics buckets | open, out of scope | Analytics is LOT-021. |
| 6. Error bodies | open | The client keeps only `error.status` of a Google error body (a short upper-case code) and the HTTP status; it never keeps the message or the body, so a different body shape cannot break it. The 400 for a range over 92 days and the Analytics-unavailable body belong to LOT-021. |
| 7. Optional target server fields | open | The definition says `isEnabled` "Defaults to true", `sSLInfo` is "Optional", `protocol` is "Immutable"; none says whether a response omits them. The client treats all three as optional and passes them through unchanged (no default is applied, ADR 0004 section 5). |
| 8. Proxy-scope KVMs in drift | open | For LOT-004 and LOT-018; the client reads the names per proxy and does not decide the identity. |

What would close items 1, 2, 3, 4 and 7: one anonymised recorded response per kind from a real organisation
(ADR 0007: names replaced, nothing else changed), captured before the client validates or normalises it (the
`ApigeeTransport` handed to `createApigeeInventoryClient` sees the raw body of every answer; `collectInventory` and
the read methods return normalised or validated data, not the unchanged response), and compared with `rawSchemas.ts`. The client tolerates unknown fields and unknown enum values, so such a comparison needs
no code change unless a field is missing or typed differently, in which case the fixtures, `rawSchemas.ts` and this
file are corrected in the same pull request.

## Cases of ADR 0004 not covered

- **A deployment without `deployStartTime`** (optional in the definition): the normaliser keeps it absent and rejects an
  item without `apiProxy`, `revision` or `environment` (unit tests of `normalize.ts`), but ADR 0004 does not say what
  the verdict is when the age of a deployment is unknown. The self-test treats the grace period as undecidable, so the
  rule is undecided and the verdict `unknown`; that is a reading of the test, not a fixture case, until the ADR says
  it.
- **An override window the data does not cover** (`windowDaysOverride` larger than the data coverage): specified by
  ADR 0004 (the rule does not match, never `unknown`), but it needs an environment with an exception class and a rule
  that would match, in a covered window shorter than the override; the three environments already carry the other
  cases, and no environment is added to keep the dataset at the size the issue asks for.
- **`desired-state-absent` and `desired-state-invalid`** exist as variants with no raw file or a minimal
  `expected/declared.invalid.json`, rejected by the contract for its three missing identity fields (`organization`,
  `generatedAt`, a proxy `name`; asserted by `fixtures.test.ts`).

No fixture contains a field outside the reference or the definition, and none was added without a source; the schemas
reject one.
