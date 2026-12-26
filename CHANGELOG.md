# Changelog

Changes an adopter has to know about. Nothing is released yet: entries are by pull request.

## Unreleased

### Drift screens: follow-ups (#161)

- The link to the differences of no Space goes where the page is mounted (its route reference), not to a fixed path.
- Paging those differences keeps the keyboard focus.

### The permissions, written down (#39, #162)

- `docs/iam-permissions.md`, a custom role (`templates/iam/`) and a Terraform example (`templates/terraform/`):
  read only, no key, `apigee.apiproducts.list` behind a variable that is off by default. Not tried on a real
  organization.

### The screens show the drift (#29)

- With a desired state configured, the Space page and tab open on the differences (deviations first), the matrix marks
  each cell and row, and the card of a proxy says where it differs, with the link to the IaC source. Without one, one
  line says how to set it up.
- `/apigee-explorer` lists the differences that belong to no Space. The card says when it cannot tell that a proxy
  matches, a declared proxy that Apigee does not hold included (`GET /v1/proxies/{name}` then answers without `proxy`).
- `reasons` gets `collector-off`; `inventory-not-current` is now only for an old or failed inventory. A matrix cell
  that is `unknown` carries its `reason`.
- `GET /v1/proxies/{name}` gets a `drift` field. `ApigeeExplorerApi` of the frontend package has three new methods,
  `getSpaceDrift`, `getUnplacedDrift` and `getProxy`.

### Drift in the read API (#28)

- New routes `GET /v1/spaces/{id}/drift`, `GET /v1/drift/summary` and `GET /v1/drift/unplaced`; the matrix gets a `drift` field and each
  organisation of `/v1/status` a `desiredState`. Read `allClear`, never an empty list ([playbook](HOW_TO_INTEGRATE.md#the-read-api)).
- A new table, `apigee_drift_reports` (additive migration), and a task `drift` every minute. It keeps how many
  environments the last good desired state listed, so that an empty export is still refused after a restart. To go
  back to an earlier release, see the playbook ("To go back").
- `allClear` is `false` with any source not read again, and `reasons` says why.
- A declared API product reported `missing` carries a hint: it may only be invisible to the identity.
- **`apigee-explorer.read` now also shows the declared and observed values of the items that differ.**

### The API products are read when their comparison is on (#154)

- With `apigeeExplorer.drift.compareApiProducts: true` the inventory collector also reads the API products: grant
  `apigee.apiproducts.list` on the organisation. A refused or unreadable listing is said and does not fail the inventory. Nothing shows
  the comparison yet.

### The backend reads the desired state (#26)

- With `apigeeExplorer.sources.desiredState` (or `organizations[].desiredState`, a new key, needed with several
  organisations) set, the backend reads the document on `schedules.desiredState` and logs when it is stale, invalid or
  unreadable. Nothing shows drift yet.
- An export dated ahead, or one with no environment after one that had some, does not replace the good one.

### The first screens (#22, #23)

- The frontend plugin adds the page `/apigee-explorer` with a navigation entry, a tab on the `System` of a Space and a
  card (names only) on entities that name a proxy ([playbook](HOW_TO_INTEGRATE.md#the-screens)).
- The entry and the tab are visible to everybody; without `apigee-explorer.read` they say "no access".
- New peer dependency of the frontend package: `@backstage/ui`; the application imports its style sheet.

### The backend serves a read API (#20)

- New routes under `/api/apigee-explorer/v1` ([playbook](HOW_TO_INTEGRATE.md#the-read-api)). **With Backstage
  permissions enabled, allow `apigee-explorer.read`** to whoever may see the organisation's proxy inventory.
- `GET /v1/health` is public (suite contract). `GET /health` stays, behind the default policy.
- The database is now used whenever `organizations` is set, also in demo mode or with an invalid `apigee` section, so
  that what is stored can be served.
- With one organisation configured, a proxy name of `spaces.json` that Apigee does not list now makes the inventory
  `partial`, and the empty cells `unknown`.
- No answer is `ok` while a Spaces source was not read
  ([table](HOW_TO_INTEGRATE.md#sources-and-answers)).

### Read this before upgrading: the backend now calls Apigee and uses its database (#145)

Until now the backend plugin only checked its configuration. **With `apigeeExplorer.organizations` set, the upgrade
makes it read those Apigee organisations on a schedule and store the result**, with no other switch. Before you
upgrade ([playbook](HOW_TO_INTEGRATE.md#upgrading-to-the-inventory-collector)):

- **Grant** the backend's identity the read permissions of
  [phase 4](HOW_TO_INTEGRATE.md#phase-4-iam) on each organisation, and give it Application Default Credentials.
- **Database:** `backend.database` must be PostgreSQL. The plugin creates three tables at start, so its database user
  needs what Backstage needs for any plugin database. With SQLite (or another client) the backend starts, the plugin
  logs why, and nothing is collected.
- **To upgrade without collecting:** remove `apigeeExplorer.organizations`, or set `apigeeExplorer.demo: true`.
- A database that cannot be reached or migrated does not stop Backstage: the plugin logs it and collects nothing until
  the next restart.

### The backend reads the software catalog (#19)

With `apigeeExplorer.organizations` set, the upgrade makes it query,
with its own service credentials and on `schedules.spaces`, the entities that carry an `apigee.googleapis.com/`
annotation ([playbook](HOW_TO_INTEGRATE.md#spaces-from-catalog-annotations)). Read only; nothing to grant in Google
Cloud. Lifecycle exceptions set by annotation are ignored unless `apigeeExplorer.annotations.lifecycleExceptions` is
`true`.
