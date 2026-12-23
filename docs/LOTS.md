# Lot plan

The plan: scope, dependencies, model tier and priority of each lot. One lot = one PR. This file changes only when
the plan changes (new lot, dependency, routing), **never to record progress**: progress lives in the issues and in
the README progress block (`.harness/docs/METHODOLOGY.md` §5). Decisions behind the plan: [`docs/adr/`](adr/README.md).

**Reading the table.** Difficulty is the model tier of the author (`.harness/docs/ORCHESTRATION.md` §2):
`trivial` fast · `easy` solid · `medium` strong · `hard` frontier; the reviewer is always another model, one tier up
(`medium` → frontier, else strong in a fresh session). ★ marks the critical path. Issue numbers are added when the
issues are created.

No lot is `difficulty: hard`: the structural decisions were taken in the ADRs, and the two riskiest pieces (drift
and dormancy rules) are isolated as pure, table-tested engines (LOT-018, LOT-022).

## Milestones

| Milestone | Outcome | Lots |
|---|---|---|
| **M0 Foundations** | A green, empty workspace; the public contracts; the fixtures every test uses | LOT-001 … LOT-006, LOT-036 (7) |
| **M1 Read-only explorer MVP** | Spaces and the cross-environment matrix in Backstage, on real data or in demo mode | LOT-007 … LOT-016, LOT-033 … LOT-034 (12) |
| **M2 IaC drift** | Every deviation between the IaC and Apigee shown first, attribute by attribute; refresh on demand | LOT-017 … LOT-020, LOT-037 … LOT-038 (6) |
| **M3 Dormancy** | Usage per proxy, dead/dormant verdicts by configurable rules, clean-up candidates | LOT-021 … LOT-024 (4) |
| **M4 Agent-ready integration kit** | An agent can integrate the plugin in an unknown company from the repository alone | LOT-025 … LOT-028, LOT-035, LOT-039 (6); LOT-039 does not gate 0.1.0 |
| **M5 Release 0.1.0** | Four packages published on npm with provenance, install verified in a fresh app | LOT-029 … LOT-032 (4) |
| **M6 After 0.1.0** | Optional extensions that came out of the first use case (2026-11-30); none gates the release | LOT-040 (1) |

## Dependency graph

Critical path (★), each arrow is "must be merged before" (LOT-036, the genericity guard, has no dependency and
gates LOT-005 and LOT-006; not drawn):

```text
LOT-001 ─► LOT-005 ─► LOT-007 ─► LOT-008 ──────────────┐
   │                                                   │
   ├─► LOT-004 ─┬─► LOT-009 ─► LOT-034 ────────────────┼─► LOT-011 ─► LOT-013 ─► LOT-012 ─► LOT-014 ─┬─► LOT-020 ─┐
   │            ├─► LOT-033 (+ LOT-006) ───────────────┘     │ │         │                         ├─► LOT-024 ─┤
   │            │      └─► LOT-017 ─► LOT-019, LOT-037 ◄─────┘ │         │                         └─► LOT-038 ─┤
   │            ├─► LOT-018 ─► LOT-019 ─► LOT-020              │         └─► LOT-015 ─► LOT-020, LOT-024        │
   │            └─► LOT-025 ─► LOT-026, LOT-035 ─► LOT-028     └─► LOT-016 ─► LOT-028, LOT-030                  ├─► LOT-032
   ├─► LOT-002 ─► LOT-029 ──────────────────────────────────────────────────────────────────────────────────────┤
   └─► LOT-003 ─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Full graph by layer (a lot can start when every lot on its right is merged; lots of one layer are parallel):

```text
Layer 0
  LOT-001★ ◄── DEC-5
  LOT-036  ◄── (none)
Layer 1
  LOT-002  ◄── LOT-001
  LOT-003  ◄── LOT-001
  LOT-004★ ◄── LOT-001
  LOT-005★ ◄── LOT-001, LOT-036
  LOT-006  ◄── LOT-001, LOT-036
Layer 2
  LOT-007★ ◄── LOT-005
  LOT-009  ◄── LOT-004, LOT-005
  LOT-010  ◄── LOT-005
  LOT-018★ ◄── LOT-004, LOT-005
  LOT-022★ ◄── LOT-004, LOT-005, LOT-006, DEC-2
  LOT-025  ◄── LOT-004
  LOT-029  ◄── LOT-002, DEC-1
  LOT-033★ ◄── LOT-004, LOT-006
Layer 3
  LOT-008★ ◄── LOT-006, LOT-007
  LOT-017  ◄── LOT-004, LOT-006, LOT-033
  LOT-021  ◄── LOT-007, DEC-2
  LOT-034★ ◄── LOT-006, LOT-009
  LOT-035  ◄── LOT-025
  LOT-040  ◄── LOT-007, LOT-009   (scheduled after M1, not part of 0.1.0)
Layer 4
  LOT-011★ ◄── LOT-008, LOT-009, LOT-010, LOT-033, LOT-034
  LOT-027  ◄── LOT-007, LOT-021
Layer 5
  LOT-013★ ◄── LOT-011
  LOT-016  ◄── LOT-011, LOT-033, DEC-4
  LOT-019  ◄── LOT-011, LOT-017, LOT-018
  LOT-037  ◄── LOT-008, LOT-011, LOT-017, LOT-033
Layer 6
  LOT-012  ◄── LOT-011, LOT-013, LOT-033
  LOT-015  ◄── LOT-013
  LOT-023  ◄── LOT-011, LOT-021, LOT-022, LOT-033, LOT-037
  LOT-026  ◄── LOT-025, LOT-037
Layer 7
  LOT-014★ ◄── LOT-012, LOT-013
  LOT-028★ ◄── LOT-006, LOT-012, LOT-016, LOT-026, LOT-027, LOT-035, LOT-037
  LOT-039  ◄── LOT-025, LOT-026, LOT-027, LOT-037   (not a dependency of LOT-032)
Layer 8
  LOT-020  ◄── LOT-014, LOT-015, LOT-019
  LOT-024  ◄── LOT-014, LOT-015, LOT-023
  LOT-030  ◄── LOT-012, LOT-014, LOT-016
  LOT-031  ◄── LOT-028
  LOT-038  ◄── LOT-014, LOT-037
Layer 9
  LOT-032  ◄── LOT-003, LOT-015, LOT-020, LOT-024, LOT-028, LOT-029, LOT-030, LOT-038
