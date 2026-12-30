<p align="center">
  <img src="docs/assets/banner.png" width="100%" alt="Apigee X Explorer, open-source plug-in for Backstage, read-only: &quot;What runs where, does it match the code, and is it still used?&quot; Dark banner with a Backstage-style matrix card for space-orders: orders-api has a red rev 39 cell and 1 deviation, invoices-legacy is dormant with 0 calls">
</p>

<h1 align="center">backstage-apigeeX-explorer</h1>

<p align="center">
  <strong>A Backstage plugin to explore, audit and clean up Apigee X platforms at scale.</strong><br>
  <sub>Spaces · cross-environment matrix · IaC drift · dormant endpoints · action links</sub>
</p>

<p align="center"><sub>license <a href="LICENSE">Apache-2.0</a></sub></p>

<p align="center">
  <a href="https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/actions/workflows/ci.yml/badge.svg"></a>
  <a href="backstage.json"><img alt="Backstage" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgcp-backstage-plugins%2Fbackstage-apigeeX-explorer%2Fmaster%2Fbackstage.json&amp;query=%24.version&amp;label=Backstage&amp;color=9BF0E1&amp;logo=backstage&amp;logoColor=black"></a>
  <a href="tsconfig.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-plugin_code-3178C6?logo=typescript&amp;logoColor=white"></a>
  <a href="HOW_TO_INTEGRATE.md"><img alt="Apigee X" src="https://img.shields.io/badge/Apigee-X-4285F4?logo=googlecloud&amp;logoColor=white"></a>
  <a href="docs/LOTS.md"><img alt="Status" src="https://img.shields.io/badge/status-pre--alpha-orange"></a>
  <a href="AGENTS.md"><img alt="AGENTS.md" src="https://img.shields.io/badge/AGENTS.md-any_agent-111111"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="CONTRIBUTING.md"><img alt="Contributions welcome" src="https://img.shields.io/badge/contributions-welcome-brightgreen"></a>
  <a href="https://buymeacoffee.com/francoisgn"><img alt="Buy Me a Coffee" src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-francoisgn-FFDD00?logo=buymeacoffee&amp;logoColor=black"></a>
</p>

