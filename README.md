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
> Pre-alpha, empty scaffold, no feature yet. See [Progress](#progress).

**TL;DR**: on a large Apigee X platform nobody can answer "what is deployed where, does it match the code, and is it
still used?" without scripts and spreadsheets. This plugin answers it inside Backstage: proxies grouped into
**Spaces**, a matrix across environments, **drift** against the desired state your IaC pipeline exports, **dormant
endpoints** found from Apigee Analytics, and links to the right action. The repository is also **agent-ready**: a
coding agent in your company can integrate it by following [HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md). Status:
**pre-alpha, empty scaffold, no feature yet** (see [Progress](#progress)).

## What it changes, concretely

| Without it | With it |
|---|---|
| Apigee proxies are listed per organization and environment in the Cloud console | A **Spaces** view groups them the way your teams think (`schemas/spaces.schema.json`) |
| Comparing `dev`, `test` and `prod` means opening each environment | One **cross-environment matrix**: which revision of which proxy runs where |
| Nobody knows if production still matches the Terraform or Apigeecli state | **IaC drift**: the real platform against a desired state exported by your CI (`schemas/desired-state.schema.json`) |
| Dead or dormant endpoints stay for years, nobody dares to remove them | **Dormant endpoints** from Apigee Analytics, with configurable rules and per-endpoint exceptions |
| Finding the right console page or pipeline to act is tribal knowledge | **Action links** from each row to where the change is made |
| Integrating a plugin is a week of reading and trial and error | **Agent-ready integration**: a playbook, schemas and CI templates that an agent in your company follows |

## How it works

![Planned architecture (target of 0.1.0, not shipped yet), left to right: Apigee X, the source of truth (Management API and Analytics stats), read by the scheduled collectors of the backend plugin, stored in the Backstage database, evaluated by the pure engines (matrix, drift, dormancy) of the common package, shown by the frontend plugin; below, the adopter CI publishes spaces.json and desired-state.json to the backend, and the optional catalog module feeds the Software Catalog whose entity pages host the frontend](docs/diagrams/architecture.svg)

<!-- Source: docs/diagrams/architecture.json → `python3 .harness/scripts/diagrams-render.py` → .excalidraw (scene,
     editable on excalidraw.com). The .svg is Excalidraw's own export of that scene (Excalifont embedded), stamped with
     `python3 .harness/scripts/diagrams-render.py --stamp architecture`: after a change, render, export again, stamp.
     Commit the three files together. Banner and social preview: docs/assets/*.html rendered to PNG with Playwright
     (deviceScaleFactor 1, 1280×320 and 1280×640). -->

## Progress

<!-- Kept up to date by `/readme-update` at the end of each lot: one line per lot, state re-read from the issues. -->
<!-- harness:begin progress -->
| Lot | Scope | State | Issue / PR |
|---|---|---|---|
| LOT-001 | Monorepo scaffold: yarn workspace and four empty packages | 🔴 blocked | #7 |
| LOT-002 | CI: activate the Node job (install, tsc, lint, test, build, generated-file checks) | 🔴 blocked | #8 |
| LOT-003 | Dependency and CVE automation: Dependabot rules, weekly Trivy coverage, monthly `versions:bump` | 🔵 in progress | #9, PR #57 |
| LOT-004 | Contracts: `spaces` and `desired-state` schemas (Zod → JSON Schema), examples, conformance tests | 🔴 blocked | #10 |
| LOT-005 | Domain model and synthetic Apigee organisation fixtures | 🔴 blocked | #11 |
| LOT-006 | Plugin configuration: `config.d.ts`, validated reader, `templates/app-config.example.yaml` | 🟠 in review | #12 |
| LOT-007 | Apigee Management API client: read-only, ADC, rate-limited, tested on recorded fixtures | 🔴 blocked | #14 |
| LOT-008 | Snapshot store and scheduled inventory collector | 🔴 blocked | #15 |
| LOT-009 | Spaces resolver (pure) | 🔴 blocked | #16 |
| LOT-010 | Matrix builder (pure) | 🔴 blocked | #17 |
| LOT-011 | Backend plugin: wiring and REST API (spaces, matrix, proxy detail, status) | 🔴 blocked | #20 |
| LOT-012 | Demo mode: fixture-backed client and local dev entry, no GCP needed | 🔴 blocked | #21 |
| LOT-013 | Frontend scaffold: plugin, API client, both frontend systems | 🔴 blocked | #22 |
| LOT-014 | Space tab: cross-environment matrix | 🔴 blocked | #23 |
| LOT-015 | Entity card and action links (console, owner) | 🔴 blocked | #24 |
| LOT-016 | Catalog module: optional EntityProvider (System per Space, Resource per proxy) | 🔴 blocked | #25 |
| LOT-017 | Desired-state loader, with staleness | 🔴 blocked | #26 |
| LOT-018 | Drift engine (pure) | 🔴 blocked | #27 |
| LOT-019 | Drift in the backend: scheduled evaluation, storage, API | 🔴 blocked | #28 |
| LOT-020 | Drift UI: deviations first, red badges, counts, detail panel, IaC source link, card summary | 🔴 blocked | #29 |
| LOT-021 | Apigee Analytics client (`stats` API): windows, pagination, quota | 🔴 blocked | #32 |
| LOT-022 | Dormancy engine (pure): windows, rules, exceptions | 🔴 blocked | #33 |
| LOT-023 | Usage in the backend: scheduled collection, last-seen persistence, API | 🔴 blocked | #34 |
| LOT-024 | Dormancy UI: usage badges, clean-up candidates view, CSV export, card summary | 🔴 blocked | #35 |
| LOT-025 | Contract validation CLI for adopters' CI | 🔴 blocked | #36 |
| LOT-026 | GitHub Actions templates: `sync-spaces.yml`, `export-iac-state.yml` | 🔴 blocked | #37 |
| LOT-027 | `docs/iam-permissions.md`: identities and minimal permissions of the reference deployment, checked against the client | 🔴 blocked | #39 |
| LOT-028 | `HOW_TO_INTEGRATE.md` and agent entry files: hardening and dry run | 🔴 blocked | #40 |
| LOT-029 | Release tooling: Changesets, release workflow, npm trusted publishing | 🔴 blocked | #41 |
| LOT-030 | Install smoke test in a fresh Backstage app | 🔴 blocked | #42 |
| LOT-031 | Documentation site (optional) | 🔴 blocked | #43 |
| LOT-032 | Release 0.1.0 | 🔴 blocked | #44 |
| LOT-033 | Spaces file loader (file, URL) and shared document source | 🔴 blocked | #18 |
| LOT-034 | Annotation source: Spaces and proxy links read from the catalog | 🔴 blocked | #19 |
| LOT-035 | Worked IaC adapters: Terraform and Pulumi examples to `desired-state.json` | 🔴 blocked | #38 |
| LOT-036 | Genericity guard in CI: no company-specific value in the repository | ⚪ to do | #13 |
| LOT-037 | Refresh now: trigger endpoint authenticated by short-lived federated tokens (backend) | 🔴 blocked | #30 |
| LOT-038 | Refresh now: button in the Space tab (frontend) | 🔴 blocked | #31 |
| LOT-039 | GitLab CI templates and refresh now from GitLab OIDC tokens | 🔴 blocked | #68 |
| LOT-040 | Native Apigee Spaces as an optional grouping source and default owner | 🔴 blocked | #71 |
<!-- harness:end progress -->

States: ⚪ to do · 🔵 in progress · 🟠 in review · 🔴 blocked · 🟢 shipped.

## Quick start

**Not yet released.** There is nothing to install in a Backstage app: the four packages exist but are empty, and
nothing is published to npm. When the first feature lot ships, the exact commands will appear here and in
[HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md).

What you can do today (Node `^24.15.0 || ^26.13.0`; Yarn is the release committed in `.yarn/releases`, so Corepack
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