```

`DEC-n` are operator decisions tracked as `status: needs-decision` issues (see the end of this file); a lot that
lists one does not start before the answer is recorded in `docs/DECISIONS.md` or the ADR is accepted.

Rules kept by this graph: pure logic (`-common`: contracts, resolver, matrix, drift, dormancy) never depends on a
backend or UI lot; UI lots depend on the API lot that feeds them; documentation lots come after what they describe.

## Summary

| Lot | Title | Milestone | Area | Type | Priority | Difficulty (author → reviewer) | Depends on | Issue |
|---|---|---|---|---|---|---|---|---|
| LOT-001 ★ | Monorepo scaffold: yarn workspace and four empty packages | M0 | ci | chore | high | easy (solid → strong) | DEC-5 | #… |
| LOT-002 | CI: activate the Node job (install, tsc, lint, test, build, generated-file checks) | M0 | ci | chore | high | easy (solid → strong) | LOT-001 | #… |
| LOT-003 | Dependency and CVE automation: Dependabot rules, weekly Trivy coverage, monthly `versions:bump` | M0 | ci | chore | medium | easy (solid → strong) | LOT-001 | #… |
| LOT-004 ★ | Contracts: `spaces` and `desired-state` schemas (Zod → JSON Schema), examples, conformance tests | M0 | schemas | feature | high | medium (strong → frontier) | LOT-001 | #… |
| LOT-005 ★ | Domain model and synthetic Apigee organisation fixtures | M0 | backend | feature | high | easy (solid → strong) | LOT-001, LOT-036 | #… |
| LOT-006 | Plugin configuration: `config.d.ts`, validated reader, `templates/app-config.example.yaml` | M0 | backend, templates | feature | high | easy (solid → strong) | LOT-001, LOT-036 | #… |
| LOT-036 | Genericity guard in CI: no company-specific value in the repository | M0 | ci | chore | high | medium (strong → frontier) | — | #… |
| LOT-007 ★ | Apigee Management API client: read-only, ADC, rate-limited, tested on recorded fixtures | M1 | backend | feature | high | medium (strong → frontier) | LOT-005 | #… |
| LOT-008 ★ | Snapshot store and scheduled inventory collector | M1 | backend | feature | high | medium (strong → frontier) | LOT-006, LOT-007 | #… |
| LOT-009 | Spaces resolver (pure) | M1 | schemas | feature | high | easy (solid → strong) | LOT-004, LOT-005 | #… |
| LOT-010 | Matrix builder (pure) | M1 | schemas | feature | high | easy (solid → strong) | LOT-005 | #… |
| LOT-033 ★ | Spaces file loader (file, URL) and shared document source | M1 | backend | feature | high | medium (strong → frontier) | LOT-004, LOT-006 | #… |
| LOT-034 ★ | Annotation source: Spaces and proxy links read from the catalog | M1 | backend | feature | high | medium (strong → frontier) | LOT-006, LOT-009 | #… |
| LOT-011 ★ | Backend plugin: wiring and REST API (spaces, matrix, proxy detail, status) | M1 | backend | feature | high | medium (strong → frontier) | LOT-008, LOT-009, LOT-010, LOT-033, LOT-034 | #… |
| LOT-012 | Demo mode: fixture-backed client and local dev entry, no GCP needed | M1 | backend, frontend | feature | high | easy (solid → strong) | LOT-011, LOT-013, LOT-033 | #… |
| LOT-013 ★ | Frontend scaffold: plugin, API client, both frontend systems | M1 | frontend | feature | high | easy (solid → strong) | LOT-011 | #… |
| LOT-014 ★ | Space tab: cross-environment matrix | M1 | frontend | feature | high | easy (solid → strong) | LOT-012, LOT-013 | #… |
| LOT-015 | Entity card and action links (console, owner) | M1 | frontend | feature | medium | medium (strong → frontier) | LOT-013 | #… |
| LOT-016 | Catalog module: optional EntityProvider (System per Space, Resource per proxy) | M1 | backend | feature | medium | medium (strong → frontier) | LOT-011, LOT-033, DEC-4 | #… |
| LOT-017 | Desired-state loader, with staleness | M2 | backend | feature | high | medium (strong → frontier) | LOT-004, LOT-006, LOT-033 | #… |
| LOT-018 ★ | Drift engine (pure) | M2 | schemas | feature | high | medium (strong → frontier) | LOT-004, LOT-005 | #… |
| LOT-019 | Drift in the backend: scheduled evaluation, storage, API | M2 | backend | feature | high | easy (solid → strong) | LOT-011, LOT-017, LOT-018 | #… |
| LOT-020 | Drift UI: deviations first, red badges, counts, detail panel, IaC source link, card summary | M2 | frontend | feature | medium | easy (solid → strong) | LOT-014, LOT-015, LOT-019 | #… |
| LOT-037 | Refresh now: trigger endpoint authenticated by short-lived federated tokens (backend) | M2 | backend | feature | high | medium (strong → frontier) | LOT-008, LOT-011, LOT-017, LOT-033 | #… |
| LOT-038 | Refresh now: button in the Space tab (frontend) | M2 | frontend | feature | medium | easy (solid → strong) | LOT-014, LOT-037 | #… |
| LOT-021 | Apigee Analytics client (`stats` API): windows, pagination, quota | M3 | backend | feature | high | medium (strong → frontier) | LOT-007, DEC-2 | #… |
| LOT-022 ★ | Dormancy engine (pure): windows, rules, exceptions | M3 | schemas | feature | high | medium (strong → frontier) | LOT-004, LOT-005, LOT-006, DEC-2 | #… |
| LOT-023 | Usage in the backend: scheduled collection, last-seen persistence, API | M3 | backend | feature | high | medium (strong → frontier) | LOT-011, LOT-021, LOT-022, LOT-033, LOT-037 | #… |
| LOT-024 | Dormancy UI: usage badges, clean-up candidates view, CSV export, card summary | M3 | frontend | feature | medium | easy (solid → strong) | LOT-014, LOT-015, LOT-023 | #… |
| LOT-025 | Contract validation CLI for adopters' CI | M4 | schemas, templates | feature | high | easy (solid → strong) | LOT-004 | #… |
| LOT-026 | GitHub Actions templates: `sync-spaces.yml`, `export-iac-state.yml` | M4 | templates | feature | high | medium (strong → frontier) | LOT-025, LOT-037 | #… |
| LOT-035 | Worked IaC adapters: Terraform and Pulumi examples to `desired-state.json` | M4 | templates | feature | medium | easy (solid → strong) | LOT-025 | #… |
| LOT-027 | `docs/iam-permissions.md`: identities and minimal permissions of the reference deployment, checked against the client | M4 | docs, backend | docs | high | medium (strong → frontier) | LOT-007, LOT-021 | #… |
| LOT-039 | GitLab CI templates and refresh now from GitLab OIDC tokens | M4 | templates, backend | feature | high | medium (strong → frontier) | LOT-025, LOT-026, LOT-027, LOT-037 | #68 |
| LOT-028 ★ | `HOW_TO_INTEGRATE.md` and agent entry files: hardening and dry run | M4 | docs | docs | high | medium (strong → frontier) | LOT-006, LOT-012, LOT-016, LOT-026, LOT-027, LOT-035, LOT-037 | #… |
| LOT-029 | Release tooling: Changesets, release workflow, npm trusted publishing | M5 | ci | chore | medium | medium (strong → frontier) | LOT-002, DEC-1 | #… |
| LOT-030 | Install smoke test in a fresh Backstage app | M5 | ci | chore | high | medium (strong → frontier) | LOT-012, LOT-014, LOT-016 | #… |
| LOT-031 | Documentation site (optional) | M5 | docs | docs | low | easy (solid → strong) | LOT-028 | #… |
| LOT-032 | Release 0.1.0 | M5 | docs, ci | chore | medium | easy (solid → strong) | LOT-003, LOT-015, LOT-020, LOT-024, LOT-028, LOT-029, LOT-030, LOT-038 | #… |
| LOT-040 | Native Apigee Spaces as an optional grouping source and default owner | M6 | backend | feature | low | medium (strong → frontier) | LOT-007, LOT-009 | #71 |

## M0 Foundations

### LOT-001: Monorepo scaffold: yarn workspace and four empty packages ★

- **Labels:** `type: chore` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: ci`
- **Depends on:** DEC-5  ·  **Unblocks:** LOT-002, LOT-003, LOT-004, LOT-005, LOT-006
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** Yarn 4 workspace built with the Backstage CLI; the four packages of ADR 0001 with their role, `pluginId`, `pluginPackages`, a default export and one passing smoke test each; import-boundary lint rule; root scripts `tsc`, `lint`, `test`, `build`.
- **Touches:** `package.json`, `backstage.json`, `.yarnrc.yml`, `tsconfig.json`, `.eslintrc.js`, `plugins/apigee-explorer`, `plugins/apigee-explorer-backend`, `plugins/apigee-explorer-common`, `plugins/catalog-backend-module-apigee-explorer`, `CLAUDE.md` (Build and tests)
- **Definition of done:**
  - Given a fresh clone, when `yarn install --immutable && yarn tsc && yarn lint && yarn test && yarn build` run, then all exit 0.
  - Given each package's `package.json`, then `backstage.role` is the role of ADR 0001, `backstage.pluginId` is `apigee-explorer` (`catalog` for the module) and `pluginPackages` lists the plugin's packages.
  - Given the backend package, when a test starts it with `startTestBackend`, then the plugin registers under id `apigee-explorer` and `GET /health` answers 200.
  - Given a file in the frontend package importing the backend package, when `yarn lint` runs, then it fails.
  - `CLAUDE.md` section "Build and tests" gives the exact commands.
  - `backstage.json` pins the Backstage release; README badge reads it.
  - Whether `@backstage/*` are `dependencies` or `peerDependencies` in the generated packages is recorded as an amendment to ADR 0006.
- **Out of scope:** Any feature code; the CI workflow itself (LOT-002); publishing configuration (LOT-029).

### LOT-002: CI: activate the Node job (install, tsc, lint, test, build, generated-file checks)

