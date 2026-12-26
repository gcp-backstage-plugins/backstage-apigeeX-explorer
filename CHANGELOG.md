# Changelog

For adopters. There is no release yet: you install a commit of `master` (README › Install), so changes are listed by
the date they reached `master` (UTC). The plugin has not been tried against a real Apigee organization.

Database migrations are additive and run when the backend starts. A version older than the database does not start:
read [To go back](HOW_TO_INTEGRATE.md#to-go-back) before you return to an older commit.

## 2026-12-25

### Added

- The permissions, written down: [`docs/iam-permissions.md`](docs/iam-permissions.md), a custom role
  (`templates/iam/`) and a Terraform example ([`templates/terraform`](templates/terraform/)): read only, no key,
  `apigee.apiproducts.list` behind a variable that is off by default. Not tried on a real organization (#163).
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
- Allowed environments of a Space (#140), the service account of deployments (#141), and API products behind
  `drift.compareApiProducts`, off by default (#142, #156).
- Installation from GitHub, before npm (#136).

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
