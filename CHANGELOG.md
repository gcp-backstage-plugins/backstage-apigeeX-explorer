# Changelog

For adopters. There is no release yet: you install a commit of `master` (README › Install), so changes are listed by
the date they reached `master` (UTC). The plugin has not been tried against a real Apigee organization.

Database migrations are additive and run when the backend starts. An older version does start on a newer database,
and `/api/apigee-explorer/v1/health` still answers `ok`, but the plugin cannot use it: `/v1/status` says `unavailable`
(`storage.reason: "setup-failed"`), the log says `The database is not usable`, and nothing is collected. Before you
return to an older commit, read [To go back](HOW_TO_INTEGRATE.md#to-go-back).

## Next

### Added

- Templates for GitLab CI that export, check and publish `spaces.json` and `desired-state.json`, to a bucket or by a
  commit, without a key ([templates/gitlab-ci](templates/gitlab-ci/README.md), #68). Not run on a real runner.
- The same for GitHub Actions ([templates/github-actions](templates/github-actions/README.md), #37).
- "Refresh now", **off by default** (`apigeeExplorer.refresh.enabled`): a CI job with its own ID token (GitLab,
  GitHub), or a user with the new permission `apigee-explorer.refresh`, asks the backend to read the inventory,
  `spaces.json` or the desired state again ([how](HOW_TO_INTEGRATE.md#refresh-now-optional), #30). Two tables are
  added. If your permission policy allows everything, every signed-in user may ask once you switch it on.
- A **Refresh now** action in the Space tab for users who may ask: it follows the run to its end and reads the page
  again in place ([who may](plugins/apigee-explorer/README.md#refresh-now), #31). When the data of the Space changes,
  the traffic and the list of candidates are read again, the former list kept and said to be so meanwhile (#202).
  `GET /v1/status` says what the caller may ask for, and a waiting run says what it waits for.
- The traffic of the proxies, **off by default** (`apigeeExplorer.usage.enabled`): read from Apigee Analytics, kept
  per day, judged by your dormancy rules, served by two read routes. Its permission, `apigee.environments.getStats`,
  joins the Terraform example only with `collect_usage` ([analytics](docs/analytics.md), #32, #33, #34). Not tried on a
  real organization.
- The page shows it: a line in each cell of a Space matrix, the proxies a rule names with their figures, what they
  stand on and why some cannot be told, a CSV, and the card of an entity (#35). Nothing changes while usage is off.
- A demo, from a clone of the repository: `yarn install && yarn dev`, on a PostgreSQL you already have, invented data,
  no Google account (#21).
- The catalog module, **off by default** (`apigeeExplorer.catalogProvider.enabled`), now emits a `System` per Space of
  `spaces.json` and a `Resource` per proxy of it ([what it emits](plugins/catalog-backend-module-apigee-explorer/README.md),
  #25). Only a complete, recent reading removes an entity, never most of them at once, and a mistake in its settings
  removes none.

### To do when you upgrade

- If you set `apigeeExplorer.demo: true` to pause collection, remove `organizations` instead (there is no other key
  for that): `demo: true` now serves invented data from a clone, and nothing at all from an installed package (#21).
- A migration (`20261228000000_usage.js`) adds three tables when the backend starts.

- The card of a proxy says what runs in each environment and who owns its Space; the card and the matrix show the
  links of your `apigeeExplorer.links` templates ([how](HOW_TO_INTEGRATE.md#action-links), #24). The templates are now
  sent to the browser, where whoever loads the application can read them, `apigee-explorer.read` or not. A template is
  checked more strictly (no `user@`, space, backslash or dot segment; no placeholder after `#` or as a parameter name):
  one that no longer passes is not shown, the others are, and the backend says why at start.

### Changed

- The examples of [the CI identity](docs/iam-permissions.md#the-ci-identity) are tighter: the identity that publishes is
  bound to the templates' workflows or jobs (on GitHub the two workflow files) at the branch that publishes, and to the
  environment `apigee-explorer-publish`. For an existing setup, in this order: protect that branch; copy the new
  templates, which declare the environment; create a new workload identity pool and provider with the new mappings and
  conditions; grant the bucket role to the new principals; point the variable `INVENTORY_WIF_PROVIDER` to the new
  provider; run each publication once; then remove the previous grant. To go back before that removal, restore the
  variable. Leave the previous provider as it is for whatever else uses it.

### Fixed

- Usage: an exception written on an entity that names more than 100 proxies, or names that cannot be read, now
  protects the proxies it could concern, and the answer names the entity (#201).
- Demo mode no longer reads the catalog: the entities of your own could appear among the invented data.
- Catalog module: only `catalogProvider.enabled: false` unregisters the providers; a section without `enabled` or
  misspelt leaves them idle, with an error, and the catalog keeps the entities (#196).
- The collector no longer slows down on a very long queue of calls (#193).

## 2026-12-26

### Added

- The permissions, written down: [`docs/iam-permissions.md`](docs/iam-permissions.md), a custom role
  (`templates/iam/`) and a Terraform example ([`templates/terraform`](templates/terraform/)): read only, no key,
  `apigee.apiproducts.list` behind a variable that is off by default. Not tried on a real organization (#163).

### Changed

- The order of a target server's `tls.protocols` is no longer a difference; the order of `tls.ciphers` still is. A
  `changed` finding that came from the order of the protocols alone goes away (#127).
- The link to the differences of no Space goes where the page is mounted (its route reference), not to a fixed path,
  and paging those differences keeps the keyboard focus (#165).

## 2026-12-25

### Added

- The screens: the page `/apigee-explorer` with its navigation entry, the Space tab on a `System` and a card on the
  entities that name a proxy ([playbook](HOW_TO_INTEGRATE.md#the-screens)) (#152).
- With a desired state configured, the Space page and tab open on the differences (deviations first), the matrix marks
  each cell and row, the card says where a proxy differs or that it cannot tell, and `/apigee-explorer` lists the
  differences that belong to no Space (#160).
- A read API under `/api/apigee-explorer/v1` ([playbook](HOW_TO_INTEGRATE.md#the-read-api)): status, Spaces, the
  matrix of a Space, a proxy, the inventory (#150); `GET /v1/spaces/{id}/drift`, `/v1/drift/summary`,
  `/v1/drift/unplaced`, a `drift` field on the matrix and on a proxy (#157, #160). Read `allClear`, never an empty
  list; `reasons` says why it is `false`.
- The desired state is read from `apigeeExplorer.sources.desiredState`, or `organizations[].desiredState` with several
  organisations (#155), and compared with the inventory by a task `drift` every minute (#157).
- The inventory is collected on a schedule and stored (#145); Spaces come from `spaces.json` (#144) and from the
  annotations of the software catalog (#147).
- Three optional additions of the schemas, **version 1.1** (see the note below):
  - `allowedEnvironments` of a Space in `spaces.json`, for example `"allowedEnvironments": ["env-dev", "env-test"]`
    (#140). Shown on the Space: an "Allowed environments" notice and a mark on the cells outside them.
  - `serviceAccount` of a proxy or shared flow deployment in `desired-state.json`, for example
    `{ "name": "orders-api", "revision": "3", "serviceAccount": "<service-account-email>" }` (#141). Shown among the
    differences of the Space as `Changed`, or `Not checked` when Apigee does not report it.
  - `apiProducts` in `desired-state.json`, for example `"apiProducts": [{ "name": "partners", "environments":
    ["env-prod"] }]`, compared only with `apigeeExplorer.drift.compareApiProducts: true`, off by default (#142, #156).
    Shown among the differences: on a Space under "Shared with other Spaces".

  Fields: [`schemas/README.md`](schemas/README.md).
- With `apigeeExplorer.annotations.lifecycleExceptions: true` (off by default), a dormancy exception class can be set
  by catalog annotation (#147); the dormancy engine that would use it is not built.

### Changed

- `GET /v1/health` is public (suite contract). `GET /health` stays, behind the default policy (#150).
- No answer is `ok` while a Spaces source was not read
  ([table](HOW_TO_INTEGRATE.md#sources-and-answers)) (#150).
- With one organisation configured, a proxy name of `spaces.json` that Apigee does not list makes the inventory
  `partial`, and the empty cells `unknown` (#150).
- A desired state dated ahead, or one with no environment after one that had some, does not replace the good one
  (#155). A declared API product reported `missing` carries a hint: it may only be invisible to the identity (#157).
- `GET /v1/proxies/{name}` answers without `proxy` for a declared proxy that Apigee does not hold, instead of `404`.
  `ApigeeExplorerApi` of the frontend package has `getSpaceDrift`, `getUnplacedDrift` and `getProxy` (#160).

### To do when you upgrade

- **A CI that validates your files with its own copy of the 1.0 schemas rejects the three properties of 1.1:** update
  the copy of `spaces.schema.json` and `desired-state.schema.json` first, then write `"schemaVersion": "1.1"` in a
  document that uses one. A `"1.0"` document is read as before.
- **With `apigeeExplorer.organizations` set, the backend now calls Apigee and uses its database** (#145), with no
  other switch ([playbook](HOW_TO_INTEGRATE.md#upgrading-to-the-inventory-collector)): grant the backend's identity
  the read permissions of [phase 4](HOW_TO_INTEGRATE.md#phase-4-iam) on each organisation and give it Application
  Default Credentials. To upgrade without collecting, remove `organizations`, or set `apigeeExplorer.demo: true`.
- **Database:** `backend.database` must be PostgreSQL. The plugin creates its tables at start (the last one,
  `apigee_drift_reports`, with the drift, #157), so its database user needs what Backstage needs for any plugin
  database. With another client the backend starts, the plugin says why, and nothing is collected. A database that
  cannot be reached or migrated does not stop Backstage.
- With `organizations` set, the backend also queries the software catalog with its own service credentials, on
  `schedules.spaces` (#147).
- **With Backstage permissions enabled, allow `apigee-explorer.read`** to whoever may see the proxy inventory of the
  organisation. It also shows the declared and observed values of the items that differ (#157). The navigation entry
  and the tab are visible to everybody; without the permission they say "no access".
- The frontend package has a peer dependency, `@backstage/ui`: the application imports its style sheet (#152).
- With `compareApiProducts` on, grant `apigee.apiproducts.list` as well (#156).

## 2026-12-24

### Added

- Installation from GitHub, before npm (#136).