- **Labels:** `type: chore` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: ci`
- **Depends on:** LOT-001  ·  **Unblocks:** LOT-029
- **ADR:** [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** Turn the dormant `node` job into the real one: immutable install with cache, `tsc`, `lint`, `test` with coverage, `build`, and a slot for generated-file checks (`schemas:check`, API reports). `scripts/local-check.sh` replays the same steps.
- **Touches:** `.github/workflows/ci.yml`, `scripts/local-check.sh`
- **Definition of done:**
  - Given a ready PR with a type error and a lint error, when CI runs, then both are reported in the same run.
  - Given the same commit, when `scripts/local-check.sh` runs in full mode locally, then it runs the same steps and prints OK / FAILED / INCOMPLETE.
  - Given the workflow file, then every action is pinned by full SHA and the job has a timeout and `contents: read` only.
  - `actionlint` and `zizmor` green.
  - CONTRIBUTING lists the checks.
  - Once TypeScript code is on `master`, confirm in Security → Code scanning that the CodeQL default setup (enabled by the operator) analyses JavaScript/TypeScript, and say so in the end comment (if it does not, open an issue; do not change repository settings).
- **Out of scope:** Release workflow (LOT-029); audit and upgrade workflows (LOT-003).

### LOT-003: Dependency and CVE automation: Dependabot rules, weekly Trivy coverage, monthly `versions:bump`

- **Labels:** `type: chore` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: ci`
- **Depends on:** LOT-001  ·  **Unblocks:** LOT-032
- **ADR:** [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** Implement ADR 0006: check that the Dependabot configuration behaves as written once a lockfile exists, check that the weekly Trivy scan of `harness.yml` (the regular CVE check) covers `yarn.lock` including `@backstage/*`, add `yarn npm audit` to the full mode of `scripts/local-check.sh`, and add the monthly workflow that runs `backstage-cli versions:bump` and opens a draft PR.
- **Touches:** `.github/dependabot.yml`, `.github/workflows/backstage-bump.yml`, `.github/workflows/harness.yml` (only if the scan misses `yarn.lock`), `scripts/local-check.sh`, `SECURITY.md`
- **Definition of done:**
  - Given a lockfile with a known high-severity advisory in an `@backstage/*` transitive dependency (fixture or a temporary branch), when the weekly security job runs, then the advisory is reported.
  - Given the Dependabot file and a lockfile, then `@backstage/*` and `@backstage-community/*` receive no version-update PR and other npm minor/patch updates are grouped.
  - Given a manual dispatch of the bump workflow where a newer Backstage release exists, then a draft PR is opened from a `chore/` branch with `backstage.json` updated.
  - Given `scripts/local-check.sh` in full mode, then it runs `yarn npm audit --all --recursive --environment production` and reports its result.
  - Workflows pinned by SHA, least permissions, timeouts.
  - `SECURITY.md` says where CVEs of dependencies surface and how they are fixed.
- **Out of scope:** Renovate; automatic merge of upgrade PRs; a second scheduled audit workflow (the harness Trivy job is the regular check).

### LOT-004: Contracts: `spaces` and `desired-state` schemas (Zod → JSON Schema), examples, conformance tests ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: schemas`
- **Depends on:** LOT-001  ·  **Unblocks:** LOT-009, LOT-033, LOT-017, LOT-018, LOT-022, LOT-025
- **ADR:** [0002](adr/0002-contracts-first-schemas.md), [0004](adr/0004-drift-and-dormancy-engine.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** The two public contracts, authored in Zod, generated to JSON Schema draft 2020-12 and committed; `schemaVersion` handling; cross-field refinements; valid and invalid examples; `schemas:generate` / `schemas:check`; a tolerant reader (`parseSpaces`, `parseDesiredState`) returning typed data or a list of located errors.
- **Touches:** `plugins/apigee-explorer-common/src/contracts/`, `schemas/spaces.schema.json`, `schemas/desired-state.schema.json`, `schemas/examples/`, `schemas/README.md`
- **Definition of done:**
  - Given every file in `schemas/examples/valid/`, when validated with the Zod schema and with an independent JSON Schema validator against the committed schema, then both accept it.
  - Given every file in `schemas/examples/invalid/schema/` (one per structural rule), then both validators reject it, and the Zod error names the expected path.
  - Given every file in `schemas/examples/invalid/semantic/` (one per cross-field rule of ADR 0002 §7: duplicate Space id, environment listed twice), then the JSON Schema validator accepts it and the Zod reader rejects it with both paths; `schemas/README.md` lists these rules as "not expressible in JSON Schema, enforced by the CLI".
  - Given a document where one proxy is named in two Spaces, then the reader accepts it (the conflict is the resolver's to report).
  - Given a change to a Zod contract without regenerating, when `yarn schemas:check` runs, then it exits 1 and prints the diff.
  - Given a document with `schemaVersion` `1.9` and an unknown optional property, when the reader parses it, then it succeeds with a warning; with `2.0` it fails with the supported-versions message.
  - Given each generated schema, then it has `$schema` (2020-12), `$id` containing `/v1/`, `title`, and a `description` on every property.
  - Given the generated `desired-state` schema, then it contains exactly the compared attributes enumerated in ADR 0004 §5 (a test lists the schema's leaf properties against the table shared with the drift engine), each with a description saying it is compared by exact match; `coverage` is described as informational.
  - Given the generated `desired-state` schema, then `required` holds only the identity fields (header, organisation, environment names, resource identities); every other attribute and every array is optional (ADR 0002 §8, amended 2026-11-30).
  - Given `schemas/examples/valid/`, then it holds one minimal valid example (core set only) and one full valid example; `schemas/examples/invalid/schema/` holds one invalid example per missing identity field.
  - `schemas/README.md` explains each field with the example.
  - `yarn schemas:check` registered as the root script `check:generated:schemas`, so that `yarn check:generated` (CI `node` job and `local-check.sh`, LOT-002) runs it; no second step in CI.
  - Zod version pinned and recorded in ADR 0002 (dated amendment).
  - Mapping of each contract attribute to its Apigee API field recorded with its reference URL (target server and flow hook fields).
- **Out of scope:** The validation CLI (LOT-025); loading the files from disk or URL (LOT-009 input, LOT-017); the `app-config` schema (LOT-006).

### LOT-005: Domain model and synthetic Apigee organisation fixtures ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: backend`
- **Depends on:** LOT-001, LOT-036  ·  **Unblocks:** LOT-007, LOT-009, LOT-010, LOT-018, LOT-022
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0004](adr/0004-drift-and-dormancy-engine.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** Normalised types (`ObservedSnapshot`, `Deployment`, `ProxyRevisionInfo`, `EnvironmentResources`, `UsageSeries`) and a synthetic organisation: 3 environments, about 40 proxies, shared flows, target servers (host, port, enabled, protocol, TLS flags), flow hooks, KVM names, 92 days of daily usage, as raw Management/Analytics API responses plus the expected normalised snapshot. One case per drift finding and per dormancy status.
- **Touches:** `plugins/apigee-explorer-common/src/model/`, `fixtures/apigee/`, `fixtures/README.md`
- **Definition of done:**
  - Given `fixtures/apigee/`, when the fixture self-test runs, then every raw response parses with the response schemas written from the reference pages, each cited in `fixtures/README.md`.
  - Given the dataset index, then it lists, for every drift finding kind and dormancy status of ADR 0004, at least one proxy that exhibits it.
  - Given the dates in the usage fixtures, then they are relative to a fixed `now` exported by the dataset (no dependency on the wall clock).
  - Given the fixtures, then every organisation, environment, proxy, Space, host and owner name is synthetic (`demo-org`, `env-a`, `proxy-001`, `*.example`), and the genericity guard passes on `fixtures/`.
  - ADR 0003 open question on `Deployment` and `Stats` fields answered in a dated amendment with source URLs.
  - `fixtures/README.md` documents the cast of proxies.
- **Out of scope:** The HTTP client (LOT-007); the engines.

### LOT-006: Plugin configuration: `config.d.ts`, validated reader, `templates/app-config.example.yaml`

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: backend` · `area: templates`
- **Depends on:** LOT-001, LOT-036  ·  **Unblocks:** LOT-008, LOT-033, LOT-034, LOT-017, LOT-022, LOT-028
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0004](adr/0004-drift-and-dormancy-engine.md), [0005](adr/0005-entity-model-and-annotations.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** The `apigeeExplorer` configuration root (the only one): organisations and ordered environments, sources (`spaces`, `desiredState`), allowed fetch hosts, schedules, rate limits, API base URL, drift exclusions, refresh settings (enabled, minimum interval, allowed scopes, allowed caller subjects), dormancy windows / rules / exceptions, link URL templates, demo flag. Adopter values have no default; technical tunables have a neutral default (ADR 0007 §2). A reader that validates and returns typed config or precise errors. The example file, fully commented, placeholders only.
- **Touches:** `plugins/apigee-explorer-backend/config.d.ts`, `plugins/apigee-explorer-common/src/config/`, `templates/app-config.example.yaml`
- **Definition of done:**
  - Given `templates/app-config.example.yaml`, when loaded with the Backstage config loader and the plugin schema, then it validates and the reader returns the documented defaults.
  - Given one invalid fixture per error behaviour above, when the reader runs, then the error names the exact key.
  - Given the schema, then no value under `apigeeExplorer` has `frontend` or `secret` visibility unless listed and justified in the PR.
  - Given `templates/app-config.example.yaml`, then every adopter value in it is a placeholder accepted by the genericity guard (`<…>` token or reserved example domain), and every other value equals the technical default declared in `config.d.ts` (test compares the two).
  - Given a base file and an overlay file loaded in that order (`--config` semantics), then object keys merge and a list (`environments`, `rules`) from the overlay replaces the base list; the example file's comments say so.
  - Given no `dormancy.rules`, then the reader returns an empty rule list (nothing is classified); given no `links`, an empty map (no link rendered).
  - Every key of the example is explained in a comment.
  - README quick start points to the example.
- **Out of scope:** Reading `spaces.json` / `desired-state.json` content (LOT-004, LOT-017).

### LOT-036: Genericity guard in CI: no company-specific value in the repository

- **Labels:** `type: chore` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: ci`
- **Depends on:** none  ·  **Unblocks:** LOT-005, LOT-006
- **ADR:** [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** A check, run in CI and in `scripts/local-check.sh`, that fails on forbidden patterns outside the allowed placeholders: GCP project ids and numbers in GCP contexts, domains other than the reserved example ones and the allow-listed documentation hosts, e-mail addresses, `*.iam.gserviceaccount.com` identities not written with placeholders, literal environment names in code paths; with a reviewed allow-list file.
- **Touches:** `scripts/genericity-check.py`, `scripts/genericity-allowlist.txt`, `.github/workflows/ci.yml`, `scripts/local-check.sh`, `CONTRIBUTING.md`
- **Definition of done:**
  - Given a temporary file containing a service-account e-mail with a literal account and project (sample generated by the test, not committed in docs), when the check runs, then it exits 1 naming the rule and suggesting `<service-account-email>`; with `<service-account>@<gcp-project-id>.iam.gserviceaccount.com`, it passes.
  - Given a literal project id after `--project=`, a literal project number after `projects/`, or a literal organisation after `organizations/` in a workflow, doc or test, then the check fails; with `<gcp-project-id>`, `${{ inputs.project_id }}`, `${{ vars.GCP_PROJECT_ID }}` or `organizations/<apigee-org>`, it passes.
  - Given a URL on a host that is neither a reserved example domain nor in the documentation allow-list (official docs hosts used as sources), then the check fails.
  - Given TypeScript under `plugins/*/src` (excluding tests) comparing an environment name to a string literal, then the check fails.
  - Given the repository at the lot's head, then the check passes with an allow-list in which every entry has a reason, and the same command runs in the `check` job of `ci.yml` and in `scripts/local-check.sh`.
  - Given the check's own test suite, then each rule has a failing and a passing sample (tests seen red first).
  - CONTRIBUTING explains the rule, the placeholders and how to add an allow-list entry.
  - `actionlint` and `zizmor` green.
- **Out of scope:** Secret detection (gitleaks already does it); checking adopters' repositories.

## M1 Read-only explorer MVP

### LOT-007: Apigee Management API client: read-only, ADC, rate-limited, tested on recorded fixtures ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-005  ·  **Unblocks:** LOT-008, LOT-021, LOT-027
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** `ApigeeInventoryClient` interface and its HTTP implementation over the `GET` methods of ADR 0003 (environments, apis, revisions, deployments, shared flows, target servers with their attributes, flow hooks, KVM names), with ADC, rate limiter, retries, timeouts, and normalisation to the model of LOT-005.
- **Touches:** `plugins/apigee-explorer-backend/src/apigee/`
- **Definition of done:**
  - Given the recorded fixtures served by a local HTTP stub, when `collectInventory(org, envs)` runs, then the result equals the expected normalised snapshot of LOT-005.
  - Given the client, when the test enumerates every request it can emit, then all are `GET` on the allow-listed paths and none contains `/entries`.
  - Given a stub answering 429 twice then 200, then the call succeeds after two retries; answering 429 three times, it fails with the typed error.
  - Given a limit of N calls per minute and 3N queued calls (fake timers), then no window of one minute sees more than N requests.
  - Given logs captured during an auth failure, then no header or token value appears.
  - Given fixtures where `deployments.list` references a proxy absent from `apis.list`, then the snapshot has `coverage: partial` and lists that proxy under `unlisted`; with consistent fixtures, `coverage: complete`.
  - Given `apigeeExplorer.apigee.baseUrl` set to the local stub, then every request goes there; given it unset, the documented endpoint is used; no organisation or environment name appears in the client's source.
  - ADR 0003 open question (deployments listing) answered in a dated amendment.
  - No live GCP call in CI.
- **Out of scope:** Analytics (LOT-021); persistence (LOT-008); native Spaces.

### LOT-008: Snapshot store and scheduled inventory collector ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-006, LOT-007  ·  **Unblocks:** LOT-011, LOT-037
- **ADR:** [0003](adr/0003-apigee-data-access.md)
- **Scope:** Knex migrations and a `SnapshotStore` (latest snapshot per organisation/environment, revision-metadata cache, run log); the `inventory` task on the scheduler (global scope, configurable frequency and timeout).
- **Touches:** `plugins/apigee-explorer-backend/src/store/`, `plugins/apigee-explorer-backend/migrations/`, `plugins/apigee-explorer-backend/src/collectors/inventory.ts`
- **Definition of done:**
  - Given an empty database, when the plugin starts, then migrations create the tables on SQLite and on PostgreSQL (both in the test matrix).
  - Given a stub client, when the inventory task runs, then the snapshot is stored with `collectedAt` and a `succeeded` run-log row with the number of API calls.
  - Given a stored snapshot and a failing run, then `getLatest()` still returns the previous snapshot and `lastRun.status` is `failed`.
  - Given a database created by the first released migration, when later migrations run, then existing rows are still readable (migration test kept for every future migration).
  - Migration compatibility test in place.
  - Tables documented in `docs/` (short).
- **Out of scope:** Usage tables (LOT-023); drift tables (LOT-019).

### LOT-009: Spaces resolver (pure)

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: schemas`
- **Depends on:** LOT-004, LOT-005  ·  **Unblocks:** LOT-034, LOT-011
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** `resolveSpaces(spaces, proxyNames, annotations)`: explicit names, glob patterns, annotation source, precedence, conflicts and `unassigned`.
- **Touches:** `plugins/apigee-explorer-common/src/engine/spaces.ts`
- **Definition of done:**
  - Given the fixture organisation and example `spaces.json`, then the result equals the expected mapping (table-driven).
  - Given a proxy named in Space A and matched by a pattern of Space B, then it is in A, no conflict.
  - Given a proxy matched by patterns of A and B, then it is in `conflicts` with both ids and in neither Space.
  - Given the same inputs in a different order, then the output is identical (deterministic ordering).
  - Pure: no I/O, no clock.
- **Out of scope:** Loading files; entities (LOT-016).

### LOT-010: Matrix builder (pure)

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: schemas`
- **Depends on:** LOT-005  ·  **Unblocks:** LOT-011
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** `buildMatrix(snapshot, environments)` → rows per proxy with one cell per configured environment (deployed revision and time, or absent), revision skew indicator, per-environment resources (shared flows, target servers, KVM names); the DTO types served by the API.
- **Touches:** `plugins/apigee-explorer-common/src/engine/matrix.ts`, `plugins/apigee-explorer-common/src/api/`
- **Definition of done:**
  - Given the fixture snapshot, then the matrix equals the expected one (golden file reviewed in the PR).
  - Given a proxy deployed at revision 7 in one configured environment and revision 5 in another, then the row carries `revisionSkew: true`.
  - Given 6,000 synthetic deployments, then `buildMatrix` completes within the test's time bound (guards against quadratic code).
  - Pure: no I/O, no clock.
  - DTO types exported for backend and frontend.
- **Out of scope:** Drift and usage columns (LOT-019, LOT-023).

### LOT-033: Spaces file loader (file, URL) and shared document source ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-004, LOT-006  ·  **Unblocks:** LOT-011, LOT-012, LOT-016, LOT-017, LOT-037, LOT-023
- **ADR:** [0002](adr/0002-contracts-first-schemas.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** A `DocumentSource` that loads a JSON contract from a local path or a URL through Backstage's URL reader (so the adopter's SCM integrations and their credentials apply), validates it with LOT-004, keeps the last valid document with its fetch time and status; its first user: `spaces.json`, refreshed on a schedule.
- **Touches:** `plugins/apigee-explorer-backend/src/sources/documentSource.ts`, `plugins/apigee-explorer-backend/src/sources/spaces.ts`
- **Definition of done:**
  - Given a valid file then an invalid update, then the source still serves the first with `status: invalid-update` and the errors.
  - Given a URL on a host with no integration and not allow-listed, then the load is refused and the test's HTTP stub received no request.
  - Given a response larger than the bound (streamed stub), then reading stops at the bound and the status is `too-large`.
  - Given a local path outside the configured base directory (`../`), then it is refused.
  - Given the example `spaces.json`, when the scheduled refresh runs in a test backend, then `getSpaces()` returns the parsed document with `fetchedAt`.
  - `templates/app-config.example.yaml` shows both source forms.
  - The exact URL reader service and its integration behaviour cited from the Backstage docs in the PR.
- **Out of scope:** The desired state (LOT-017); native bucket clients (URL reader integrations only).

### LOT-034: Annotation source: Spaces and proxy links read from the catalog ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-006, LOT-009  ·  **Unblocks:** LOT-011
- **ADR:** [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** Reads from the catalog the entities carrying the `apigee.googleapis.com/` annotations (Systems with `…/space`, entities with `…/proxy-name` and `…/lifecycle-exception`) and turns them into the `annotations` input of `resolveSpaces`: annotation-only adoption works with no `spaces.json`.
- **Touches:** `plugins/apigee-explorer-backend/src/sources/catalogAnnotations.ts`
- **Definition of done:**
  - Given a test catalog with a `System` annotated `…/space: <space-id>` and two member Components annotated `…/proxy-name`, and no `spaces.json`, when the source refreshes, then `resolveSpaces` yields that Space with those proxies.
  - Given that `System` also annotated `…/proxy-name: <proxy>`, then that proxy is a member of the Space too (ADR 0005 §2).
  - Given the same catalog plus a `spaces.json` assigning one of those proxies elsewhere, then `spaces.json` wins for that proxy (ADR 0005 §1).
  - Given entities emitted by the project's own provider, then they are not used as a source.
  - Given the catalog stub failing, then the previous result is served with `stale: true`.
  - Given the request sent to the catalog stub, then it carries a filter on the annotation keys and a page size.
  - ADR 0005 amended (dated) with the catalog API used and its source URL.
- **Out of scope:** Writing annotations; emitting entities (LOT-016).

### LOT-011: Backend plugin: wiring and REST API (spaces, matrix, proxy detail, status) ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-008, LOT-009, LOT-010, LOT-033, LOT-034  ·  **Unblocks:** LOT-012, LOT-013, LOT-016, LOT-019, LOT-037, LOT-023
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0003](adr/0003-apigee-data-access.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** `createBackendPlugin` wiring (config, logger, database, scheduler, httpRouter, httpAuth, permissions, the spaces source of LOT-033 and the annotation source of LOT-034, both feeding `resolveSpaces`); routes `GET /status`, `/spaces`, `/spaces/:id/matrix`, `/proxies/:name`, `/inventory` (service-to-service, for the catalog module); input validation; a read permission `apigee-explorer.read`.
- **Touches:** `plugins/apigee-explorer-backend/src/plugin.ts`, `plugins/apigee-explorer-backend/src/router.ts`, `plugins/apigee-explorer-backend/src/service/`, `plugins/apigee-explorer-common/src/permissions.ts`
- **Definition of done:**
  - Given a seeded store, when `GET /spaces/:id/matrix` is called with user credentials, then the body equals the DTO built by LOT-010 for that Space, with `collectedAt`.
  - Given no `spaces.json` and a catalog with an annotated `System` and member entities (LOT-034 stub), then `GET /spaces` lists that Space and its matrix contains the annotated proxies.
  - Given a `spaces.json` source (LOT-033 stub) and no annotation, then `GET /spaces` lists the Spaces of the file; `/status` reports the state of both sources.
  - Given no credentials, then every route answers 401.
  - Given a permission policy that denies `apigee-explorer.read`, then data routes answer 403.
  - Given `/inventory` called with a user token, then 403; with a plugin-to-plugin token from the catalog plugin, then 200.
  - Given an OpenAPI description of the routes in the package, then a test checks each response against it.
  - OpenAPI file committed and checked.
  - README: how to install the backend (one `backend.add` line).
- **Out of scope:** Drift and usage routes (LOT-019, LOT-023); refresh-now action.

### LOT-012: Demo mode: fixture-backed client and local dev entry, no GCP needed

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: backend` · `area: frontend`
- **Depends on:** LOT-011, LOT-013, LOT-033  ·  **Unblocks:** LOT-014, LOT-028, LOT-030
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0003](adr/0003-apigee-data-access.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** `apigeeExplorer.demo: true` replaces the HTTP clients by ones reading `fixtures/`; `yarn dev` starts backend and frontend dev entries showing the synthetic organisation with example `spaces.json` and `desired-state.json`.
- **Touches:** `plugins/apigee-explorer-backend/src/apigee/demo.ts`, `plugins/apigee-explorer-backend/dev/`, `plugins/apigee-explorer/dev/`, `fixtures/`, `README.md` (Quick start)
- **Definition of done:**
  - Given a fresh clone, when `yarn install && yarn dev` run, then the backend serves `/api/apigee-explorer/spaces` with the demo Spaces and no outbound network call is attempted.
  - Given demo mode, then the dataset dates are shifted so that the dormancy cases stay true relative to today.
  - Given the README quick start, when followed literally in CI (smoke job), then it works.
  - README quick start = these exact commands.
  - A screenshot placeholder path agreed for LOT-014.
- **Out of scope:** A hosted demo; a full Backstage app in the repository.

### LOT-013: Frontend scaffold: plugin, API client, both frontend systems ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: frontend`
- **Depends on:** LOT-011  ·  **Unblocks:** LOT-012, LOT-014, LOT-015
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** `ApigeeExplorerApi` ref and client (discovery + fetch APIs, typed with the DTOs of `-common`); the new-frontend-system plugin with an entity content and an entity card extension (empty shells), entity filters based on the annotations of ADR 0005; the legacy exports `EntityApigeeExplorerContent`, `EntityApigeeExplorerCard`, `isApigeeExplorerAvailable`.
- **Touches:** `plugins/apigee-explorer/src/plugin.ts`, `plugins/apigee-explorer/src/api/`, `plugins/apigee-explorer/src/alpha.tsx`, `plugins/apigee-explorer/src/index.ts`
- **Definition of done:**
  - Given a `System` with `apigee.googleapis.com/space`, when rendered in a new-frontend-system test app, then the tab is present, whether its proxies come from `spaces.json` or from member entities carrying `…/proxy-name` (annotation-only mode, ADR 0005 §2); a `System` without the annotation has no tab.
  - Given an `API`, `Component` or `Resource` with `…/proxy-name`, then the card is offered; without it, not.
  - Given the legacy component mounted in a legacy `EntityLayout` test, then it renders the same shell.
  - Given a mocked 403, then the no-access state is shown.
  - Given the API client and a mocked fetch, then each method calls the documented route and returns the typed DTO.
  - ADR 0001 open questions answered in a dated amendment with sources.
  - Install instructions for both systems in the package README.
- **Out of scope:** Matrix and card content (LOT-014, LOT-015).

### LOT-014: Space tab: cross-environment matrix ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: frontend`
- **Depends on:** LOT-012, LOT-013  ·  **Unblocks:** LOT-020, LOT-038, LOT-024, LOT-030
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** The Space tab: one row per proxy, one column per environment (deployed revision, deploy date, absent/unknown), revision-skew badge, expandable per-environment resources (shared flows, target servers, KVM names), search, filters, "data from <time>" and stale/failed banners, conflicts and unassigned notices.
- **Touches:** `plugins/apigee-explorer/src/components/SpaceMatrix/`
- **Definition of done:**
  - Given the demo dataset, when the tab opens, then rows and cells match the API response (component test on the DTO fixture).
  - Given a search string, then only matching proxies remain and the count updates.
  - Given 500 rows, then the initial render stays under the test's bound (no 500 × N DOM cells at once).
  - Given keyboard-only navigation, then every interactive element is reachable and labelled (axe check in the test).
  - Given `lastRun: failed`, then the banner shows.
  - Screenshot from demo mode added to the README.
  - Watch points / not tested: visual check in a real Backstage app (LOT-030).
- **Out of scope:** Drift and usage badges; editing anything.

### LOT-015: Entity card and action links (console, owner)

- **Labels:** `type: feature` · `priority: medium` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: frontend`
- **Depends on:** LOT-013  ·  **Unblocks:** LOT-020, LOT-024, LOT-032
- **ADR:** [0005](adr/0005-entity-model-and-annotations.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** The card on `API` / `Component` / `Resource` entities carrying `apigee.googleapis.com/proxy-name`: deployment summary per environment, and action links built from the configured URL templates (Apigee console) and to the owner entity. A pure `buildLinks()` helper in `-common`, with strict template validation. The "IaC source" link and the drift / usage lines of the card arrive with LOT-020 and LOT-024. The annotation key the card reads is configurable, default `apigee.googleapis.com/proxy-name` (DEC-4, 2026-11-30): issue #70 extends this lot.
- **Touches:** `plugins/apigee-explorer/src/components/ProxyCard/`, `plugins/apigee-explorer-common/src/links.ts`
- **Definition of done:**
  - Given a template and values containing `/`, `?` and spaces, then `buildLinks()` returns a correctly encoded URL (table-driven).
  - Given a `javascript:` or `http:` template, then config validation rejects it.
  - Given an entity annotated with two proxies, one unknown, then the card shows one summary and one not-found line.
  - Given a template with a placeholder in the host (`https://{organization}.example.com/…`) or in the scheme, then config validation rejects it.
  - Given a value containing `"`, `<` or a newline, then the rendered `href` is still a single well-formed `https:` URL (property test).
  - Given no `links` configured, then the card renders no console link and no error; the source tree contains no console URL (genericity guard).
  - If a maintainer verified console URL patterns on a real console, they appear only as commented placeholder examples in `templates/app-config.example.yaml`; ADR 0005 amended (dated) either way.
- **Out of scope:** The IaC source link and drift details (LOT-020); usage details (LOT-024).

### LOT-016: Catalog module: optional EntityProvider (System per Space, Resource per proxy)

- **Labels:** `type: feature` · `priority: medium` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-011, LOT-033, DEC-4  ·  **Unblocks:** LOT-028, LOT-030
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0005](adr/0005-entity-model-and-annotations.md)
- **Scope:** `catalogModuleApigeeExplorer`: an `EntityProvider` that reads `/inventory` from the backend plugin with a plugin-to-plugin token and, as one provider instance per configured organisation (`getProviderName` `apigee-explorer:<organization>`, ADR 0005 §3), applies a `full` mutation holding only that organisation's entities, on a schedule. DEC-4 is decided (2026-11-30): it emits `Resource` and is left off when the adopter already has an entity per proxy.
- **Touches:** `plugins/catalog-backend-module-apigee-explorer`
- **Definition of done:**
  - Given the demo inventory, when the provider runs in a test backend with the catalog, then the catalog contains one `System` per Space and one `Resource` per assigned proxy with the annotations of ADR 0005.
  - Given a failing `/inventory`, then `applyMutation` is not called.
  - Given two configured organisations A and B, then two provider instances are registered with distinct names `apigee-explorer:A` and `apigee-explorer:B`; when B's instance applies its `full` mutation, every entity of A is still in the catalog, and when B's `/inventory` fails, B's previous entities stay while A refreshes.
  - Given organisation B removed from the configuration (or renamed) and the backend restarted with the default `catalog.orphanProviderStrategy`, then B's entities are removed and every entity of A remains.
  - Given a second run with one proxy removed, then the mutation no longer contains it.
  - Given the emitted entities, then each validates against the Backstage entity schemas and carries both `managed-by` location annotations.
  - Given two organisations that both contain Space `payments` and proxy `orders`, then two `System` and two `Resource` entities are emitted, in namespaces named after each organisation, and each `Resource` has `spec.system: system:<its organisation>/payments` (ADR 0005 §3).
  - Given a Space whose `owner` is the bare value `team-a` (and a `domain` given bare), then every emitted `spec.owner` is `group:default/team-a`, not `group:<organisation>/team-a`, and `spec.domain` is `domain:default/<domain>`; an owner given in full (`group:platform/team-a`) is kept as is.
  - Package README: install line and config.
  - Note in HOW_TO_INTEGRATE that the module is optional.
- **Out of scope:** Emitting `API`, `Component`, `Group`, `Domain`; native Apigee Spaces (LOT-040).

## M2 IaC drift

### LOT-017: Desired-state loader, with staleness

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-004, LOT-006, LOT-033  ·  **Unblocks:** LOT-019, LOT-037
- **ADR:** [0002](adr/0002-contracts-first-schemas.md), [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** Loads `desired-state.json` with the `DocumentSource` of LOT-033 (file or URL), validates with LOT-004, and adds what drift needs: `generatedAt` age against `maxDesiredAgeHours`, the declared coverage, one document per configured organisation.
- **Touches:** `plugins/apigee-explorer-backend/src/sources/desiredState.ts`
- **Definition of done:**
  - Given `generatedAt` older than `maxDesiredAgeHours`, then the loader reports `stale`.
  - Given a document larger than the size bound, then it is rejected with `too-large` and the previous valid document is still served.
  - Given a document for another organisation, then it is rejected and the error names both.
  - Given a valid file then an invalid update, then the first is still served with `status: invalid-update`.
  - `templates/app-config.example.yaml` shows the desired-state source.
- **Out of scope:** Computing drift (LOT-018, LOT-019).

### LOT-018: Drift engine (pure) ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: schemas`
- **Depends on:** LOT-004, LOT-005  ·  **Unblocks:** LOT-019
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** `computeDrift(desired, observed, options)` → `DriftReport` under the operator's `drift.policy`: Apigee is the truth of what runs, the slightest gap on any compared attribute is a deviation. Findings `in-sync`, `missing`, `unmanaged`, `changed` (the three deviations), `excluded`, `unknown`; exact comparison of every attribute of ADR 0004 §5; report-level deviations (desired state stale / invalid / absent, inventory incomplete); counts per Space and environment.
- **Touches:** `plugins/apigee-explorer-common/src/engine/drift.ts`
- **Definition of done:**
  - Given the fixture organisation and example desired state, then the report equals the golden report (one case per finding kind and per compared attribute).
  - Given any observed resource not declared in the desired state, inside or outside `coverage`, and not excluded, then a finding `unmanaged` exists for it (property test over generated inputs).
  - Given desired and observed differing in exactly one compared attribute of one item (each attribute of ADR 0004 §5 in turn, including a target server `port`, `tls.enabled`, a flow hook's shared flow, a proxy `revision`), then exactly one `changed` finding names that attribute with `expected` and `actual`.
  - Given a valid, current desired state (neither stale nor invalid), a snapshot with `coverage: complete`, desired == observed on every declared attribute and no observed resource that is not declared, then every finding is `in-sync` and the deviation count is 0; given in addition one observed resource that is not declared, then the declared resources stay `in-sync` and that resource alone is `unmanaged` (deviation count 1).
  - Given an exclusion matching an unmanaged resource, then the finding is `excluded` with the exclusion's reason, it is present in the report, and it is not counted as a deviation.
  - Given a stale desired state, even one equal to the observed resources, then every item finding is `unknown` and `report.deviations` contains `desired-state-stale`; given an invalid one, likewise with `desired-state-invalid` (ADR 0004 §5); the deviation count is at least 1.
  - Given a snapshot with `coverage: partial`, then no `missing` finding exists for unobserved proxies and `report.deviations` contains `inventory-incomplete`.
  - Given a declared proxy without `revision` deployed at any revision, then the finding is `in-sync` on presence and lists `revision` under `notDeclared`.
  - Pure: no I/O, no clock (`now` is an argument).
  - Each test seen red first, listed under "Verified" in the PR.
- **Out of scope:** Fetching anything; UI.

### LOT-019: Drift in the backend: scheduled evaluation, storage, API

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: backend`
- **Depends on:** LOT-011, LOT-017, LOT-018  ·  **Unblocks:** LOT-020
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** Recompute the drift report when the snapshot, the desired state or the exclusions change; store it; expose `GET /spaces/:id/drift`, `GET /drift/summary` (deviation counts per Space and environment, report-level deviations) and drift summaries in the matrix DTO. Exclusions come from `apigeeExplorer.drift.exclusions` only.
- **Touches:** `plugins/apigee-explorer-backend/src/collectors/drift.ts`, `plugins/apigee-explorer-backend/migrations/`, `plugins/apigee-explorer-backend/src/router.ts`
- **Definition of done:**
  - Given seeded snapshot and desired state, then the API returns the engine's report for the Space, filtered to its proxies, plus the environment-level resources of its environments.
  - Given a changed desired state, when the task runs, then the stored report changes and `desiredGeneratedAt` follows.
  - Given a stale desired state, then `/drift/summary` contains `desired-state-stale` and a deviation count ≥ 1.
  - Given an exclusion in configuration, then the excluded findings are returned with kind `excluded` and their reason (never filtered out by the API).
  - Given the additive migration, then the compatibility test of LOT-008 still passes.
  - OpenAPI updated.
- **Out of scope:** UI.

### LOT-020: Drift UI: deviations first, red badges, counts, detail panel, IaC source link, card summary

- **Labels:** `type: feature` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: frontend`
- **Depends on:** LOT-014, LOT-015, LOT-019  ·  **Unblocks:** LOT-032
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** Deviations are the default view of the Space tab once drift is configured: rows with a deviation first, red badge (icon + text) per cell and per row, deviation counts per Space and per environment in the header, a red top banner for report-level deviations (desired state stale / invalid / absent, inventory incomplete), a detail panel (attribute, expected vs actual, attributes not declared, link to the IaC source), `excluded` items listed with their reason, a filter "only deviations". Nothing collapses or hides deviations by default. The entity card (LOT-015) gains a drift line per environment and the "IaC source" action link.
- **Touches:** `plugins/apigee-explorer/src/components/Drift/`, `plugins/apigee-explorer/src/components/ProxyCard/`
- **Definition of done:**
  - Given the demo dataset with drift configured, when the tab opens with no user action, then rows with deviations are listed first, each with a red badge and its kind, and the header shows deviation counts per environment equal to the API summary.
  - Given each finding kind, then it renders its badge, and the panel shows the attribute, expected and actual, and attributes not declared.
  - Given a report-level deviation (`desired-state-stale`), then a red banner is shown at the top of the tab and on the card, and no cell shows an "in sync" badge.
  - Given excluded findings, then they are visible in the list with their reason.
  - Given no persisted or default UI state, then no section containing deviations is collapsed (test on initial render).
  - Given a finding with `sourceUrl`, then the "IaC source" link points to it.
  - Given the card of a proxy with a `changed` finding carrying `sourceUrl`, then the card shows the red drift line and the "IaC source" link; with drift not configured, neither is rendered.
  - README screenshot updated.
  - Axe check in component tests.
- **Out of scope:** Fixing drift from the UI.

### LOT-037: Refresh now: trigger endpoint authenticated by short-lived federated tokens (backend)

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-008, LOT-011, LOT-017, LOT-033  ·  **Unblocks:** LOT-038, LOT-023, LOT-026, LOT-028
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** `POST /refresh?scope=<inventory|spaces|desired-state>[&environment=<name>]` on the backend plugin: checks the permission `apigee-explorer.refresh` server-side, coalesces with a run in progress for the same scope and environment, enforces a configurable minimum interval per scope and environment (the coalescing key), triggers the existing collectors / sources and answers `202` with a run id; `GET /runs/:id` gives the status. It triggers a re-read from the configured sources and accepts no data. A registry lets later lots add scopes (`usage`, LOT-023).
- **Touches:** `plugins/apigee-explorer-backend/src/refresh/`, `plugins/apigee-explorer-backend/src/router.ts`, `plugins/apigee-explorer-common/src/permissions.ts`, `plugins/apigee-explorer-backend/config.d.ts`
- **Definition of done:**
  - Given a test JWKS issuer configured as a `jwks` external access entry (issuer, audience, `subjectPrefix`, `accessRestrictions` for plugin `apigee-explorer` and permission `apigee-explorer.refresh`) and a token whose subject is in `refresh.allowedSubjects`, when `POST /refresh?scope=desired-state` is called, then the answer is 202 with a run id, and `GET /runs/:id` ends `succeeded` with a newer `fetchedAt` on the source.
  - Given a token from the same issuer with a subject not in `allowedSubjects` (another repository, another ref), then 403 and no run is created; given `allowedSubjects` empty, every external caller gets 403.
  - Given an expired token, a token with another audience, another issuer, or a bad signature, then 401 in each case (four tests).
  - Given a signed-in user allowed `apigee-explorer.refresh` by the permission policy, then 202; a user with only `apigee-explorer.read`, then 403.
  - Given a first call whose run is held active (the collector stub blocks until released) when a second call for the same scope (and the same `environment`, or none) arrives, then both return the same run id and, once released, the collector stub ran once; given a call for another scope while a run is in progress (for example `desired-state` during `inventory`), then it gets its own run id and both collectors run (a run never stands in for a scope it does not re-read).
  - Given a call within the minimum interval after a finished run of the same scope and `environment`, then 429 with `Retry-After` and no run; given the same scope for another `environment`, then 202 and a new run.
  - Given a non-empty body, then 400 and the collector stub did not run.
  - Given the request enumeration test of LOT-007, when a refresh of `inventory` runs, then only allow-listed `GET` requests are emitted and the client rate limit holds.
  - Given `config.d.ts`, then `refresh.enabled`, `refresh.minIntervalSeconds`, `refresh.allowedScopes`, `refresh.allowedSubjects` exist; `allowedSubjects` has no default (adopter value); no URL, token, issuer or host key exists under `apigeeExplorer.refresh`.
  - OpenAPI updated.
  - The package README shows, with placeholders only: the `jwks` external access entry for GitHub Actions OIDC (primary), the Google ID token alternative, and the static token as a fallback with its warning.
  - Sources cited in the PR for: the GitHub OIDC JWKS URL and token lifetime, the claims Backstage validates on `jwks` entries, the scheduler trigger mechanism used.
  - ADR 0003 amended (dated) with what the tests showed about `exp` validation and subject handling.
- **Out of scope:** The UI button (LOT-038); the `usage` scope (registered by LOT-023); webhooks from Apigee; accepting pushed state.

### LOT-038: Refresh now: button in the Space tab (frontend)

- **Labels:** `type: feature` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: frontend`
- **Depends on:** LOT-014, LOT-037  ·  **Unblocks:** LOT-032
- **ADR:** [0003](adr/0003-apigee-data-access.md)
- **Scope:** A "Refresh now" action in the Space tab for users allowed `apigee-explorer.refresh`: choose scope, trigger, follow the run (queued / running / succeeded / failed), then reload the data; the "data from <time>" line updates.
- **Touches:** `plugins/apigee-explorer/src/components/Refresh/`, `plugins/apigee-explorer/src/api/`
- **Definition of done:**
  - Given a user allowed `apigee-explorer.refresh` (mocked permission API), then the action is rendered; when clicked, the client calls `POST /refresh` with no body and polls `GET /runs/:id` until a final state.
  - Given a user without the permission, then the action is absent.
  - Given a mocked 429 with `Retry-After: 30`, then the action is disabled with the remaining time.
  - Given a coalesced response, then the UI follows the existing run.
  - Given the package README, then the permission policy example grants `apigee-explorer.refresh` to a placeholder group reference (`group:default/<platform-team>`); no group, domain or user name is hard-coded in code or docs.
  - Axe check in component tests.
- **Out of scope:** A refresh from the entity card; scheduling from the UI (configuration is GitOps only, ADR 0007).

## M3 Dormancy

### LOT-021: Apigee Analytics client (`stats` API): windows, pagination, quota

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-007, DEC-2  ·  **Unblocks:** LOT-023, LOT-027
- **ADR:** [0003](adr/0003-apigee-data-access.md)
- **Scope:** `UsageSource` interface and its `stats` implementation: one paginated query per environment (`apiproxy` dimension, `sum(message_count)`, `sum(is_error)`, `timeUnit=day`, range ≤ 90 days), normalised to `UsageSeries`.
- **Touches:** `plugins/apigee-explorer-backend/src/apigee/analytics.ts`
- **Definition of done:**
  - Given the recorded fixtures (two pages), then `collectUsage(env, 90)` returns the expected daily series per proxy.
  - Given `now` fixed, then the `timeRange` sent is exactly the documented format in GMT and spans at most 90 days.
  - Given a 403 on one environment, then the result marks it unavailable and the others are returned.
  - Given the request enumeration test of LOT-007 extended, then the only added path is `…/stats/apiproxy`.
  - No live GCP call in CI.
- **Out of scope:** BigQuery, Cloud Monitoring, async queries.

### LOT-022: Dormancy engine (pure): windows, rules, exceptions ★

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: schemas`
- **Depends on:** LOT-004, LOT-005, LOT-006, DEC-2  ·  **Unblocks:** LOT-023
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** `classifyUsage(deployments, usage, lastSeen, rules, exceptions, now)` → per `(environment, proxy)`: requests / errors / error rate per window, `lastCallDate`, status (`active`, a rule id, `exempt`, `unknown`), the rule and exception applied, `dataCoverageDays`. Overriding the thresholds per Space and per proxy (global, then Space, then proxy, most specific wins) is a separate extension: issue #67.
- **Touches:** `plugins/apigee-explorer-common/src/engine/usage.ts`
- **Definition of done:**
  - Given the fixture dataset and the rules of the example configuration, then verdicts equal the golden table (one proxy per status).
  - Given any input and any added exception (`skipRules`, `windowDaysOverride` or both), then no verdict becomes more severe (property test); an override window not covered by the data never yields `unknown`.
  - Given a proxy with no traffic over 7 covered days, a rule `dead` of 90 days and a last-seen date 200 days old, then the verdict is `unknown` (coverage shorter than the window); with 90 covered days and no traffic, `dead`; with traffic 3 days ago inside a 7-day coverage, the rule `dead` does not match.
  - Given rules `[dormant (30 days), dead (90 days)]` (both `maxRequests: 0`), 30 covered days with no traffic and exception `skipRules: [dormant]`, then the verdict is `exempt` naming `dormant`, not `unknown`; without the exception it is `dormant`.
  - Given usage absent, then no verdict has a rule id (property test).
  - Given rules `[dead, dormant]`, a proxy matching both gets `dead` (first match).
  - Given exception `batch` with `skipRules: [dormant]`, a proxy with 0 requests in 30 days but traffic in 90 is `exempt`, and with 0 in 90 days is `dead`.
  - Given an empty rule list, then no verdict carries a rule id.
  - Pure: no I/O, `now` is an argument.
  - Each test seen red first.
- **Out of scope:** Collecting data; UI.

### LOT-023: Usage in the backend: scheduled collection, last-seen persistence, API

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-011, LOT-021, LOT-022, LOT-033, LOT-037  ·  **Unblocks:** LOT-024
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** The `usage` task (default every 6 hours): collect, upsert daily buckets, maintain `last_seen` per (organisation, environment, proxy) beyond the 92-day window, run the engine, store verdicts; routes `GET /spaces/:id/usage` and `GET /usage/candidates` (clean-up candidates across Spaces, paginated). Registers the `usage` scope with the refresh endpoint of LOT-037 (off unless listed in `refresh.allowedScopes`, since it spends Analytics quota).
- **Touches:** `plugins/apigee-explorer-backend/src/collectors/usage.ts`, `plugins/apigee-explorer-backend/migrations/`, `plugins/apigee-explorer-backend/src/router.ts`
- **Definition of done:**
  - Given two consecutive runs with overlapping days, then bucket values equal the latest fetch (idempotent upsert).
  - Given traffic on day D then 100 days without, then `lastCallDate` is still D.
  - Given a failed run older than the tolerance, then the API returns `unknown` verdicts with reason `usage-stale`.
  - Given the additive migration, then the compatibility test of LOT-008 still passes.
  - Given `usage` in `refresh.allowedScopes`, when `POST /refresh?scope=usage` is called with the permission, then the usage task runs once under the Analytics rate limit; given it absent, then 403.
  - OpenAPI updated.
  - Data retention documented.
- **Out of scope:** UI; notifications.

### LOT-024: Dormancy UI: usage badges, clean-up candidates view, CSV export, card summary

- **Labels:** `type: feature` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: frontend`
- **Depends on:** LOT-014, LOT-015, LOT-023  ·  **Unblocks:** LOT-032
- **ADR:** [0004](adr/0004-drift-and-dormancy-engine.md)
- **Scope:** Usage badge per cell (status, requests 7/30/90, last call date, error rate), the evidence panel (rule, windows, data coverage, exception), a "Clean-up candidates" view per Space with CSV export and the action links. The entity card (LOT-015) gains the usage status and last call date per environment.
- **Touches:** `plugins/apigee-explorer/src/components/Usage/`, `plugins/apigee-explorer/src/components/ProxyCard/`
- **Definition of done:**
  - Given the demo dataset, then each status renders and the panel shows the evidence returned by the API.
  - Given the candidates view, then only statuses from rules with severity ≥ the selected one are listed, sorted by last call date.
  - Given a proxy named `=cmd`, then the CSV cell is escaped.
  - Given the card of a proxy whose verdict is `dead` in prod and `unknown` in dev, then the card shows both, `unknown` with its reason.
  - README screenshot updated.
  - Axe check in component tests.
- **Out of scope:** Bulk actions on Apigee.

## M4 Agent-ready integration kit

### LOT-025: Contract validation CLI for adopters' CI

- **Labels:** `type: feature` · `priority: high` · `difficulty: easy` (solid tier, reviewed by strong) · `area: schemas` · `area: templates`
- **Depends on:** LOT-004  ·  **Unblocks:** LOT-026, LOT-035
- **ADR:** [0002](adr/0002-contracts-first-schemas.md)
- **Scope:** `apigee-explorer-validate <spaces|desired-state> <file>`: validates with the same Zod contracts as the plugin (including cross-field rules), prints located errors, exit codes 0 / 1 (invalid) / 2 (usage or unreadable); `--format json` for machines.
- **Touches:** `plugins/apigee-explorer-common/src/cli/`, `plugins/apigee-explorer-common/package.json` (bin)
- **Definition of done:**
  - Given each example in `schemas/examples/valid`, then exit 0; each in `invalid`, then exit 1 and the expected path is printed.
  - Given `--format json`, then the output parses and lists `{path, message}`.
  - Given the packed tarball installed in an empty project, then `npx apigee-explorer-validate --help` works (no Backstage dependency loaded at start-up).
  - Given a `spaces.json` in which one proxy is named in two Spaces, then the CLI exits 0 and prints a `conflict` warning with both Space ids (what the resolver will report, ADR 0002 §7); with `--strict`, it exits 1.
  - Documented in `schemas/README.md`.
- **Out of scope:** Generating the files (templates, LOT-026).

### LOT-026: GitHub Actions templates: `sync-spaces.yml`, `export-iac-state.yml`

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: templates`
- **Depends on:** LOT-025, LOT-037  ·  **Unblocks:** LOT-028
- **ADR:** [0002](adr/0002-contracts-first-schemas.md), [0003](adr/0003-apigee-data-access.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** Two workflow templates an adopter copies: produce `spaces.json` and `desired-state.json` through a clearly marked adapter step, validate with the CLI, publish (commit to a repository path, or upload to a bucket with Workload Identity Federation). The adapters themselves are worked examples in LOT-035. An optional last step calls the backend's refresh endpoint (LOT-037) after a successful publish.
- **Touches:** `templates/github-actions/sync-spaces.yml`, `templates/github-actions/export-iac-state.yml`, `templates/github-actions/README.md`
- **Definition of done:**
  - Given the templates, when `actionlint` and `zizmor` run in CI, then both pass.
  - Given the templates with the adapter step replaced by a stub that writes the example files (test harness in this repository), when the validation and no-change steps run, then valid files pass, an invalid file fails before the publish step, and an unchanged file publishes nothing.
  - Given a template, then it has `permissions` minimal per job, pinned actions, a timeout, and no secret other than OIDC.
  - Given `zizmor`, then no template interpolates `github.event.*` or other untrusted context into a `run:` script.
  - Given each template, then every organisation, project, environment, identity (workload identity provider, service account), bucket, branch and path is a workflow input or a repository variable with a description; the genericity guard passes on `templates/`, and no literal value of that kind appears, defaults included.
  - Given the refresh inputs set (Backstage backend base URL and token audience as workflow inputs or repository variables), when the publish succeeded, then the step obtains the job's OIDC token for that audience and sends `POST <base-url>/api/apigee-explorer/refresh?scope=…` with `Authorization: Bearer` and no body; given them unset, the step is skipped. No URL, audience or token is a literal; no long-lived secret is needed on the primary path (the static-token fallback, if an adopter chooses it, reads a CI secret and is commented out by default).
  - Given the steps that reach Google Cloud (bucket upload, reading state), then they use `google-github-actions/auth` with `workload_identity_provider`, `service_account` (optional, for impersonation) and `project_id` as inputs or variables, the job has `id-token: write`, and no service-account key input exists in the template.
  - `templates/github-actions/README.md`: inputs, outputs, where to adapt.
  - CodeRabbit path instruction for templates respected.
- **Out of scope:** The Terraform / Pulumi adapters (LOT-035); templates for other CI systems (documented as a contribution path).

### LOT-035: Worked IaC adapters: Terraform and Pulumi examples to `desired-state.json`

- **Labels:** `type: feature` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: templates`
- **Depends on:** LOT-025  ·  **Unblocks:** LOT-028
- **ADR:** [0002](adr/0002-contracts-first-schemas.md), [0004](adr/0004-drift-and-dormancy-engine.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** Two worked adapter scripts with committed sample inputs and expected outputs: `terraform show -json` output → `desired-state.json`, Pulumi stack export → `desired-state.json`; a sample adopter repository layout (Terraform + GitHub Actions) used by the dry run of LOT-028; how to write an adapter for another tool. Assembling one document from several sources (Terraform plus manifests or CLI exports, a hybrid IaC) is a separate extension: issue #69.
- **Touches:** `templates/examples/terraform/`, `templates/examples/pulumi/`, `templates/examples/sample-adopter-repo/`, `templates/examples/README.md`
- **Definition of done:**
  - Given the committed Terraform sample input, when the adapter runs, then the output validates with the CLI and equals the committed expected `desired-state.json`.
  - Given the committed Pulumi sample input, then the same holds.
  - Given an input containing an unknown resource type, then the output omits it, `coverage` excludes its kind, and a warning names it.
  - Given the sample adopter repository, then `actionlint` passes on its workflows.
  - Given the sample inputs, expected outputs and the sample adopter repository, then all names are synthetic or placeholders and the genericity guard passes on `templates/examples/`.
  - `templates/examples/README.md`: how to write an adapter, with the contract fields that matter.
  - Sources of the provider resource names cited.
- **Out of scope:** Supporting every IaC tool; running Terraform or Pulumi in this repository's CI.

### LOT-039: GitLab CI templates and refresh now from GitLab OIDC tokens

- **Labels:** `type: feature` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: templates` · `area: backend`
- **Depends on:** LOT-025, LOT-026, LOT-027, LOT-037  ·  **Unblocks:** none. Milestone M4; **does not gate 0.1.0** (not a dependency of LOT-032): the first adopter needs it, but GitHub Actions stays the reference path
- **ADR:** [0003](adr/0003-apigee-data-access.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** Templates for GitLab CI under `templates/gitlab-ci/` that produce, validate and publish `spaces.json` and `desired-state.json` (images pinned by digest, keyless Workload Identity Federation from the job's OIDC ID token, no key), and the optional "refresh now" call authenticated by the GitLab ID token through a `jwks` external-access entry with the mandatory subject allow-list (ADR 0003 §11). Issuer, JWKS URL and audience are the adopter's configuration. Issue #68.
- **Touches:** `templates/gitlab-ci/`, `docs/iam-permissions.md`, `templates/app-config.example.yaml`, `HOW_TO_INTEGRATE.md`
- **Definition of done:**
  - Given the templates, then the linter passes, every image is pinned by digest and no variable holds a key or a long-lived token on the primary path.
  - Given the stub adapter of LOT-026's harness, then valid files pass, an invalid file fails before publish, an unchanged file publishes nothing.
  - Given a token with the wrong subject, then the refresh is refused by the allow-list.
  - Given the templates, then every identity, URL, issuer and audience is an input or a variable and the genericity guard passes.
  - `HOW_TO_INTEGRATE.md` phases 1.5, 3 and 4 describe both CI platforms, backward compatibly.
- **Out of scope:** Other CI platforms; changes to the refresh endpoint beyond configuration.

### LOT-027: `docs/iam-permissions.md`: identities and minimal permissions of the reference deployment, checked against the client

- **Labels:** `type: docs` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: docs` · `area: backend`
- **Depends on:** LOT-007, LOT-021  ·  **Unblocks:** LOT-028
- **ADR:** [0003](adr/0003-apigee-data-access.md)
- **Scope:** Reference deployment (operator decision `deploy.reference`), placeholders only: (1) the Backstage runtime identity and the exact Apigee read permissions it needs, per method with its reference URL, as a custom role (YAML) with `gcloud` commands (the list measured on the first use case is in ADR 0003; to test live here), and a warning that `roles/apigee.readOnlyAdmin` is never to be used for the plugin because it over-grants `apigee.keyvaluemapentries.*`; (2) the CI identity: Workload Identity Federation pool and provider for GitHub Actions with attribute conditions on repository and ref, the service account (if impersonation is used) and the minimal roles for what the templates do (publish to a bucket; nothing on Apigee); (3) the trust for refresh-now: which token the CI presents and what the adopter configures in Backstage. Other setups are listed as alternatives. A test ties the Apigee permission table to the client's method allow-list.
- **Touches:** `docs/iam-permissions.md`, `plugins/apigee-explorer-backend/src/apigee/permissions.ts`, `templates/iam/`
- **Definition of done:**
  - Given the client's allow-list of methods, when the doc test runs, then every method has exactly one row with a permission and a source URL, and the custom-role YAML contains exactly those permissions.
  - Given the document, then it states that no `keyvaluemapentries` permission is needed and that `roles/apigee.readOnlyAdmin` includes them and must not be used for the plugin.
  - Given `doc-links.py`, then every URL resolves.
  - Given the document, then it states that roles must be granted at project/organisation level (not on individual Apigee Spaces), quotes the `apis.list` caveat with its URL, and gives a verification command sequence whose expected output is `coverage: complete`.
  - Given the document, then the CI section gives the WIF pool/provider setup with an attribute condition restricting repository and ref, states that the CI identity needs **no** Apigee role, and every project, pool, provider, repository and service account is a placeholder (genericity guard passes).
  - Given the document, then it states which identity calls Apigee (the Backstage runtime identity through ADC, no key) and which never does (CI, users), and lists the alternatives outside the reference path without presenting them as tested.
  - ADR 0003 open questions on permissions answered in a dated amendment.
- **Out of scope:** Terraform module for the role (example snippet only).

### LOT-028: `HOW_TO_INTEGRATE.md` and agent entry files: hardening and dry run ★

- **Labels:** `type: docs` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: docs`
- **Depends on:** LOT-006, LOT-012, LOT-016, LOT-026, LOT-027, LOT-035, LOT-037  ·  **Unblocks:** LOT-031, LOT-032
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0002](adr/0002-contracts-first-schemas.md), [0003](adr/0003-apigee-data-access.md), [0005](adr/0005-entity-model-and-annotations.md), [0007](adr/0007-configuration-as-code-and-genericity.md)
- **Scope:** Make the integration guide executable by a coding agent in an unknown company: inspect the target infrastructure (which IaC, where Apigee is declared, which CI), choose the Spaces source, generate the two workflows from the templates, create the read-only identity, configure Backstage (both frontend systems, backend, optional catalog module), verify with demo mode then real data. A checklist with a verification command per step, and explicit stop conditions. The guide teaches the GitOps model of ADR 0007: the adopter's values live in the adopter's repositories (app-config overlay or `$include`, `${VAR}` substitution, the two contract files), are changed by reviewed commits, and this repository is never forked or edited to set a value. The first documented and tested path is the reference deployment (`deploy.reference`): Backstage on Google Cloud, Google OAuth sign-in, runtime identity through ADC, GitHub Actions through Workload Identity Federation; other setups are described as configuration variants.
- **Touches:** `HOW_TO_INTEGRATE.md`, `AGENTS.md` (project section), `CLAUDE.md` (project sections), `.cursorrules`, `.github/copilot-instructions.md`
- **Definition of done:**
  - Given a sample adopter repository fixture (Terraform + GitHub Actions, in `templates/examples/`), when a fresh agent session of another model follows HOW_TO_INTEGRATE with no other context, then it produces workflows that pass `actionlint`, files that pass the CLI, and an `app-config` fragment that passes the config schema; the transcript summary and deviations are posted on the PR.
  - Given every command in the guide, then a doc test extracts and runs those marked runnable in demo mode.
  - Given the agent files, then each states: read-only, no secrets, stop conditions, where the contracts are, how to verify.
  - Given the guide and the agent files, then every example value is a placeholder (genericity guard passes), each placeholder is listed once with what to put there and in which adopter-side file, and the overlay / `$include` / `${VAR}` mechanisms are cited from the Backstage configuration docs.
  - Given the dry run, then the diff it produces touches only the sample adopter repository: no file of the plugin repository is modified.
  - Given the guide, then a phase "Refresh after publish" explains the scheduled baseline, the primary trust (GitHub Actions OIDC token, `jwks` external access entry, audience, `refresh.allowedSubjects`, all placeholders), the Google ID token alternative, the static-token fallback with its warning, a short note for deployments behind Identity-Aware Proxy (not a tested path), the permission `apigee-explorer.refresh`, and the verification (`202` then a `succeeded` run).
  - Given the guide, then a section "Drift policy" states that every gap is a deviation, that items outside the IaC appear as `unmanaged`, and that the only way to silence one is a reasoned `drift.exclusions` entry in the adopter's configuration, still listed as `excluded`.
  - Given the guide, then its phases follow the reference deployment in order (sign-in and permission policy with placeholder groups, runtime identity and Apigee read role, WIF for CI, contracts and workflows, Backstage configuration overlay, verification), and each step that differs on another setup says which configuration key or document section to use instead.
  - Dry run by another model recorded on the PR.
  - `doc-links.py` green.
  - The four agent entry files say the same thing (one source section, others point to it).
- **Out of scope:** Guides for other CI systems or IaC tools beyond the worked examples (issues opened for demand).

## M5 Release 0.1.0

### LOT-029: Release tooling: Changesets, release workflow, npm trusted publishing

- **Labels:** `type: chore` · `priority: medium` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: ci`
- **Depends on:** LOT-002, DEC-1  ·  **Unblocks:** LOT-032
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** Changesets with the four packages in one fixed group; a release workflow that opens the version PR and, after approval on a protected environment, publishes with npm trusted publishing (OIDC, provenance); `publishConfig`, `files`, licence and repository metadata in each package; a pack check in CI.
- **Touches:** `.changeset/`, `.github/workflows/release.yml`, `package.json files` (`publishConfig`, `files`), `docs/RELEASING.md`
- **Definition of done:**
  - Given a PR touching a package without a changeset, then the check fails.
  - Given `yarn workspaces foreach pack --dry-run`, then each tarball contains `dist`, `config.d.ts` where declared, LICENSE, README, and nothing else unexpected (allow-list test).
  - Given the release workflow file, then publication requires the protected environment, uses OIDC only, and pins actions by SHA.
  - Given a dry-run release on a fork or with `--dry-run`, then versions and changelogs are produced for the four packages together.
  - `docs/RELEASING.md` runbook.
  - Operator decision on the npm names recorded in `docs/DECISIONS.md` and ADR 0001 amended.
- **Out of scope:** The first publication itself (LOT-032).

### LOT-030: Install smoke test in a fresh Backstage app

- **Labels:** `type: chore` · `priority: high` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: ci`
- **Depends on:** LOT-012, LOT-014, LOT-016  ·  **Unblocks:** LOT-032
- **ADR:** [0001](adr/0001-architecture-and-package-layout.md), [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** A scripted test that creates a new Backstage app at the pinned release, installs the four packed tarballs, applies the install instructions of the READMEs in demo mode, starts the backend and checks the API and the catalog entities; runs on label or on the release PR (costly job).
- **Touches:** `scripts/smoke/`, `.github/workflows/smoke.yml`
- **Definition of done:**
  - Given the packed tarballs, when the smoke script runs, then the app's backend answers `/api/apigee-explorer/status` with demo data and the catalog contains the demo Systems.
  - Given the frontend build of the app with the plugin installed, then it compiles (type check + bundle).
  - Job documented in CONTRIBUTING (when it runs).
- **Out of scope:** Browser end-to-end tests.

### LOT-031: Documentation site (optional)

- **Labels:** `type: docs` · `priority: low` · `difficulty: easy` (solid tier, reviewed by strong) · `area: docs`
- **Depends on:** LOT-028  ·  **Unblocks:** none
- **ADR:** [0002](adr/0002-contracts-first-schemas.md)
- **Scope:** Publish `docs/`, the schema reference and the schemas themselves (at the `$id` URLs of ADR 0002) to GitHub Pages.
- **Touches:** `docs/`, `mkdocs.yml or equivalent`, `.github/workflows/docs.yml`
- **Definition of done:**
  - Given the deployed site, then each schema `$id` URL returns the committed schema.
  - Given `doc-links.py`, then no broken link.
  - Operator enabled Pages (recorded in `docs/DECISIONS.md`).
- **Out of scope:** Versioned docs.

### LOT-032: Release 0.1.0

- **Labels:** `type: chore` · `priority: medium` · `difficulty: easy` (solid tier, reviewed by strong) · `area: docs` · `area: ci`
- **Depends on:** LOT-003, LOT-015, LOT-020, LOT-024, LOT-028, LOT-029, LOT-030, LOT-038  ·  **Unblocks:** none
- **ADR:** [0006](adr/0006-dependency-and-upgrade-policy.md)
- **Scope:** Final pass: README (badges, screenshots, quick start, compatibility), architecture diagram true to what shipped, changelog, security policy check, then the version PR and the publication of the four packages, tag and GitHub release.
- **Touches:** `README.md`, `plugins/*/CHANGELOG.md`, `docs/diagrams/architecture.*`
- **Definition of done:**
  - Given the release PR, then `readme-check.py`, `diagrams-render.py --check`, the smoke test and the pack check are green.
  - Given the published packages, when installed from npm in the smoke script (registry mode), then it passes.
  - Given npm, then each package shows provenance and the Apache-2.0 licence.
  - Operator approval recorded.
  - Umbrella issue closed with the summary.
- **Out of scope:** Anything after 0.1.0 (new umbrella).

## M6 After 0.1.0

### LOT-040: Native Apigee Spaces as an optional grouping source and default owner

- **Labels:** `type: feature` · `priority: low` · `difficulty: medium` (strong tier, reviewed by frontier) · `area: backend`
- **Depends on:** LOT-007, LOT-009 (scheduled after M1)  ·  **Unblocks:** none
- **ADR:** [0005](adr/0005-entity-model-and-annotations.md), [0003](adr/0003-apigee-data-access.md)
- **Scope:** An optional source of Spaces that reads native Apigee Spaces (`organizations.spaces.list` and the `space` field of the proxies), off by default (`apigeeExplorer.spaces.native.enabled`), ranked below `spaces.json` in the resolver, able to supply the default owner through an adopter-configured mapping. Recorded decision 2026-11-30 (`docs/DECISIONS.md`, `spaces.native-source`); 0.1.0 is unchanged. Issue #71.
- **Touches:** `plugins/apigee-explorer-common/src/engine/spaces.ts`, `plugins/apigee-explorer-backend/`, `templates/app-config.example.yaml`, `docs/iam-permissions.md`
- **Definition of done:**
  - Given the source disabled (default), then no `spaces` path is called and behaviour is unchanged.
  - Given a proxy in a native Space and in no `spaces.json` Space, then it is placed in that Space with source `native`; named by `spaces.json` too, `spaces.json` wins without a conflict.
  - Given a native Space with a configured owner mapping, then the Space carries that owner; without one, no owner and a warning.
  - Given an identity that lists only some Spaces, then the snapshot is `coverage: partial` (ADR 0003 §9).
  - ADR 0005 amended (dated) with the final precedence and the owner mapping.
- **Out of scope:** Writing to Apigee; API products as members of a Space.

## Operator decisions tracked with the plan

| Key | Question | ADR | Proposed | Blocks |
|---|---|---|---|---|
| DEC-1 | Under which npm names are the four packages published? | [0001](adr/0001-architecture-and-package-layout.md) | **Decided** (`docs/DECISIONS.md` › `packages.npm-scope`, `packages.publication`): the `@gcp-backstage` scope (#123); the npm organisation exists; publication (#41) needs the operator's approval. | LOT-029 |
| DEC-2 | For 0.1.0, is the unit of the matrix and of dormancy the API proxy per environment (proposed), or must it go down to the base path or to individual paths? | [0004](adr/0004-drift-and-dormancy-engine.md) | Proxy per environment in 0.1.0, base path as a later lot (proposed). **Decided 2026-11-30** on measurement: proxy per environment, no path suffix (ADR 0004 §2). | LOT-021, LOT-022 |
| DEC-3 | Should the plugin also read Apigee's native Spaces (`ApiProxy.space`) as a third source of Spaces, next to `spaces.json` and catalog annotations? | [0005](adr/0005-entity-model-and-annotations.md) | Not in 0.1.0 (proposed). **Decided 2026-11-30**: optional source, off by default, below `spaces.json`; new lot LOT-040 (`docs/DECISIONS.md`). | nothing |
| DEC-4 | When the optional provider creates catalog entities for proxies, should they be `Resource` entities of type `apigee-api-proxy` (proposed), or `API` entities? | [0005](adr/0005-entity-model-and-annotations.md) | `Resource` of type `apigee-api-proxy` (proposed). **Decided 2026-11-30** (`docs/DECISIONS.md`), with a configurable annotation key and the provider left off when entities exist. | LOT-016 |
| DEC-5 | Do you accept (a) four published packages instead of the two named in the brief: frontend, backend, `-common`, and a separate optional catalog module for the EntityProvider; and (b) the annotation prefix `apigee.googleapis.com/` instead of the `apigee.cloud.google.com/…` example of the brief? | [0001](adr/0001-architecture-and-package-layout.md) | Four packages and `apigee.googleapis.com/` (proposed, ADR 0001 and ADR 0005). | LOT-001 |

## Common definition of done

Every lot, in addition to its own list: tests written first and seen red for the right reason; `scripts/local-check.sh`
and CI green; docs made untrue by the change updated in the same PR (`Docs:` line); self-review against
`.harness/docs/LESSONS.md`; adversarial review by a model other than the author's, verdict posted on the PR; README
progress block regenerated; lots it unblocks moved to `status: ready`.
