# How to integrate backstage-apigeeX-explorer into your Backstage

> **Status: skeleton, pre-alpha.** The structure and the checks below are stable; the exact file names, commands and
> configuration keys that depend on code not written yet are marked `🚧 Planned`. Nothing in this playbook may be
> filled in from memory: each lot ([docs/LOTS.md](docs/LOTS.md)) adds its part and cites its sources.

This is a playbook for a **human platform engineer** and for a **coding agent** working on their behalf, in the
repository of the company that owns the Backstage instance and the Apigee X organization. Follow the phases in order.
Each step has the same shape: **Inputs**, **Do** (commands or checks), **Outputs**, **Stop and ask the operator if**.

Rules for the agent, all phases:
- You are in the **adopter's** repository, not in this one. Write only files the step names, on a branch, in a draft PR.
- Never write a credential (key, token, service-account JSON) in a file, a PR, a comment or a log. Use workload
  identity federation or the company's secret store; ask the operator which.
- Never guess a project id, an organization name, an environment name or a service account: read it from the
  infrastructure, or ask.
- Read-only toward Apigee: nothing in this playbook creates, deploys or deletes an Apigee resource.
- Keep a short log of what you found and decided; phase 7 reports from it.

## Overview

| Phase | Goal | Main output |
|---|---|---|
| 0 | Prerequisites are met | A go / no-go from the operator |
| 1 | Inspect the target infrastructure | A written inventory (no files in the repo yet) |
| 2 | Produce `spaces.json` | `spaces.json`, valid against `schemas/spaces.schema.json` |
| 3 | Generate the CI jobs from the templates | Two workflows in the adopter's CI |
| 4 | Grant the IAM permissions | Least-privilege roles, documented |
| 5 | Install and configure the Backstage packages | Frontend and backend wired, `app-config` filled |
| 6 | Verify | A checklist, all green or explained |
| 7 | Report upstream | An issue here, if anything general came up |

## Phase 0. Prerequisites

**Inputs**: the operator's answers.

**Do**: confirm with the operator, in writing:
1. The company runs a Backstage instance you may change, and you know where its repository is.
2. The Apigee X organization(s) to cover, and that read access for a service account is acceptable to its owners.
3. Who approves IAM changes, and who owns the CI platform.
4. Whether a pilot (one organization, one non-production environment) comes first.

**Outputs**: a go / no-go, the list of organizations in scope.

**Stop and ask the operator if**: any answer is missing, or the Apigee organization is under a regulation (change
control, data residency) that you have not been told how to follow.

## Phase 1. Inspect the target infrastructure