> [!IMPORTANT]
> Pre-alpha, not released: the Spaces, the cross-environment matrix, the drift against your IaC and the unused
> proxies (off by default), the action links and "refresh now" (off by default) are built. **Nothing has been tried against a real Apigee organization**: the tests run on
> synthetic responses. See [what it does and does not do yet](#what-it-does-and-does-not-do-yet).

**TL;DR**: on a large Apigee X platform nobody can answer "what is deployed where, does it match the code, and is it
still used?" without scripts and spreadsheets. This plugin answers it inside Backstage: proxies grouped into
**Spaces**, a matrix across environments, **drift** against the desired state your IaC pipeline exports, **dormant
endpoints** found from Apigee Analytics, and links to the right action. The repository is also **agent-ready**: a
coding agent in your company can integrate it by following [HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md). Status:
**pre-alpha, not released** (see [what it does and does not do yet](#what-it-does-and-does-not-do-yet)).

## Install

**Needs** Backstage 1.58 (1.57 with one more line), PostgreSQL, Yarn 4 and Node `^24.15.0 || ^26.13.0`. The packages
come from GitHub (nothing is on npm yet), pinned to this commit, the one recommended today:

```text
d489677fe7aabd0732655c84246eea71363a89c1
```

It is the `<sha>` of [Install from GitHub](HOW_TO_INTEGRATE.md#install-from-github); the whole playbook is
[HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md). The plugin only reads: `GET` requests to Apigee, never a key value map
entry, nothing written to Google Cloud. What to grant: [docs/iam-permissions.md](docs/iam-permissions.md), with a
Terraform example in [`templates/terraform`](templates/terraform/).

## What's new

- **2026-12-26**: the link to the differences of no Space follows where you mount the page, and paging them keeps the
  keyboard focus ([#165](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/165)).
- **Schemas 1.1** (2026-12-25): update the copy your CI validates with before you use
  `allowedEnvironments` of a Space, the `serviceAccount` of a deployment or `apiProducts`
  ([how to declare each, and where it shows](CHANGELOG.md#2026-12-25); [#140](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/140), [#141](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/141), [#142](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/142)).
- **2026-12-26**: the permissions the plugin needs, one per method it calls, with a custom role and a Terraform
  example ([#163](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/163)).
- **2026-12-25**: the screens show the drift: deviations first, what differs on the matrix and on the card of a proxy,
  and what belongs to no Space ([#160](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/160)).
- **2026-12-25**: the backend compares your desired state with Apigee and serves the differences; new table and new
  routes, read before you upgrade ([#155](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/155), [#157](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/157)).
- **2026-12-25**: API products can be compared too, off by default ([#142](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/142), [#156](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/156)).
- **2026-12-25**: a page of the Spaces and the matrix of a Space, on the read API ([#150](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/150), [#152](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/152)).
- **2026-12-25**: with `organizations` set, the backend collects your Apigee inventory on a schedule; read before you
  upgrade ([#145](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/pull/145)).

All changes and what to do when you upgrade: [CHANGELOG.md](CHANGELOG.md).

## What it changes, concretely

| Without it | With it |
|---|---|
| Apigee proxies are listed per organization and environment in the Cloud console | A **Spaces** view groups them the way your teams think (`schemas/spaces.schema.json`) |
| Comparing `dev`, `test` and `prod` means opening each environment | One **cross-environment matrix**: which revision of which proxy runs where |
| Nobody knows if production still matches the Terraform or Apigeecli state | **IaC drift**: the real platform against a desired state exported by your CI (`schemas/desired-state.schema.json`) |
| Dead or dormant endpoints stay for years, nobody dares to remove them | **Unused proxies** from Apigee Analytics, per environment, with configurable rules and exceptions, each with what it stands on |
| Finding the right console page or pipeline to act is tribal knowledge | **Action links** from each row and from the entity card to the addresses you give (your console, a dashboard), and to the IaC source of a difference |
| Integrating a plugin is a week of reading and trial and error | **Agent-ready integration**: a playbook, schemas and CI templates (GitLab, GitHub Actions) that an agent in your company follows |

## What it does and does not do yet

| It does | Not yet |
|---|---|
| Groups proxies into Spaces from `spaces.json` and catalog annotations | Native Apigee Spaces as a grouping source |
| Stores, on a schedule, what runs in each environment of your organizations | The demo from the published packages: it runs from a clone |
| Shows the cross-environment matrix of a Space, on its page and on the `System` tab, and on an entity card what each of its proxies runs where | |
| Compares a desired state you publish with Apigee, and shows every difference | A tool that validates the exported file before you publish it |
| Compares the service account of a deployment, and API products when you switch it on | Operation groups of API products |
| Reads with `GET` only and writes nothing to Google Cloud | |
| Links to your console and dashboards from the matrix and the card, from the address templates you give | |
| Ships CI templates (GitLab, GitHub Actions) that export and publish the two files | A run of them on a real runner; a call of "refresh now" from them |
| Reads again when your CI or a user asks (a button in the Space tab), off by default | |
| Says where a proxy shows no call, when you switch usage on | Proof against a real organization that Analytics answers as documented |
| Installs from GitHub | Packages on npm, a release |
| Creates a `System` per Space and a `Resource` per proxy with the optional catalog module, off by default | |
| Shows itself on invented data, from a clone, with `yarn dev` | |

None of it has been tried against a real Apigee organization.

## How it works

Drawn from the code on `master`, not from the plan ([docs/LOTS.md](docs/LOTS.md)). Today the backend plugin checks its
configuration, reads `spaces.json` when a source is configured, reads the annotated entities of the catalog, stores
an inventory of the configured organisations on a schedule, and serves it, with the Spaces and the matrix, through a
read API. The frontend shows it: a page of the Spaces and the matrix of a Space, also as a tab of its `System`. The
plugin reads `desired-state.json` on a schedule, compares it with the inventory and serves the differences through
the read API. The Space page and tab show them first, and the card of an entity that names a proxy says where it
differs.

<img src="docs/assets/drift.png" width="100%" alt="The differences of a Space with its desired state, on sample data: the counts, then each difference with its word and icon (changed, missing, not declared, excluded), what is declared and observed, and the link to the IaC source; below, the matrix with a badge on each cell.">

With `usage.enabled`, the same Space says where its proxies show no call. A proxy is a candidate only when it is
unused everywhere it is deployed, and whatever could not be read is listed with its reason
([what it can and cannot tell](docs/analytics.md)).

<img src="docs/assets/unused.png" width="100%" alt="Traffic and unused proxies of a Space, on sample data with one environment refused: what counts as a call, what was read and when, why some verdicts cannot be told, then one line per proxy with the environments where it is unused, its last known call, the day no call is proved through, the period and its state, the third line opened on its figures.">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/functional-dark.svg">
  <img src="docs/diagrams/functional.svg" width="100%" alt="How Apigee X explorer works for a platform team, in two parts. Runs today: the team writes app-config, the backend plugin starts and checks every key of apigeeExplorer, logs each wrong key by name, serves a read API, reads the team's spaces.json and the annotated catalog entities on a schedule, keeping the last valid result, and on a schedule a read-only client turns Apigee X Management API answers into a snapshot stored in PostgreSQL. The read API answers from that snapshot with the Spaces and matrix engines. The desired-state source reads desired-state.json on a schedule and checks it against its contract, and the drift engine compares it with the snapshot; the read API serves the report.">
</picture>

| Step | What the code does | Called by the plugin |
|---|---|---|
| Configuration check | Reads the `apigeeExplorer` section at start-up; each wrong key is logged by name, a missing section gives one warning, and the plugin starts in every case | Yes |
| Read API | `/api/apigee-explorer/v1`: status, Spaces, the matrix of a Space, a proxy, the inventory, drift; `apigee-explorer.read` on each, `/v1/health` public | Yes |
| Read-only client | Sends only an allow-list of `GET` requests to the Apigee X Management API, with Application Default Credentials and a rate limit; its tests use the fixtures, not a real organization | Yes |
| Snapshot | One organization, normalized: what runs in each environment, stored in PostgreSQL by a scheduled task; a failed run keeps the previous one | Yes |
| Spaces source | Reads `spaces.json` from a file or an allowed `https` URL on a schedule, and keeps the last valid one in memory | Yes |
| Annotation source | Reads the `apigee.googleapis.com/` annotations of the catalog (read only) and turns them into Space claims per organization | Yes |
| Contract readers | Turn the adopter's `spaces.json` and `desired-state.json` into typed data, or into located errors | Yes |
| Desired-state source | Reads `desired-state.json` per organization on a schedule, refuses an unusable export and keeps the last good one in memory | Yes |
| Spaces engine | From the proxy names, `spaces.json` and the annotations: one Space per proxy, unassigned, or a conflict | Yes |
| Matrix engine | From the snapshot: for each proxy or shared flow and each environment, the deployed revisions, absent or unknown | Yes |
| Drift engine | Compares the snapshot with the desired state: missing, unmanaged, changed, in sync, excluded or unknown | Yes |

Not there yet: what runs where on the entity card, and the dormancy engine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg">
  <img src="docs/diagrams/architecture.svg" width="100%" alt="What Apigee X explorer is made of. The plugins folder holds four packages: the frontend plugin (a page, a Space tab and a card), the catalog module (empty) and the backend plugin plug into the adopter's Backstage app; frontend and backend import the common package. The backend holds a GET client for the Apigee X Management API, called by the inventory task. The common package generates schemas; fixtures and templates are used by the tests. The workflows run scripts and the vendored harness checks, and call the workflows of the Belayline repository.">
</picture>

| Part | Role | Linked to |
|---|---|---|
| `plugins/apigee-explorer` | Frontend plugin: a page of the Spaces, the matrix of a Space (also a tab of its `System`), a card that names proxies | Plugs into the adopter's Backstage app; imports the common package |
| `plugins/catalog-backend-module-apigee-explorer` | Optional catalog module: registers, empty | Plugs into the adopter's Backstage app |
| `plugins/apigee-explorer-backend` | Backend plugin: configuration check, read API, `spaces.json` and catalog annotation sources, read-only Apigee client, inventory collector and snapshot store | Plugs into the adopter's Backstage app; imports the common package; reads the Apigee X Management API and writes to PostgreSQL |
| `plugins/apigee-explorer-common` | Configuration reader, contracts (Zod), data model, engines | Generates `schemas/` |
| `schemas/` | JSON Schemas of the adopter's two files | Generated, checked in CI |
| `fixtures/` | Synthetic Apigee responses | Feed the tests of the common and backend packages |
| `templates/` | Example `app-config` | A test runs the configuration reader on it |
| `.github/workflows/` | CI on a ready PR, scheduled updates | Runs `scripts/` and the checks of `.harness/`; calls reusable workflows of the Belayline repository |
| `scripts/` | Repository guards and `local-check.sh`, the local replay of the CI | Run by the workflows |
| `.harness/` | Rules and checks, vendored | Copied from the [Belayline](https://github.com/francoisgn/belayline-agentic-harness) repository |

Diagram sources, and how to redraw them: [docs/diagrams/README.md](docs/diagrams/README.md).

<!-- Banner and social preview: docs/assets/*.html rendered to PNG with Playwright (deviceScaleFactor 1, 1280×320 and
     1280×640). -->

## Progress

<!-- Kept up to date by `/readme-update` at the end of each lot: one line per lot, state re-read from the issues. -->
<!-- harness:begin progress -->
| Lot | Scope | State | Issue / PR |
|---|---|---|---|
| LOT-001 | Monorepo scaffold: yarn workspace and four empty packages | 🟢 shipped | #7, PR #47 |
| LOT-002 | CI: activate the Node job (install, tsc, lint, test, build, generated-file checks) | 🟢 shipped | #8, PR #62 |
| LOT-003 | Dependency and CVE automation: Dependabot rules, weekly Trivy coverage, monthly `versions:bump` | 🟢 shipped | #9, PR #57 |
| LOT-004 | Contracts: `spaces` and `desired-state` schemas (Zod → JSON Schema), examples, conformance tests | 🟢 shipped | #10, PR #76 |
| LOT-005 | Domain model and synthetic Apigee organisation fixtures | 🟢 shipped | #11, PR #75 |
| LOT-006 | Plugin configuration: `config.d.ts`, validated reader, `templates/app-config.example.yaml` | 🟢 shipped | #12, PR #56 |
| LOT-007 | Apigee Management API client: read-only, ADC, rate-limited, tested on recorded fixtures | 🟢 shipped | #14, PR #86 |
| LOT-008 | Snapshot store and scheduled inventory collector | 🟢 shipped | #15, PR #145 |
| LOT-009 | Spaces resolver (pure) | 🟢 shipped | #16, PR #83 |
| LOT-010 | Matrix builder (pure) | 🟢 shipped | #17, PR #82 |
| LOT-011 | Backend plugin: wiring and REST API (spaces, matrix, proxy detail, status) | 🟢 shipped | #20, PR #150 |
| LOT-012 | Demo mode: fixture-backed client and local dev entry, no GCP needed | 🟠 in review | #21 |
| LOT-013 | Frontend scaffold: plugin, API client, both frontend systems | 🟢 shipped | #22, PR #152 |
| LOT-014 | Space tab: cross-environment matrix | 🟢 shipped | #23, PR #152 |
| LOT-015 | Entity card and action links (console, owner) | 🟠 in review | #24 |
| LOT-016 | Catalog module: optional EntityProvider (System per Space, Resource per proxy) | 🟠 in review | #25 |
| LOT-017 | Desired-state loader, with staleness | 🟢 shipped | #26, PR #155 |
| LOT-018 | Drift engine (pure) | 🟢 shipped | #27, PR #84 |
| LOT-019 | Drift in the backend: scheduled evaluation, storage, API | 🟢 shipped | #28, PR #157 |
| LOT-020 | Drift UI: deviations first, red badges, counts, detail panel, IaC source link, card summary | 🟢 shipped | #29, PR #160 |
| LOT-021 | Apigee Analytics client (`stats` API): windows, pagination, quota | 🟢 shipped | #32, PR #173 |
| LOT-022 | Dormancy engine (pure): windows, rules, exceptions | 🟢 shipped | #33, PR #176 |
| LOT-023 | Usage in the backend: scheduled collection, last-seen persistence, API | 🟡 in review | #34, PR #177 |
| LOT-024 | Dormancy UI: usage badges, clean-up candidates view, CSV export, card summary | 🟡 in review | #35 |
| LOT-025 | Contract validation CLI for adopters' CI | 🔴 blocked | #36 |
| LOT-026 | GitHub Actions templates: `sync-spaces.yml`, `export-iac-state.yml` | 🔴 blocked | #37 |
| LOT-027 | `docs/iam-permissions.md`: identities and minimal permissions of the reference deployment, checked against the client | 🟢 shipped | #39, PR #163 |
| LOT-028 | `HOW_TO_INTEGRATE.md` and agent entry files: hardening and dry run | 🔴 blocked | #40 |
| LOT-029 | Release tooling: Changesets, release workflow, npm trusted publishing | 🔴 blocked | #41 |
| LOT-030 | Install smoke test in a fresh Backstage app | 🔴 blocked | #42 |
| LOT-031 | Documentation site (optional) | 🔴 blocked | #43 |
| LOT-032 | Release 0.1.0 | 🔴 blocked | #44 |
| LOT-033 | Spaces file loader (file, URL) and shared document source | 🟢 shipped | #18, PR #144 |
| LOT-034 | Annotation source: Spaces and proxy links read from the catalog | 🟢 shipped | #19, PR #147 |
| LOT-035 | Worked IaC adapters: Terraform and Pulumi examples to `desired-state.json` | 🔴 blocked | #38 |
| LOT-036 | Genericity guard in CI: no company-specific value in the repository | 🟢 shipped | #13, PR #46 |
| LOT-037 | Refresh now: trigger endpoint authenticated by short-lived federated tokens (backend) | 🟠 in review | #30 |
| LOT-038 | Refresh now: button in the Space tab (frontend) | 🟠 in review | #31 |
| LOT-039 | GitLab CI templates and refresh now from GitLab OIDC tokens | 🔴 blocked | #68 |
| LOT-040 | Native Apigee Spaces as an optional grouping source and default owner | 🔴 blocked | #71 |
<!-- harness:end progress -->

States: ⚪ to do · 🔵 in progress · 🟠 in review · 🔴 blocked · 🟢 shipped (on `master`; nothing is released yet).

## Quick start

### Try it

On your own machine, with invented data and no Google account. It needs a PostgreSQL (13 or later) you already have;
either of these gives one at the usual local address, with a role `demo` that may create databases:

```bash
# a container, thrown away when it stops
docker run --rm -d -p 127.0.0.1:5432:5432 -e POSTGRES_USER=demo -e POSTGRES_PASSWORD=demo postgres:16
# or, on Debian and Ubuntu, your own server: a role of its own, nothing else of it changes
sudo apt install postgresql && sudo -u postgres psql -c "create role demo login createdb password 'demo'"
```

```bash
yarn install --immutable
yarn dev
```

Then open <http://localhost:3000/apigee-explorer>: two Spaces of a made-up organisation, their matrix, the differences
with a desired state, and proxies with and without traffic. Every screen says that the data is invented. `yarn dev`
makes a database of its own there and removes it when you stop with Ctrl-C. A demo stopped abruptly (killed, the
machine shut down) leaves a database named `apigee_explorer_demo_…`: list them with `psql -l` and remove one with
`DROP DATABASE "<name>" WITH (FORCE)`. For a PostgreSQL elsewhere or with another
user (Homebrew's is your own account, without a password):

```bash
APIGEE_EXPLORER_DEMO_DATABASE_URL=postgresql://user:password@host:port/postgres yarn dev
```

Node as below; without a `yarn` command, see the end of this section.

### Work on it

To use the plugin in a Backstage app, see [Install](#install). Nothing is published to npm.

To work on the plugin itself (Node `^24.15.0 || ^26.13.0`; Yarn is the release committed in `.yarn/releases`, so Corepack
is not required):

```bash
git clone git@github.com:gcp-backstage-plugins/backstage-apigeeX-explorer.git
# or over HTTPS: git clone https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer.git
cd backstage-apigeeX-explorer
yarn install --immutable && yarn tsc && yarn lint && yarn test && yarn build
bash scripts/local-check.sh        # the repository checks, the same as CI
```

`scripts/local-check.sh` needs no `yarn` launcher: without one, its Node step runs the committed release through `node`.

To see how the plugin will be configured, read [`templates/app-config.example.yaml`](templates/app-config.example.yaml):
every key is commented, adopter values are placeholders, technical tunables show their neutral default.

No `yarn` command on your machine (`yarn: command not found`)? `yarnPath` in `.yarnrc.yml` only selects the committed
release once a `yarn` launcher starts, it does not install one. Either use Corepack if you have it (`corepack enable`; the
`packageManager` field then picks Yarn 4) or call the committed release directly with Node, in place of
`yarn` in the commands above:

```bash
node .yarn/releases/yarn-4.13.0.cjs install --immutable
```

## Source map

What is in the repository today (the plan is [docs/LOTS.md](docs/LOTS.md)).

<!-- readme:begin sitemap -->
```text
README.md           — this page
AGENTS.md           — rules for coding agents, including those integrating the plugin
HOW_TO_INTEGRATE.md — the adopter playbook, for humans and agents: inspect, configure, wire, verify, report upstream
CLAUDE.md           — entry point for Claude Code: imports AGENTS.md and the Belayline essentials
CONTRIBUTING.md     — how to contribute: issue, branch, checks, draft PR, review
CODE_OF_CONDUCT.md  — participation rules
SECURITY.md         — how to report a vulnerability privately
docs/               — plan (LOTS.md), ADRs, operator decisions, first use case, diagrams
fixtures/           — synthetic Apigee responses for tests, see its README
plugins/            — the four packages: apigee-explorer (frontend), apigee-explorer-backend, apigee-explorer-common (contracts and pure engines), catalog-backend-module-apigee-explorer
schemas/            — JSON Schemas (draft 2020-12) of spaces.json and the desired state, generated from Zod, with examples
templates/          — adopter kit: app-config example, CI jobs
LICENSE             — Apache-2.0
NOTICE              — attribution notice
backstage.json      — the Backstage release the workspace is pinned to
package.json        — yarn workspace root and its scripts
tsconfig.json       — shared TypeScript configuration
yarn.lock           — pinned dependency tree
scripts/            — local-check.sh (the CI replay), genericity guard, generated-file and import-boundary checks
.github/            — CI and harness workflows, issue and PR templates, labels, repository settings
.harness/           — vendored Belayline harness (do not edit)
.claude/            — agents and skills of the harness for Claude Code
```
<!-- readme:end sitemap -->

## Part of the suite

This plugin belongs to the GCP plugin suite for Backstage, published by the GitHub organization
[`gcp-backstage-plugins`](https://github.com/gcp-backstage-plugins); the shared conventions are in the suite contract
(see [AGENTS.md](AGENTS.md)). The sibling repositories, all under `gcp-backstage-plugins`:

| Repository | What it is |
|---|---|
| [backstage-gcp-core](https://github.com/gcp-backstage-plugins/backstage-gcp-core) | gcp-core: shared foundation, suite contract and conventions |
| [backstage-gca-license-manager](https://github.com/gcp-backstage-plugins/backstage-gca-license-manager) | GCA license manager |
| [backstage-looker-core-admin](https://github.com/gcp-backstage-plugins/backstage-looker-core-admin) | Looker Core admin |
| [backstage-gcp-spend-protection](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection) | Spend protection |
| [backstage-gcp-api-allowlist](https://github.com/gcp-backstage-plugins/backstage-gcp-api-allowlist) | API allowlist |

## For coding agents

If you are an agent in **your company's** Backstage repository, read [AGENTS.md](AGENTS.md) and follow
[HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md): inspect the infrastructure, produce `spaces.json`, generate the CI
jobs from the templates, grant read-only IAM, configure Backstage, verify, then report upstream. Ask the operator when a step says so. If you change this plugin
in a fork, open a "Fork change" issue here: the rule is in [AGENTS.md](AGENTS.md) › Working in a fork. If you work
**in this repository**, [CONTRIBUTING.md](CONTRIBUTING.md) and the lots of [docs/LOTS.md](docs/LOTS.md) apply, with
the [Belayline](https://github.com/francoisgn/belayline-agentic-harness) method vendored in `.harness/`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): an issue first, a branch, `bash scripts/local-check.sh`, a draft PR and a
review by a model or person other than the author. Architecture decisions are recorded in
[docs/adr/README.md](docs/adr/README.md). Security flaws go through [SECURITY.md](SECURITY.md), never a public issue.
Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE); see [NOTICE](NOTICE). The vendored harness in `.harness/` keeps its own MIT licence
([.harness/LICENSE](.harness/LICENSE)).
