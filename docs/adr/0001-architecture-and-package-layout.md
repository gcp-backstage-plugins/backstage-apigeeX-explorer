# 0001 — Architecture and package layout: four packages, New Backend System only

**Status:** Accepted — 2026-11-28 (operator, #6 DEC-5)

## Context

The product is a Backstage plugin that explores, audits and helps clean up Apigee X organisations: Spaces, a
cross-environment matrix, IaC drift, dormant proxies, action links. It is open source (Apache-2.0), generic, and
must be installable by a coding agent in any company.

Facts that constrain the layout (read 2026-11-28):

- Backend plugins and modules are created with `createBackendPlugin` / `createBackendModule` from
  `@backstage/backend-plugin-api`
  ([Building backend plugins and modules](https://backstage.io/docs/backend-system/building-plugins-and-modules/index)).
- "Extension points for a given plugin are also only accessible to modules that extend that same plugin"
  ([Extension points](https://backstage.io/docs/backend-system/architecture/extension-points)). An `EntityProvider`
  is registered through `catalogProcessingExtensionPoint` from `@backstage/plugin-catalog-node`, in a module whose
  `pluginId` is `'catalog'`
  ([Custom entity providers](https://backstage.io/docs/features/software-catalog/external-integrations/entity-providers)).
  So the provider **cannot** live inside a backend plugin whose id is `apigee-explorer`.
- Package roles of the Backstage CLI: `frontend-plugin`, `backend-plugin`, `common-library` ("Isomorphic library for
  use by other packages"), `node-library`, `web-library`, `backend-plugin-module`
  ([Build system](https://backstage.io/docs/tooling/cli/build-system)).
- Published packages carry `backstage.role`, `backstage.pluginId`, `backstage.pluginPackages`; recommended names are
  `<prefix>-plugin-<pluginId>`, `<prefix>-plugin-<pluginId>-backend`, `-common`, and
  `<prefix>-plugin-<pluginId>-backend-module-<name>`, with "a unique organization prefix"
  ([Package metadata](https://backstage.io/docs/tooling/package-metadata)).
- Plugin and module ids are kebab case: "letters, digits, and dashes, starting with a letter"
  ([Naming patterns](https://backstage.io/docs/backend-system/architecture/naming-patterns)).
- "The new frontend system framework is stable as of version 1.0" of `@backstage/frontend-plugin-api` and related
  packages; entity tabs are `EntityContentBlueprint` from `@backstage/plugin-catalog-react/alpha`; the `yarn new`
  template still targets the legacy frontend system
  ([Frontend system](https://backstage.io/docs/frontend-system/),
  [Building frontend plugins](https://backstage.io/docs/frontend-system/building-plugins/index)).
- Backend routes are protected by default: "The default auth policy requires all requests to be authenticated with
  either user or service credentials"; a plugin calls another with `auth.getPluginRequestToken`
  ([Auth service](https://backstage.io/docs/backend-system/core-services/auth)).
- Latest Backstage main-line release when this was written: v1.57.4
  ([releases](https://github.com/backstage/backstage/releases)).
- Prior art exists on npm (`@andythehood/plugin-apigee`, `@andythehood/catalog-backend-module-apigee`, per
  [pkgstats](https://www.pkgstats.com/pkg:@andythehood/plugin-apigee)); it covers catalog import and pages, not
  drift, dormancy or the agent-ready contracts. Its maintenance state was not assessed.

## Options

1. **Two packages (frontend + backend), as the brief names them.** Smallest surface. The request/response types,
   the Zod schemas and the engines would be duplicated, or imported from the backend into the browser bundle; the
   validation CLI for adopters would pull the whole backend; and the EntityProvider would have to ship as a
   `catalog` module inside the backend package (the drawback of option 2). Rejected.
2. **Three packages (frontend, backend, `-common`), provider registered from the backend package.** Possible: a
   package can export several features. But a module of `catalog` shipped inside the backend plugin package has two
   plugin ids for one `backstage.pluginId` field, and adopters who do not want generated entities still install its
   code. Rejected, kept as the fallback if the operator wants fewer packages (Open questions).
3. **Four packages: frontend, backend, `-common`, catalog backend module** (chosen). Each package has one role;
   the catalog module is optional.
4. **Five packages, adding `-node`** to share the Apigee client between the backend plugin and the catalog module.
   Two Apigee clients in one backend means two caches and two consumers of the same quotas (ADR 0003). Rejected:
   the module reads the inventory from the backend plugin over HTTP instead.
5. **Supporting the legacy backend system** (`createRouter` wiring). Doubles the wiring and the tests for a system
   Backstage is leaving. Rejected.

## Decision

1. **Yarn workspace at the repository root**, Backstage CLI build (`backstage-cli package build`, roles above),
   `backstage.json` pins the Backstage release the repository is built against. No full Backstage app is committed:
   each plugin package has its own `dev/` entry for local runs (demo mode, LOT-012).
   Nothing adopter-specific is committed (ADR 0007).
2. **Plugin id: `apigee-explorer`.** Single configuration root: `apigeeExplorer` (ADR 0007).
3. **Packages** (directory → role):

   | Directory | Role | Contains |
   |---|---|---|
   | `plugins/apigee-explorer` | `frontend-plugin` | Space tab on `System`, card on `API` / `Component` / `Resource`, matrix, badges, API client |
   | `plugins/apigee-explorer-backend` | `backend-plugin` | Apigee Management + Analytics client, scheduled collectors, snapshot store, REST API |
   | `plugins/apigee-explorer-common` | `common-library` | Zod contracts and inferred types, API DTOs, **pure** engines (spaces resolver, matrix builder, drift, dormancy), permissions |
   | `plugins/catalog-backend-module-apigee-explorer` | `backend-plugin-module` (`pluginId: 'catalog'`, `moduleId: 'apigee-explorer'`) | Optional `EntityProvider` (ADR 0005); gets the inventory from the backend plugin with a plugin-to-plugin token |

   A `-common` package **is** warranted: the contracts (ADR 0002) are needed by the backend, by the validation CLI
   that adopters run in CI (LOT-025), and their types by the frontend; the engines (ADR 0004) are pure and
   isomorphic, so they are tested without Backstage and reusable in the CLI.
4. **New Backend System only**; every package exports its feature as the default export.
5. **Frontend**: the plugin targets the new frontend system (`createFrontendPlugin`, entity content and card
   blueprints) and also exports plain components (`EntityApigeeExplorerContent`, `EntityApigeeExplorerCard`) for
   apps still on the legacy frontend system. All logic sits in components and hooks shared by both.
6. **npm names (amended 2026-12-23, #123):** `@gcp-backstage/backstage-plugin-apigee-explorer`,
   `@gcp-backstage/backstage-plugin-apigee-explorer-backend`,
   `@gcp-backstage/backstage-plugin-apigee-explorer-common`,
   `@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer`: the suite's npm scope
   (`docs/DECISIONS.md` › `packages.npm-scope`, `packages.publication`). The packages stay `private: true` and nothing
   is published without the operator's approval (#41); the npm organisation `gcp-backstage` exists since 2026-12-23.
   This replaces the unscoped names first
   proposed here.
7. Non-code deliverables at the root: `schemas/` (generated, committed), `templates/`, `fixtures/` (synthetic
   Apigee organisation used by tests and demo mode), `docs/`.

## Consequences

- The frontend never imports the backend; both import `-common`. A lint rule enforces it (LOT-001).
- The catalog module depends on the backend plugin being installed and reachable; when it is not, the provider logs
  a warning and keeps the previous entities (no `full` mutation with an empty list).
- Four packages are versioned and published together (ADR 0006, LOT-029).
- Two frontend wirings to keep working; LOT-013 tests both.

## Open questions

- **Four packages instead of the two of the brief** (operator, DEC-5): accept, or fall back to option 2.
- **npm scope:** answered on 2026-12-23 (point 6, #123).
- The exact convention for exposing a new-frontend-system plugin and legacy components from one package (root vs
  `/alpha` entry point) was not found on the pages read; LOT-013 settles it against the Backstage release pinned in
  `backstage.json` and cites the page.
- Whether `EntityCardBlueprint` exists under that name and its `filter` option: not on the pages read; same lot.

## Amendment (LOT-001, 2026-11-28): generator state at Backstage 1.57.4

`backstage-cli new` of the release pinned in `backstage.json` (1.57.4, `@backstage/cli-module-new` 0.1.9) now
generates `frontend-plugin` on the **new** frontend system (`createFrontendPlugin`, `PageBlueprint`); the legacy
wiring is a separate `legacy-frontend-plugin` template, and the `backend-plugin` template uses
`createBackendPlugin` (New Backend System). The statement above that the template "still targets the legacy
frontend system" is out of date for this release. The scaffold keeps the generated roles, `pluginId` and metadata,
strips the demo (todo) code, and keeps no `createRouter`-only export. `catalog-backend-module-apigee-explorer`
carries `pluginPackage: "@backstage/plugin-catalog-backend"` as the generator writes it for a module of `catalog`
([Package metadata](https://backstage.io/docs/tooling/package-metadata)).

Sources, read on 2026-11-28 at the tag `v1.57.4` of `github.com/backstage/backstage` (`packages/cli-module-new` is
version 0.1.9 there):
- `frontend-plugin` on the new frontend system, `createFrontendPlugin` and `PageBlueprint`:
  [`src/plugin.tsx.hbs`](https://github.com/backstage/backstage/blob/v1.57.4/packages/cli-module-new/templates/frontend-plugin/src/plugin.tsx.hbs).
- `legacy-frontend-plugin` as a separate template:
  [`package.json.hbs`](https://github.com/backstage/backstage/blob/v1.57.4/packages/cli-module-new/templates/legacy-frontend-plugin/package.json.hbs).
- `backend-plugin`, `createBackendPlugin`:
  [`src/plugin.ts.hbs`](https://github.com/backstage/backstage/blob/v1.57.4/packages/cli-module-new/templates/backend-plugin/src/plugin.ts.hbs).
- `pluginPackage` of a module of `catalog`:
  [`catalog-provider-module/package.json.hbs`](https://github.com/backstage/backstage/blob/v1.57.4/packages/cli-module-new/templates/catalog-provider-module/package.json.hbs)
  (`@backstage/plugin-catalog-backend`).

The import boundaries of the Consequences are enforced by `scripts/eslint-import-boundary.cjs` in each package's
`.eslintrc.js`: `no-restricted-imports` (static imports, `export … from`) and `no-restricted-syntax` (`import()`, `require()` and
`import x = require()`, with a string literal or an expression-free template literal as specifier). Not caught: a
specifier computed at run time (variable, template with an expression, concatenation), `require.resolve`,
`module.require`. `plugins/apigee-explorer/src/importBoundary.test.ts` proves the frontend rule fails on each form. `-common` forbids every `@backstage/plugin-*` except `-common` (role
`common-library`; frontend plugins have no name suffix, `-react` is `web-library`, `-node` is `node-library`), proved by
`plugins/apigee-explorer-common/src/importBoundary.test.ts`.


## Amendment (LOT-013, 2026-12-25, issue #22): one entry point for both frontend systems

- **One entry point, the package root.** The default export is the plugin of the new frontend system
  (`createFrontendPlugin`); the legacy frontend system takes the named exports `EntityApigeeExplorerContent`,
  `EntityApigeeExplorerCard`, `isApigeeExplorerAvailable` and `apigeeExplorerLegacyPlugin`. No `/alpha` entry point of
  this package (the layout of the GCA plugin of the suite).
- **Blueprints** of `@backstage/plugin-catalog-react/alpha`: `EntityContentBlueprint` (`path`, `title`, `filter`,
  `loader`) and `EntityCardBlueprint` (`filter`, `loader`), both taking a function as `filter`, as their declarations
  in the installed package say (`dist/alpha.d.ts` of `@backstage/plugin-catalog-react` 4.x;
  [Frontend system](https://backstage.io/docs/frontend-system/)). This closes the two open questions above.
- **UI** with `@backstage/ui` (issue #129), a peer dependency. `gcp-core-react` is not a dependency of this repository.
- **Accepted** (`docs/DECISIONS.md` › `ui.explorer-page`, `deps.backstage-ui-packages`): besides the tab and the card,
  the plugin has a page, `/apigee-explorer`, with an entry in the menu, and depends on `@backstage/ui`,
  `@backstage/plugin-catalog-react`, `@backstage/catalog-model` and `@backstage/core-plugin-api`.