Read only. Produce an inventory with a source for each fact (file path, command and its output, or "told by the
operator"). Anything you cannot establish is listed as **unknown** and asked about; it is never filled in.

### 1.1 Apigee organization and environments

**Inputs**: GCP project id(s) of the Apigee X organization(s).

**Do**: list organizations, environments and environment groups with the Apigee API or `gcloud`, following the
official reference ([Apigee API](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest)). Record the
organization name, the environment names and their purpose (dev, test, prod), the regions.

**Outputs**: table of organization, environment, environment group.

**Stop and ask the operator if**: you cannot list them with the access you have (do not widen your own access), or an
environment's purpose is not obvious from its name.

### 1.2 Infrastructure-as-code tool and state location

**Inputs**: the company's infrastructure repositories.

**Do**: find how Apigee resources (proxies, shared flows, products, deployments) are declared: Terraform, apigeecli,
Maven or another plugin, or by hand. Note the tool, its version, the repository, the directory, and where the state or
the source of truth lives (remote backend, bucket, plain files).

**Outputs**: tool, repository, state location, and whether the desired state can be exported as the shape of
`schemas/desired-state.schema.json`.

**Stop and ask the operator if**: there are several tools or several sources of truth, a part of the platform is
managed by hand, or reading the state needs a credential you do not have.

A setup that mixes tools (for example Terraform for the control plane and declarative manifests or a CLI for the
proxies) is common. Declare in `desired-state.json` only what your IaC can back: an attribute you leave out is "not
managed": it is not compared and is not a deviation, whereas a guessed value would show up as false drift. A whole
kind can be left out (for example flow hooks, if they are not codified): none of its items' attributes are compared.
But an item that exists in Apigee and is absent from the document is still reported as `unmanaged`, a deviation,
unless you exclude it explicitly in the plugin configuration (`apigeeExplorer.drift.exclusions[]`, with a reason).

If your IaC sets the service account a proxy or a shared flow is deployed with, declare it as `serviceAccount`
(schema 1.1), as the bare e-mail your IaC holds or as `projects/-/serviceAccounts/<service-account-email>`: both are
the same account. A resource name with a project id in place of the `-` is reported as a difference. Where you deploy without one, leave the property out. The drift answers and the screens show it
([Drift answers](#drift-answers)).

API products can be compared too. It is off by default: set `apigeeExplorer.drift.compareApiProducts: true` and
declare them in `apiProducts` (schema 1.1) only if your IaC manages them, because every observed product you do not
declare is then `unmanaged`. `environments` and `proxies` are compared as sets (their order means nothing), and operation groups are not compared: the finding of a product that has one says so.
With the switch on, the inventory collector reads the products
([organizations.apiproducts.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts/list),
`expand=true`, 1,000 a page, at most 21 calls; a page that is not full is confirmed by one more). The listing may take
a quarter of the time limit of a run. A refused, failed or late read, an answer or a product that cannot be read, a
listing past the bound, or products that push the snapshot over 32 MB (then none is stored) make the products
`partial` and the run log says why; the rest of the inventory is stored. Only the fields that are compared are
checked. A product of a Space that the
identity cannot list is not returned: grant the role at organisation level. The drift answers and the screens show the result.

**Where the plugin reads it.** `apigeeExplorer.sources.desiredState` (`url` or `path`, the rules of
[`spaces.json`](#where-spacesjson-is-read-from)); with several organisations,
`apigeeExplorer.organizations[].desiredState`, one document each. It is read every
`schedules.desiredState.frequencyMinutes`. A document of another organisation is refused, naming both. A document
older than `drift.maxDesiredAgeHours` (default 48) is stale. Drift is not concluded from it.

A failed or refused read keeps the last good document, and so does an export that cannot be used: one dated more than
five minutes ahead, or one that lists no environment while the document in use lists some. The backend log says which,
without the URL; with nothing kept, the desired state is invalid. A first document that lists no environment is
accepted with a warning: every deployment will count as `unmanaged`. The documents are served from memory, so there
is none after a restart until the next good read; the database keeps how many environments the last good export
listed, so that an empty one read after a restart is still refused. Each organisation is read with its own time limit,
`schedules.desiredState.timeoutMinutes`.

The contract is [`schemas/desired-state.schema.json`](schemas/desired-state.schema.json), explained field by field,
with the Apigee API field each attribute is compared with, in [`schemas/README.md`](schemas/README.md). Only the
identity fields are required (the header, the organization, the environment names, the `name` of each resource, the
`point` of a flow hook). The root `environments` array is required and may be empty; the resource arrays inside an
environment are optional.

> 🚧 Planned, see [docs/LOTS.md](docs/LOTS.md): the exporter per IaC tool and the pattern to assemble one document from
> several tools (issue #69).

### 1.3 Existing Backstage version and backend system

**Inputs**: the Backstage repository.

**Do**: read `backstage.json` and the `@backstage/*` versions in `package.json`; find whether the backend uses the New
Backend System (`createBackend()` and `backend.add(...)` in `packages/backend/src/index.ts`) or the legacy one;
record the package manager and Node version.

**Outputs**: Backstage version, backend system (new or legacy), package manager, Node version.

**Stop and ask the operator if**: the backend is the legacy system, or the Backstage version is older than the minimum
this plugin supports. The plugin targets the New Backend System only.

> 🚧 Planned, see [docs/LOTS.md](docs/LOTS.md): the minimum supported Backstage version and the support policy.

### 1.4 Catalog conventions

**Inputs**: the catalog (`catalog-info.yaml` files, locations, annotations, ownership model).

**Do**: find how teams, systems and APIs are modelled and named, and who owns what, so that Spaces (phase 2) can map
to existing groups or systems.

Also record how the proxies already appear in the catalog: the entity kind (`API`, `Component`, `Resource`), the
namespace, the owner, and the **annotation key** that carries the proxy name, if any. If an entity per proxy already
exists, do not enable the optional catalog module: the card attaches to those entities, and the annotation key it
reads is a setting (default `apigee.googleapis.com/proxy-name`). Without one,
[the module](plugins/catalog-backend-module-apigee-explorer/README.md) can create the `System` and `Resource` entities
from `spaces.json`; it is optional and off by default.

**Outputs**: the naming and ownership conventions to reuse in `spaces.json`, and the annotation key in use.

Native Apigee Spaces, if the organization uses them, are an access boundary and not the plugin's grouping: group
the proxies in `spaces.json` as usual (reading native Spaces is an optional source planned for later, issue #71).

**Stop and ask the operator if**: ownership is unclear for a large part of the proxies.

### 1.5 CI platform

**Inputs**: the company's CI.

**Do**: identify the platform that will run the two jobs of phase 3 (the templates target GitLab CI and GitHub Actions), where
secrets live, and whether workload identity federation to Google Cloud is available.

**Outputs**: CI platform, runner policy, authentication method to Google Cloud.

**Stop and ask the operator if**: the platform is neither GitLab CI nor GitHub Actions (do not improvise an
adaptation: report it in phase 7), or only long-lived keys are allowed.

## Phase 2. Produce `spaces.json`

**Inputs**: the phase 1 inventory; `schemas/spaces.schema.json` (explained in [`schemas/README.md`](schemas/README.md)).

**Do**: group the proxies into Spaces the way the teams think, following the schema, starting from
[`schemas/examples/valid/spaces.minimal.json`](schemas/examples/valid/spaces.minimal.json) (a fuller one:
[`spaces.full.json`](schemas/examples/valid/spaces.full.json)). Each Space has an `id`, a `title` and an `owner` (a
catalog entity reference, `group:default/<team>`); `proxies[]` and `proxyPatterns[]` say what it contains. A pattern
is matched against the whole proxy name, case-sensitive, and `*` is its only wildcard (`team-a-*`, `*-batch`); the
schema refuses `?`, brackets, braces, `**`, a bare `*`, spaces, non-ASCII characters and the other special
characters (`schemas/README.md` lists them), so your JSON Schema validator catches them. An explicit name beats a pattern. Write
`"schemaVersion": "1.1"`. If the platform team restricts where a Space deploys, list the environment names in its
`allowedEnvironments` (leave it out for no restriction; never an empty list). The deployments outside the list will be
reported by the [API](#the-read-api) and shown by the [screens](#the-screens) on the matrix of the Space. The plugin reads the configured environments only: the others that a deployment
names are reported as "not checked", never as compliant, so configure every environment you want checked (or
`environments: all`). Validate the file before committing it, with any JSON Schema validator that supports draft
2020-12, against the schema file. Some rules cannot be expressed in JSON Schema and are checked by the plugin's reader
when it reads the file: Space ids are unique (compared case-insensitively, `Orders` and `orders` collide); in
`desired-state.json`, an environment is listed once, and within one environment each proxy, shared flow, target server
and flow hook point, and each key value map of a list, is listed once. A proxy named in two Spaces is not an error of
the file (the plugin reports a
conflict); decide with the operator which Space it belongs to.

**Outputs**: `spaces.json` at the location the configuration of phase 5 will point to.

**Stop and ask the operator if**: the grouping is a judgement call (which team owns a shared proxy, how to name a
space): propose, do not decide.

> 🚧 Planned, see [docs/LOTS.md](docs/LOTS.md): the validation command (LOT-025), which also checks the unique-id
> rule, so that your CI gets the plugin's own verdict.

## Phase 3. Generate the CI jobs from the templates

**Inputs**: the CI platform (1.5); [`templates/gitlab-ci/`](templates/gitlab-ci/README.md) or
[`templates/github-actions/`](templates/github-actions/README.md), and `templates/ci/`.

**Do**: follow the README of your platform's templates: copy them with `schemas/`, fill in only the two adapter scripts
and the tools they need, choose the bucket or the commit publication. Keep images pinned by digest and actions by commit
SHA, and authentication through workload identity federation.

**Outputs**: a draft merge request or pull request with the files; no key, no secret.

**Protect the publishing branch** and **check that it is protected** before the first run: what it holds decides what is
published. On GitHub the workflows fail on a branch without protection rules; on GitLab a guard job does. The identity
that reads your state and the one that publishes are two ([`docs/iam-permissions.md`](docs/iam-permissions.md)).
Publish to the bucket; on GitLab, publish by commit only from a project made for these files, since "Allow Git push
requests to the repository" applies to the whole project.

**Stop and ask the operator if**: a job needs a permission or a secret you were not told about, an image digest or an
action's commit cannot be verified, or the publishing branch cannot be protected.

The templates have not run on a real runner: say so to the operator, and try them on a test bucket first.

## Phase 4. IAM

**Inputs**: the service account or federated identity the backend and the CI will use.

**Do**: read [`docs/iam-permissions.md`](docs/iam-permissions.md) and prepare the least-privilege grants it lists,
from [`templates/terraform`](templates/terraform) or
[`templates/iam/apigee-explorer-role.yaml`](templates/iam/apigee-explorer-role.yaml). Prepare them as a change request
(IaC PR or a ticket); do not apply IAM changes yourself.

**Outputs**: the proposed grants, per identity, with the reason for each.

**Stop and ask the operator if**: always, before anything is granted: IAM is a consequential action.

Two rules of that page, repeated here because they are the ones most often missed:

- Grant the plugin's role at **organization or project level, never on individual Apigee Spaces**: a list made
  without a Space filter returns the resources that sit in no Space and those in the Spaces the identity can access,
  so a per-Space grant gives partial coverage
  ([manage Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/manage-space-resources)).
  Coverage is also `partial` when a proxy or a shared flow deployment listing comes back with a page token (a truncated
  list, organization or environment level), which the client does not follow.
- Use a **custom role** limited to the read permissions the plugin calls. **Never `roles/apigee.readOnlyAdmin`**: it
  covers them but also reads the values of key value maps (`apigee.keyvaluemapentries.get` and `.list`, listed under
  that role in the
  [predefined roles reference](https://docs.cloud.google.com/iam/docs/roles-permissions/apigee)).

Only if `apigeeExplorer.drift.compareApiProducts` is on, add `apigee.apiproducts.list`
([organizations.apiproducts.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts/list))
to that role.

Only if `apigeeExplorer.usage.enabled` is on, add `apigee.environments.getStats` (with Terraform, `collect_usage`).

A custom role with exactly these permissions has **not been tried on a real Apigee organization**.

## Phase 5. Install and configure the Backstage packages

**Inputs**: Backstage repository (1.3); `templates/app-config.example.yaml`.

**Do**: install the packages [from GitHub](#install-from-github) (the backend plugin and the frontend plugin;
`-common` comes as their dependency; the catalog module is optional, ADR 0001), then fill the configuration from
the example. Keep the `@backstage/*` versions aligned with `backstage-cli versions:bump`
([keeping Backstage updated](https://backstage.io/docs/getting-started/keeping-backstage-updated)).

**Outputs**: a PR in the Backstage repository that builds.

**Stop and ask the operator if**: a configuration value is a secret (it goes to the secret store, never into
`app-config.yaml`), or the install changes a shared package the plugin should not touch.

**Configuration**: the plugin has one configuration root, `apigeeExplorer`, fully commented in
`templates/app-config.example.yaml` (keys declared in `plugins/apigee-explorer-backend/config.d.ts`). Values you own
(organisations, environments, sources, allowed fetch hosts, link templates, rules, exclusions, allowed subjects) have no
default and use placeholders there; replace each with the value of this platform and never guess one. Technical tunables
show their neutral default. Lists (`organizations`, `environments`, `rules`, `exclusions`, `allowedFetchHosts`,
`allowedScopes`, `allowedSubjects`, `windows`) must be defined in a single config file, because Backstage replaces a list
as a whole when files are merged. Never write an environment variable (`${VAR}`) as one item of a list: Backstage drops
an unset one without a trace. `environments: all` is an explicit opt-in to every environment. There is no credential key: the backend uses its runtime identity. A wrong or missing
key is logged at backend start-up by its exact name and the plugin still starts; the reader marks the affected section invalid so the features that depend on it are not started.

#### Where `spaces.json` is read from

`apigeeExplorer.sources.spaces` takes exactly one of:

- `url`: an `https` URL with no user or password in it, whose host (with its port, if not 443) is listed in
  `apigeeExplorer.allowedFetchHosts`. It is read by Backstage's
  [URL reader service](https://backstage.io/docs/backend-system/core-services/url-reader), so it must also be readable by
  it: a host of an entry of [`integrations`](https://backstage.io/docs/integrations/) (the backend's credential for that
  integration is sent), or a host of
  [`backend.reading.allow`](https://backstage.io/docs/backend-system/core-services/url-reader) (no credential). Anything
  else is refused before any request.
  **Redirects are the URL reader's**: the plugin cannot turn them off. The reader of a plain web server follows them
  only to hosts of `backend.reading.allow`; the reader of an integration uses its own HTTP client. So list in
  `backend.reading.allow` only hosts you trust to redirect each other.
- `path`: a file inside `sources.baseDir` (default: the working directory of the backend), symbolic links resolved. A
  relative path starts from that directory.

The source is read at start-up and every `schedules.spaces.frequencyMinutes`, by each backend instance. A document over
10 MB or that the contract refuses never replaces the last valid one; the log says why (`stale`, `invalid-update`,
`too-large`, `refused`), without the URL. The last valid document is kept in memory only: after a restart there is none
until a read succeeds. `GET /v1/status` of the [API](#the-read-api) shows these states.

#### Upgrading to the inventory collector

An application that already has `apigeeExplorer.organizations` starts collecting as soon as it takes this version
([CHANGELOG](CHANGELOG.md)). In order, before upgrading:

1. Make the grants of [phase 4](#phase-4-iam) on each configured organisation.
2. Check that `backend.database` is PostgreSQL.
3. Not ready? To pause the collection, remove `organizations` until it is: there is no other key for that. Do not use
   `demo: true`: from a clone it shows invented data, and an installed package then serves nothing.

After the upgrade, the backend log says for each organisation what was stored, or why not.

#### What the inventory collector needs

- **PostgreSQL** in `backend.database`
  ([database service](https://backstage.io/docs/backend-system/core-services/database)); with another client, such as
  the SQLite of a local Backstage, the plugin logs why and collects nothing. It creates its tables at start; with
  `backend.database.migrations.skip` it logs the missing migrations and collects nothing.
- A database that cannot be reached or migrated **does not stop Backstage**: the plugin catches it, logs
  `the inventory is not collected until a restart` and keeps answering: `GET /v1/status` says `storage: unavailable`
  and why as a class (`setup-failed`, `unsupported-database`, `schema-behind`). Fix the database, then restart the
  backend. Backstage also has its own per-plugin setting for a start that fails,
  `backend.startup.plugins.apigee-explorer.onPluginBootFailure`
  (read by `createAllowBootFailurePredicate` of `@backstage/backend-app-api`, Backstage 1.57.4); it is not needed for this.
- **Application Default Credentials** for the backend, holding the read permissions of phase 4.
- Settings: `schedules.inventory` (default every 30 minutes, 10 minutes per organisation) and
  `apigee.rateLimits.managementPerMinute`.

The log says each run: deployments stored and API calls made, or why it failed (the previous snapshot is then kept).
An environment whose reads are refused (403), fail (5xx) or time out is left out and said to be not read; the others
are stored, the last content of that one is kept with its date, and the run is `partial`. When no environment can be
read, or a read of the whole organisation fails, the run fails.

#### Spaces from catalog annotations

With or without a `spaces.json`, a Space can come from entities you already have
([ADR 0005](docs/adr/0005-entity-model-and-annotations.md)):

| Annotation | On | Value |
|---|---|---|
| `apigee.googleapis.com/space` | `System` | The Space id: 1 to 63 letters, digits, `-`, `_` or `.`, starting and ending with a letter or digit |
| `apigee.googleapis.com/proxy-name` | `API`, `Component`, `Resource`, `System` | One proxy name, or several separated by commas. The entity is a member of the Space when it is the annotated `System` or its `spec.system` is |
| `apigee.googleapis.com/organization` | any of these | The Apigee organisation; needed on an entity that names proxies when several are configured |
| `apigee.googleapis.com/lifecycle-exception` | `API`, `Component`, `Resource` | Exception class of the proxies the entity names; ignored unless [accepted](#lifecycle-exceptions-set-by-annotation) |

**What an annotation can and cannot change.** Anyone who may write an entity may write these annotations, so treat them
as claims:

- `spaces.json` always wins for the proxies it places. **Rely on a Space's `allowedEnvironments` only for proxies that
  `spaces.json` places**: a proxy placed by annotation leaves its Space when a second Space claims it, and is then not
  checked. The log says so, and the API lists the proxy under `conflicts` and `notCheckedProxies` of the Space.
- The log reports annotations that add proxies to a Space declared in `spaces.json`; the placement keeps the entity
  references.

##### Lifecycle exceptions set by annotation

They are **ignored unless `apigeeExplorer.annotations.lifecycleExceptions` is `true`** (default `false`), and the log
then says how many there are. **Turn it on only if you trust everyone who can write a catalog entity.** When it is on,
an exception applies only to a proxy placed in the Space of the entity (its annotated `System`), and two different
classes there apply neither. This setting does not concern the `lifecycleException` of a proxy in `spaces.json`.

Nothing is written to the catalog. The backend reads it with its own service credentials, at start-up and every
`schedules.spaces.frequencyMinutes`, asking only for entities that carry one of these annotations, 500 at a time (more
than 50 000 is refused rather than read in part). The keys are not configurable yet (issue #70). The log names entities
and Spaces, never the value of an annotation. If the catalog cannot be read, the last result is kept, with its date;
after a restart there is none until a read succeeds.

#### The read API

The backend serves what it has stored under `/api/apigee-explorer`. No request calls Google or the catalog. The
contract is [`openapi.json`](plugins/apigee-explorer-backend/openapi.json) of the backend package.

| Route | Answers | Who |
|---|---|---|
| `GET /v1/health` | `{"status":"ok"}`: the plugin is up, nothing more | anyone, no token |
| `GET /v1/status` | Configuration, storage, collector, sources, and how old and complete each organisation's inventory is | users and services |
| `GET /v1/spaces` | The Spaces, the conflicts, the unassigned proxies | users and services |
| `GET /v1/spaces/{id}/matrix` | The cross-environment matrix of one Space, with the environments it may not deploy in | users and services |
| `GET /v1/proxies/{name}` | One proxy: revisions, cells, Space, exception class | users and services |
| `GET /v1/spaces/{id}/drift` | The differences between the desired state and Apigee for one Space, deviations first | users and services |
| `GET /v1/drift/unplaced` | The differences that belong to no Space | users and services |
| `GET /v1/drift/summary` | Deviation counts per Space and environment, and why the comparison is impossible when it is | users and services |
| `GET /v1/inventory` | Every proxy with its Space, for the catalog module | services only |

**Permission.** Every route but health checks `apigee-explorer.read`. With
[permissions enabled](https://backstage.io/docs/permissions/getting-started), allow it in your policy for the people who
may see the whole organisation's proxy names, revisions, target server and key value map names (never a value), and the
references of the annotated catalog entities: the API does not filter by Space or by catalog permission. A static or
external token of `backend.auth.externalAccess` is a service: restrict it with `accessRestrictions`.

**Parameters.** `organization` is required when several organisations are configured (the 400 lists them). Lists are
paged with `limit` (default 200, at most 1000, a larger value is clamped) and `offset`. Errors are
`{ "error": { "code", "message", "details?" } }`; a `401` comes from Backstage's own policy, in its format.

**Read `status` before the data.** `ok`; `collecting` (nothing yet); `not-configured` (no organisation, or nothing
stored and the collector is off); `no-spaces`; `unavailable` (database, `spaces.json` or the catalog cannot be read).
All are `200`. A consumer of `/v1/inventory` keeps what it holds unless the answer is `ok`, reads every page with the
same `revision`, and knows that with `coverage: partial` a proxy may be missing.

#### Drift answers

A desired state configured, the backend compares it with the stored inventory every minute, and on a request when
either changed. The permission also shows what was declared and observed on the items that differ (hosts, TLS
settings, service account names), never a key value map value.

- **`allClear`** is the only way to read "nothing differs". An empty list alone says nothing. `reasons` says why it
  is `false`, one code each, on the drift routes and on the matrix:
  - `not-configured`, `not-ok`, `drift-unavailable`, `nothing-compared`;
  - `evaluation-failed`, `outdated`;
  - `desired-not-current`, `desired-not-read-again`;
  - `spaces-not-current`, `annotations-not-current`: the last read of `spaces.json` or of the catalog failed, was
    refused, or is older than two periods and one run;
  - `configuration-invalid`: a section that decides the content has errors;
  - `report-deviation`, `environment-not-checked`, `no-freshness`, `inventory-partial`;
  - `inventory-not-current` (old, or its last read failed), `collector-off`;
  - `products-partial`, `products-not-compared` (declared while `compareApiProducts` is off);
  - `deviations`, `unknown-items`, `shared-deviations`, `shared-unknown-items`. Excluded findings do not count.
- `warnings` says `operation-groups-not-compared` when a product binds proxies that way; it does not block `allClear`.
- **`desired`** (also in `/v1/status`): `not-configured`, `loading` (not read yet, as after a restart: nothing is
  compared), `absent`, `invalid`, `stale` or `loaded`, with the date of the export; `lastRead` other than `ok` beside
  `loaded` means an earlier document is kept.
- **`evaluation`**: when the report was made and from which inventory. When an evaluation fails the previous report is
  served with `failedAt` and `outdated`.
- **`deviations`** are those of the whole report (`desired-state-stale`, …, `inventory-incomplete`), and
  `notCheckedEnvironments` were not compared.
- The matrix of a Space has a `drift` field, one finding kind per proxy or shared flow and environment, only when a
  desired state is configured.
- A Space's own findings are those of its proxies and their key value maps. A declared proxy that does not exist is
  in the Space that would claim it (by name, pattern or annotation; in each when several do). Shared ones: the shared
  flows its revisions name, every missing shared flow, the environment and organisation resources.
- What no Space holds (proxies in none, shared flows nothing is told to use) is at `GET /v1/drift/unplaced`.
- The matrix never fails or waits long because of the drift (an answer waits 5 seconds at most for it): its `drift.status` is
  then `unavailable`. A request writes nothing;
  the reports are written by the `drift` task.

##### To go back

The release before drift cannot use a database that holds a migration it does not know. It does start, and
`/v1/health` answers `ok`, but `/v1/status` says `unavailable` (`storage.reason: "setup-failed"`), the log says
`The database is not usable`, and nothing is collected. To avoid it, stop the backend, run this in the plugin's
database, then install the earlier release:

```sql
DROP TABLE apigee_refresh_runs, apigee_refresh_tokens;
DELETE FROM knex_migrations WHERE name = '20261229000000_refresh.js';
DROP TABLE IF EXISTS apigee_usage_days;
DROP TABLE IF EXISTS apigee_usage_environments;
DROP TABLE IF EXISTS apigee_usage_seen;
DELETE FROM knex_migrations WHERE name = '20261228000000_usage.js';
DROP TABLE apigee_drift_reports;
DELETE FROM knex_migrations WHERE name = '20261226000000_drift_reports.js';
```

The refresh tables hold the requests and the digests of used tokens. The drift table holds only the last drift report
of each organisation and the number of environments of its desired state: both are made again after an upgrade. The `apigee_usage_*` tables hold the traffic read and the last call of
each proxy: a call older than what Apigee still holds is lost with them. The inventory is not touched.

#### Sources and answers

Two sources declare Spaces: `spaces.json` (`sources.spaces`) and the catalog annotations. **While one of them was not
read, no answer about the Spaces is `ok`**, and `sources` says which. A proxy is said `unassigned` only when every
configured source was read; what `spaces.json` alone places stands without the catalog, and nothing stands without the
file, which wins over the annotations.

| Sources | `status` route | `/v1/spaces` | Space matrix | Proxy placed by the file | Other proxy | `/v1/inventory` |
|---|---|---|---|---|---|---|
| Every configured source read | `ok` | `ok`, Spaces and `unassigned` | `ok`, rows | `ok`, its Space | `ok`, its Space or `unassigned` | `ok`, proxies |
| Read before, last refresh failed | `ok`, source `stale` or `invalid-update` | as above | as above | as above | as above | as above |
| `spaces.json` not read yet | `collecting` | `collecting`, empty | `collecting`, no rows | `collecting`, no Space | `collecting`, no Space | `collecting`, empty |
| `spaces.json` never readable | `unavailable` | `unavailable`, empty | `unavailable`, no rows | `unavailable`, no Space | `unavailable`, no Space | `unavailable`, empty |
| `sources` section invalid | `unavailable`, `invalid-configuration`, `invalidKeys` | as above | as above | as above | as above | as above |
| Catalog not read yet, file read | `collecting` | `collecting`, the file's Spaces, no `unassigned` | `collecting`, rows placed by the file, coverage `partial` | `collecting`, its Space | `collecting`, no Space | `collecting`, empty |
| Catalog never readable, file read | `unavailable` | `unavailable`, as above | `unavailable`, as above | `unavailable`, its Space | `unavailable`, no Space | `unavailable`, empty |
| Catalog not read or not readable, no file | `collecting` or `unavailable` | the same, empty | the same, no rows | — | the same, no Space | the same, empty |

With several organisations, an organisation without an inventory answers `collecting` on its own routes and makes
`/v1/status` say `collecting`; the others answer `ok`.

With `ok`, `freshness` still says what is old or incomplete: `collectedAt`, `lastRun`, `coverage`,
`staleEnvironments` and `warnings` (`collector-off`, `last-run-failed`, `outdated`, `partial`,
`environments-not-checked`, `environments-stale`). `outdated` means older than two collection periods and one timeout.
With an invalid `apigee` section the collector is off and what was stored is still served.

**Names in `spaces.json` that Apigee does not list.** With one organisation configured, the proxy names of
`spaces.json` are given to the collector: a name `apis.list` does not return makes the inventory `partial`, and every
empty cell of the matrix then reads `unknown` ([ADR 0003](docs/adr/0003-apigee-data-access.md) §9). Check the names
(`unlisted` of the matrix lists them). With several organisations they are not given, since the file does not say which
organisation a proxy belongs to.

**Environments.** An `allowedEnvironments` name that is neither configured nor met by the collection is reported as
`unknown-environment`, also when the organisation has it: configure every environment, or use `environments: all`.

`apigeeExplorer.apigee.baseUrl` must be `https`, with no query, fragment or credentials; plain `http` is accepted for a loopback host only (the client sends an OAuth token to it). A value the check refuses (a non-loopback `http://`, a query, credentials, ...) is reported as a configuration issue on `apigeeExplorer.apigee.baseUrl` (the section keeps its default); the client runs the same check (one shared check in `-common`), so the two cannot disagree. **BREAKING CHANGE:** the path must be a sequence of plain segments (a path prefix such as `/apigee/v1` and one trailing slash are fine). The check refuses an empty segment (`//` anywhere), a `.` or `..` segment, any `;`, any `%`, a backslash, a space and a control character, because servers and gateways read them in different ways. **Migration: use a plain path** (for example `https://gateway.example.com/apigee` for `https://gateway.example.com//apigee;v=1/`). A plain path that would reach a key value map entries path (`.../keyvaluemaps/<map>/entries`) is refused when a request is made, and nothing is sent. The scheme, host, port and an upper-case scheme or host are not restricted further. The URL used is the checked one.

#### The screens

The frontend plugin gives, built with `@backstage/ui`:

- **a page**, `/apigee-explorer`, with its entry (icon and title) in the navigation: the Spaces and the matrix of the
  one chosen (`?space=<id>`, `?organization=<name>` with several);
- **a tab** "Apigee" on a `System` annotated `apigee.googleapis.com/space`: the matrix of that Space, one row per proxy
  or shared flow and one column per environment, with search and filters;
- **a card** on an `API`, `Component` or `Resource` annotated `apigee.googleapis.com/proxy-name`: for each proxy, what
  runs in each environment, its [links](#action-links), the owner of its Space and, with a desired state configured,
  where it differs from it.

#### Action links

The card and the matrix link each proxy to the pages **you** name (your Cloud console, a dashboard, a runbook).
**No address is built in:** without `apigeeExplorer.links`, there is no such link. The name of an entry is the text of
the link.

```yaml
apigeeExplorer:
  links:
    # One per proxy: no {environment} nor {revision}.
    Traffic: https://<console-host>/<path>/{organization}?proxy={proxy}
    # One per deployment: with {environment} or {revision}.
    Deployment: https://<console-host>/<path>/{organization}/{environment}/{proxy}?revision={revision}
```

Take the paths from the address bar of your own console: none was checked for this playbook. A template starts with
`https://` and a host written out (a name or a bracketed IPv6 address, punycode for other alphabets, an optional
port; no `user@`). Placeholders stand in the path, or in a query **value** (`name={proxy}`), never in the host, after
`#`, or as a parameter's name; no space, backslash or `.`/`..` segment. Each value is percent-encoded; a value that is
`.` or `..` in the path gives no link. A template that breaks a rule is reported by the backend at start with its key;
in the browser, **that link only** is not shown, the others are. The browser builds the links, so **the templates are
sent to it**: whoever can load the application can read them, with or without `apigee-explorer.read`; put nothing
secret in them. Shared flows have none. A link opens in a new tab without access to the Backstage page.

The owner of a Space links to its catalog page when the reference reads as an entity reference.

With a [desired state](#drift-answers) configured, the Space page and tab open on the differences, deviations first,
each said with a word and an icon; nothing with a deviation is folded away. The matrix marks cells and rows. A red
banner says when the comparison is not reliable. Whenever the API does not say "all clear", the screens list why, in
words. The page `/apigee-explorer` lists what differs and belongs to no Space, and a Space says how many there are. An
environment that was not checked never shows a count of zero, and the card says so when it cannot tell that a proxy
matches. Without a desired state, a single line says how to set it up.

**The navigation entry and the tab are visible to everybody** who opens the application, whatever their permissions:
somebody without `apigee-explorer.read` reads "You do not have access to the Apigee explorer (permission
apigee-explorer.read)." and no data. To hide the entry from them, use your application's own means.

An application on the **legacy frontend system** wires the same screens from
[`templates/frontend-wiring-legacy.tsx`](templates/frontend-wiring-legacy.tsx).

The application imports the style sheet of `@backstage/ui` once (`import '@backstage/ui/css/styles.css';` in
`packages/app/src/index.tsx`; a new application has it). Read the banner above a table before the table: it says what
is missing, not read or old.

> 🚧 Planned, see [docs/LOTS.md](docs/LOTS.md): the npm install commands.

### Install from GitHub

The packages are not on npm yet: your application takes them from this repository, pinned to a commit (SUITE.md §2,
[how gcp-core does it](https://github.com/gcp-backstage-plugins/backstage-gcp-core/blob/master/docs/adr/0004-distribution-as-git-dependency.md)).
Yarn clones the repository, installs it and builds each package, once per commit.

**What you get today**: a backend plugin that checks the `apigeeExplorer` configuration, serves the
[read API](#the-read-api), reads `spaces.json` on a schedule when `sources.spaces` is set
([below](#where-spacesjson-is-read-from)), reads the
[annotated entities of your catalog](#spaces-from-catalog-annotations) when `organizations` is set, and, once `organizations` is configured, **reads those Apigee organisations
on a schedule** (`GET` only, never a key value map entry) and stores what runs where in its database
([inventory](#what-the-inventory-collector-needs)). The frontend plugin gives
the [screens](#the-screens); the optional catalog module adds entities only when installed and
[enabled](plugins/catalog-backend-module-apigee-explorer/README.md);
`demo: true` is for [trying the plugin](README.md#try-it) from a clone, never for your instance. The plugin writes
nothing to Google Cloud. Without
`organizations` it needs no cloud access, no IAM grant and no database of its own.

**Inputs**: an application on **Yarn 4** (what `@backstage/create-app` makes), on the **new backend system** and the
**new frontend system** (a legacy application wires
[`templates/frontend-wiring-legacy.tsx`](templates/frontend-wiring-legacy.tsx)), and **Node `^24.15.0 || ^26.13.0`**; `git`, and access
to `github.com` from the machines that install; `<sha>`, the full commit of this repository you install (a commit of
`master`, or the one of the pull request you were asked to try).

**Before you install**, in the adopter's application:

- **Backstage release.** `npx @backstage/create-app@0.9.5` (Backstage 1.58) makes an application that builds as it is.
  On Backstage 1.57, new (`create-app@0.9.4`) or existing, add one line to the root `resolutions`:

  ```json
      "@backstage/cli": "0.37.0",
  ```

  Without it, `yarn build:all` or `yarn start` can stop, with or without this plugin, with `TypeError: Cannot read
  properties of undefined (reading 'join')` at `cmd.path.join` in `CliInitializer`: the application resolved
  `@backstage/cli-module-*` releases that the 0.36 CLI cannot load. Remove the line when you move to 1.58.
- **`git`** is needed wherever `yarn install` runs, the image build included: in `packages/backend/Dockerfile` of a new
  application, add `git ca-certificates` to the `apt-get install` line, else the image build stops (`spawn git ENOENT`).
- **First install.** Yarn builds each package from its repository and prints nothing meanwhile: allow several minutes.

1. In the **root** `package.json`, add these lines to `resolutions` (keep yours). The packages refer to each other by
   version numbers that no registry has; without these lines `yarn install` fails on the first missing one. Leave out
   the catalog module line if you do not install that module:

```json
  "resolutions": {
    "@gcp-backstage/backstage-plugin-apigee-explorer": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-apigee-explorer&commit=<sha>",
    "@gcp-backstage/backstage-plugin-apigee-explorer-backend": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-apigee-explorer-backend&commit=<sha>",
    "@gcp-backstage/backstage-plugin-apigee-explorer-common": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-apigee-explorer-common&commit=<sha>",
    "@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer&commit=<sha>"
  }
```

2. In `packages/backend/package.json`, add to `dependencies` (the second line only for the optional catalog module):

```json
    "@gcp-backstage/backstage-plugin-apigee-explorer-backend": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-apigee-explorer-backend&commit=<sha>",
    "@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer&commit=<sha>"
```

3. In `packages/app/package.json`, add to `dependencies`:

```json
    "@gcp-backstage/backstage-plugin-apigee-explorer": "git+https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git#workspace=@gcp-backstage/backstage-plugin-apigee-explorer&commit=<sha>"
```

4. Wire the backend in `packages/backend/src/index.ts`, before `backend.start()`. A dependency alone loads nothing in
   the backend (health then answers `404`):

```ts
backend.add(import('@gcp-backstage/backstage-plugin-apigee-explorer-backend'));
// optional, off until apigeeExplorer.catalogProvider.enabled:
backend.add(import('@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer'));
```

   The frontend needs no code when `app.packages` is `all` in your `app-config.yaml` (a new application has it);
   otherwise add the default export of `@gcp-backstage/backstage-plugin-apigee-explorer` to the `features` of `createApp`.

5. From the root: `yarn install`, then `yarn tsc`, `yarn build:all` and `yarn start`. Commit the `package.json` files,
   `packages/backend/src/index.ts` and `yarn.lock`; a CI that runs `yarn install --immutable` then installs the same
   commit.

**To check it**, without any cloud access: with no `apigeeExplorer` section the backend logs one warning
(`apigeeExplorer is not configured`) and starts; `apigeeExplorer: { demo: true }` in `app-config.yaml` removes the
warning (the installed package holds no demo data: it says so in an error, and serves nothing). The health route is public; the other routes need a signed-in caller and answer `401` without a token. With
the guest sign-in of a new application, on your own machine:

```bash
TOKEN=$(curl -s http://localhost:7007/api/auth/guest/refresh | node -p 'JSON.parse(require("fs").readFileSync(0)).backstageIdentity.token')
curl -s http://localhost:7007/api/apigee-explorer/v1/health                                   # {"status":"ok"}
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:7007/api/apigee-explorer/v1/status  # "status": ...
```

**To move to a newer commit**: replace `<sha>` in every line above, then run `yarn install`, `yarn tsc` and
`yarn build:all`.

| What you see | What to do |
| --- | --- |
| `yarn install`: a `@gcp-backstage/…` package is not found on the registry (`404`) | A line of step 1 is missing: add the one for the package the message names |
| `yarn install`: `Packing … failed`, and in the log file Yarn names, `Node … does not satisfy …` | Install and build with a Node of the range above |
| `yarn install`: `Packing … failed`, and in that log, `prepack-git: the build of … failed` | The errors are above that line; check the commit you pinned passed CI |
| `yarn build:all` or `yarn start` stops with `Cannot read properties of undefined (reading 'join')` | See **Backstage release** above |

**Outputs**: `yarn.lock` pins the commit. **Stop and ask the operator if**: the build machines cannot reach
`github.com`, or company policy forbids dependencies built at install time.

### Refresh now (optional)

Off by default. A CI job that has just published a file, or a signed-in user, asks the backend to read it at once
instead of at its next turn. The request carries no data: the backend reads its configured sources again, as it would
on schedule.

```yaml
apigeeExplorer:
  refresh:
    enabled: true
    callers: # none: no CI may call, and its route stays closed
      - provider: gitlab # first; github below
        issuer: https://<your-gitlab-host> # the `iss` of the job's ID tokens
        audience: <a value naming this backend only>
        projectId: '<project-id-number>'
        branch: <default-branch> # must be protected
      - provider: github
        issuer: <the issuer in GitHub's OIDC reference>
        audience: <a value naming this backend only>
        repositoryId: '<repository-id>'
        branch: main
        workflows:
          - <owner>/<repository>/.github/workflows/<workflow-file>@refs/heads/main
```

The job presents its own ID token: nothing is stored on either side.

```yaml
# GitLab CI, after the job that publishes. One token serves once per scope.
apigee-explorer-refresh:
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  id_tokens:
    APIGEE_EXPLORER_TOKEN:
      aud: <the audience above>
  script:
    - >
      curl --fail --silent --show-error --retry 3 --request POST --header "Authorization: Bearer $APIGEE_EXPLORER_TOKEN"
      "<backstage-url>/api/apigee-explorer/v1/refresh/ci?scope=desired-state"
```

On GitHub Actions, a job with `id-token: write` asks for the token at `$ACTIONS_ID_TOKEN_REQUEST_URL&audience=…` with
`$ACTIONS_ID_TOKEN_REQUEST_TOKEN`
([OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)), then makes the same call with it.

What is checked, in this order: no body; an RS256 signature by the issuer's keys (found through its
`/.well-known/openid-configuration`, whose `issuer` must match, or `jwksUrl`; a read that failed waits 30 s); issuer;
exactly this audience; expiry and issue time (60 s of clock difference); then the claims. GitLab
([claims](https://docs.gitlab.com/ci/secrets/id_token_authentication/)): `project_id`, `ref`, `ref_type` = `branch`,
`ref_protected` = `true`, `pipeline_source` (`push`, `schedule`, `web` unless `events` says otherwise), and
`environment` when you set it. GitHub: `repository_id`, `ref`, `ref_type`, `workflow_ref` among `workflows`,
`event_name` (`push`, `schedule`, `workflow_dispatch`), `environment`. **GitHub documents no claim for a protected
branch**: protect it, and the workflow and event lists keep a pull request run out. Every refusal answers the same
`401`; the backend's log says why.

**Limits.** The minimum interval (`minIntervalSeconds`, 300) applies to every request: a scope is read no sooner than
that after its last run ended. The rate limit of the CI route counts refusals only, per address
(`maxRequestsPerMinute`, 30): past it, that address gets `429` for its refused requests, which are no longer logged; a
valid token is not affected. A signed-in user has as many requests per minute. Behind a proxy or a load balancer, set
Backstage's `backend.trustProxy` (Express's `trust proxy` setting), or every caller has the address
of the proxy. Both counts are kept by each instance.

Answers: `202` with `runId` (`coalesced: true` when you join a run already waiting). A request that arrives while a run
is reading gets the next one: one more reading, after the interval, for all who asked meanwhile. With nothing running or
waiting, a request within the interval gets `429` with `Retry-After`. `403` for a scope not in `allowedScopes`; `400`
for one this backend cannot read. A token serves once per scope: a job that publishes two files asks for both with one
token, and a retry after a lost answer gets the same `runId`. Scopes: `inventory`, `spaces`, `desired-state` (the traffic, `usage`, cannot be refreshed yet).  Each scope runs on its own, within 15 seconds of the request or of the end of the
interval; with several instances, each reads its own copy of the two files. A run longer than its configured timeout
(`schedules.<source>.timeoutMinutes`, plus 5 minutes for the comparison) is marked `failed`. Ended runs are kept 7 days.

A signed-in user calls `POST /api/apigee-explorer/v1/refresh?scope=…` and needs the permission
`apigee-explorer.refresh`; `GET /v1/runs/{id}` says how a run ended (users only). **With Backstage's permissions off, or
an allow-all policy, every signed-in user has it.** The CI route is the one route opened in Backstage's authentication
policy, and only when a caller is configured; the others are unchanged. The backend needs to reach the issuer over
HTTPS. Not tried with a real GitLab or GitHub.

The Space tab offers the same as a **Refresh now** action to a user who may ask
([who may, and an example of policy](plugins/apigee-explorer/README.md#refresh-now)). It follows the run and, at its
end, reads the page again in place (the traffic too when the data of the Space changed, the former list said so until
then); it reads nothing while the browser tab is hidden. With several backend instances,
the page may for a few seconds be answered by one that has not read its copy of the two files yet.

## Phase 6. Verify

**Inputs**: the PRs of phases 3 and 5, the IAM grants of phase 4.

**Do**: check each of these and record the evidence (output, screenshot, link):
1. The Backstage app builds, type-checks and starts; the backend starts without error with the plugin registered.
2. `spaces.json` validates against its schema; the sync job ran once and published it.
3. The desired-state export ran once and its output validates against `schemas/desired-state.schema.json`, and no
   environment is listed twice and no resource name or flow hook point is repeated in one environment (rules JSON Schema
   cannot express).
4. The Spaces view lists the expected proxies; the cross-environment matrix matches what the Cloud console shows for
   one environment you check by hand.
5. Drift and dormant-endpoint results are plausible for two or three proxies you know well.
6. The service account has no more permission than `docs/iam-permissions.md` lists; no secret appears in the logs.

**Outputs**: a filled checklist in the PR.

**Stop and ask the operator if**: a check fails and the cause is not in the adopter's setup: that is a bug or a gap
here, go to phase 7.

### Unused proxies (traffic and dormancy)

Off by default. To turn it on:

```yaml
apigeeExplorer:
  usage:
    enabled: true            # reads Apigee Analytics: the role needs apigee.environments.getStats
  dormancy:
    rules:                   # none is built in: without one, traffic is shown and nothing is called unused
      - { id: dead, windowDays: 90, maxRequests: 0, severity: high }
      - { id: dormant, windowDays: 30, maxRequests: 0, severity: medium }
```

**Memory.** With 30 environments and 5,000 proxies, computing the candidates takes 0.6 to 0.9 GB more for some 10 s,
once per change (measured, inside the test runner). Give the backend 1 GB of headroom above what it uses today at that
size; a few hundred proxies need none.

On Pay-as-you-go, the Analytics add-on must be enabled in each environment. The traffic is read every
`schedules.usage.frequencyMinutes` (two requests and a total per environment) and served by
`GET /api/apigee-explorer/v1/spaces/{id}/usage`, `GET /api/apigee-explorer/v1/usage/proxies/{name}` and
`GET /api/apigee-explorer/v1/usage/candidates`. Nothing is concluded without a complete and recent
inventory, and nothing about a proxy deployed where nothing is read: configure every environment
(`environments: all`). `silencedBy` in each answer says what is missing.

**Before anybody deletes a proxy**, read [what the plugin can and cannot tell](docs/analytics.md): every call counts
(health checks and robots included); a verdict stands on the days it names, in the environments it names; an
environment that was not read, or not whole, gives no verdict. It has not been tried on a real Apigee organization
(#175).

The Space page and tab then show it under the matrix, and the card of an entity under each proxy. A candidate is an
invitation to check with the owner, never an order to delete.

## Phase 7. Report upstream

**Inputs**: your log from the earlier phases.

**Do**: anything general that was wrong, missing or ambiguous here is worth reporting: a playbook step, a schema, a
template, a plugin behaviour. Search the existing issues first, then open a bug, a feature, or a **Fork change** issue
if you changed shared files in a fork ([AGENTS.md](AGENTS.md) › Working in a fork). Keep it public-safe: no company
name, project id, hostname, account or secret.

**Outputs**: an issue link, or "nothing to report".

**Stop and ask the operator if**: you are about to post anything that could identify the company or its platform.
