# 0005 — Entity model: a Space is a `System`, a proxy is a `Resource`; annotation prefix `apigee.googleapis.com/`

**Status:** Accepted — 2026-11-30 (operator, accepted at the merge of PR #72)

## Context

The UI is a tab on the entity that stands for a Space and a card on the entities that stand for an API. The plugin
must work in two situations: the adopter already has catalog entities (and only wants to link them), or has none
for Apigee (and wants them created from `spaces.json`).

Facts (read 2026-11-28):

- "A system … is a collection of resources and components that exposes one or several public APIs"; domains "group
  a collection of systems that share terminology"; "A group describes an organizational entity, such as … a team"
  ([System model](https://backstage.io/docs/features/software-catalog/system-model)).
- `System`: `spec.owner` required, `spec.domain` optional. `API`: `spec.type`, `spec.lifecycle`, `spec.owner` and
  **`spec.definition` required**. `Resource`: "the infrastructure a system needs to operate", `spec.type` and
  `spec.owner` required, `spec.system` optional. `Component`: `spec.type`, `spec.lifecycle`, `spec.owner` required.
  `metadata.name`: 1 to 63 characters, `[a-zA-Z0-9]` separated by `-`, `_` or `.`
  ([Descriptor format](https://backstage.io/docs/features/software-catalog/descriptor-format)).
- Annotation keys: optional prefix that "must be a lowercase domain name", a slash, a name; `backstage.io/` is
  reserved for Backstage core; annotations are for "linking to external systems" (same page).
- Well-known annotations use the domain of the external system, including an API host:
  `github.com/project-slug`, `sonarqube.org/project-key`, `graph.microsoft.com/tenant-id`
  ([Well-known annotations](https://backstage.io/docs/features/software-catalog/well-known-annotations)).
- Entities emitted by a provider "must include the `backstage.io/managed-by-location` and
  `backstage.io/managed-by-origin-location` annotations"; a `locationKey` resolves conflicts
  ([Custom entity providers](https://backstage.io/docs/features/software-catalog/external-integrations/entity-providers)).
- Apigee has its **own** feature named Spaces: "identity-based isolation and grouping of API resources within an
  Apigee organization", at most 20 per organisation, holding proxies, shared flows and API products; `ApiProxy` has
  a `space` field and `apis.list` a `space` filter
  ([Spaces overview](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/apigee-spaces-overview),
  [ApiProxy](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis)).
- The Apigee service is `apigee.googleapis.com`
  ([REST reference](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest)).

## Options

### What a Space maps to

1. **`System`** (chosen): a set of APIs behind one owner, with an entity page that takes tabs; matches the brief
   ("tab on System / Space").
2. **`Domain`**: larger than a team's set of APIs in the Backstage model; adopters use it above Systems. Kept as an
   optional `domain` property of a Space, not as the mapping.
3. **`Group`**: an organisational unit, not a set of software. A Space *has* an owner Group; it is not one.
4. **A custom kind `ApigeeSpace`**: needs a processor, custom pages and breaks every existing catalog view. Rejected.

### What a proxy maps to, when the provider creates entities

1. **`API`**: natural name, but `spec.definition` is required and the Management API metadata does not give one;
   a placeholder definition would be a false statement in the catalog. Rejected as the emitted kind.
2. **`Component`**: a proxy is deployed software, but `lifecycle` is required and unknown, and adopters usually
   model the backend service as the Component. Rejected.
3. **`Resource` of type `apigee-api-proxy`** (chosen): owner and system are all it needs; nothing is invented.

### Annotation prefix

1. **`apigee.googleapis.com/`** (chosen): the service name of the system the annotation links to, a lowercase
   domain, same pattern as `graph.microsoft.com/…`.
2. **`apigee.cloud.google.com/`**: not a name Google uses for the service; no advantage.
3. **`cloud.google.com/apigee-…`**: flat names under a prefix shared with every other Google Cloud product.
4. **`apigee.com/`**: the historic product domain, not the Apigee X API.
5. **A project-owned prefix** (`apigee-explorer.io/…`): no collision risk, but a domain nobody owns and less
   discoverable. Rejected; the collision risk with a future official plugin is accepted and listed below.

## Decision

1. **A product Space is a logical group defined by the adopter**, independent from Apigee's native Spaces. Sources,
   merged in this order (later wins per proxy, conflicts reported by the resolver of ADR 0004):
   1. catalog annotations on existing entities;
   2. `spaces.json` (ADR 0002).

   **Amended 2026-11-30:** native Apigee Spaces become an **optional third source**, **off by default** and ranked
   **below `spaces.json`** (a proxy named by both is placed by `spaces.json`, without a conflict). It can also supply
   the default owner, through an adopter-configured mapping. It is a new lot after M1 (LOT-040, issue #71); 0.1.0
   is unchanged. Its rank against the catalog annotations is fixed by LOT-040 (proposed: the lowest of the three).
   Reading it needs the plugin's role at organisation or project level, never per Space (ADR 0003 §9).
2. **Annotations** (the only ones the plugin reads):

   | Annotation | On | Value |
   |---|---|---|
   | `apigee.googleapis.com/organization` | any | Apigee organisation; optional when one organisation is configured |
   | `apigee.googleapis.com/space` | `System` | Space id: the Space tab shows on this entity, and only on `System` entities that carry it |
   | `apigee.googleapis.com/proxy-name` (**the key is configurable**, amended 2026-11-30; this is the default) | `API`, `Component`, `Resource`, `System` | one proxy name, or several separated by commas: on `API`, `Component` and `Resource` the card shows on this entity; on a `System` that carries `…/space`, the proxies are members of that Space (no card) |
   | `apigee.googleapis.com/lifecycle-exception` | `API`, `Component`, `Resource` | exception class (ADR 0004) |

   **The proxy-name key is a setting** (amended 2026-11-30, DEC-4): the card and the annotation source read the key
   the adopter configures, default `apigee.googleapis.com/proxy-name`, so that the card attaches to entities the
   adopter already has under in-house keys, without rewriting them (issue #70, extending LOT-015). The value format
   is unchanged; the key follows the Backstage rule for annotation keys; no company key is shipped (ADR 0007).

   **Annotation-only adoption** (no `spaces.json`): the `System` carries `…/space`; its proxies are those named by
   `…/proxy-name` on the System itself and on the entities whose `spec.system` is that System. The backend reads
   these from the catalog on a schedule (LOT-034) and ignores the entities emitted by its own provider, so the two
   never feed each other.
3. **Optional EntityProvider** (catalog module, ADR 0001), off unless installed and enabled, and **to be left off
   when the adopter already has an entity per proxy** (DEC-4, 2026-11-30). For each Space of
   `spaces.json` it emits a `System` (`metadata.name` = Space id, `title`, `description`, `spec.owner` = the Space
   `owner`, `spec.domain` when given, `metadata.links`), and for each proxy a `Resource` (`spec.type:
   apigee-api-proxy`, `spec.owner` = the Space owner, `spec.system` = the Space) with the annotations above. It
   never emits `Group`, `Domain`, `API` or `Component`: those stay the adopter's.
   - **Identities are scoped by organisation.** Backstage names are unique per kind within a namespace, and the
     namespace defaults to `default`
     ([descriptor format](https://backstage.io/docs/features/software-catalog/descriptor-format/)); a `locationKey`
     only decides which source may update an entity, it does not separate identities
     ([entity providers](https://backstage.io/docs/features/software-catalog/external-integrations/entity-providers/)).
     Every emitted entity therefore has `metadata.namespace` = the Apigee organisation name, a `System` is emitted
     per organisation in which its Space has proxies, and every `spec.system` is the full reference
     `system:<organization>/<space-id>`. The same Space id or proxy name in two organisations gives two distinct
     entities. An organisation name that is not a valid namespace (`[a-zA-Z0-9]` sequences separated by `-`, at most
     63 characters) is reported and nothing is emitted for it; it is never renamed.
   - **Every relation target is emitted as a full reference `kind:namespace/name`** (`spec.owner`, `spec.domain`,
     `spec.system`). Backstage resolves a shorthand reference by context: the default kind depends on the field
     (`Group` for `spec.owner`, `System` for `spec.system`, `Domain` for `spec.domain`) and the default namespace of
     these three fields is the referencing entity's own ("Same as this entity, typically `default`",
     [descriptor format](https://backstage.io/docs/features/software-catalog/descriptor-format/)), while references
     exchanged between systems "should always be complete"
     ([entity references](https://backstage.io/docs/features/software-catalog/references/)). Since emitted entities
     live in the organisation's namespace, a bare value would otherwise point into it. A bare value from
     `spaces.json` is normalised with the kind of the field (`group` for an owner, `domain` for a domain) and the
     namespace `default` unless the value names one: owner `team-a` becomes `group:default/team-a`, never
     `group:<organization>/team-a`.
   - **One provider instance per configured organisation**, each with its own stable `getProviderName`
     `apigee-explorer:<organization>`, and a `full` mutation per instance holding only that organisation's
     entities. A `full` mutation "replaces the entire bucket contents" of the provider instance, whose bucket is
     "identified by the stable name returned from getProviderName"; a `locationKey` is only "a conflict resolution
     key" and does not separate buckets
     ([entity providers](https://backstage.io/docs/features/software-catalog/external-integrations/entity-providers/)).
     One instance per organisation therefore means one organisation's run never removes another's entities, and an
     organisation whose inventory cannot be read keeps its previous entities while the others refresh. An
     organisation removed from (or renamed in) the configuration leaves an orphaned provider whose entities the
     catalog removes by default, unless the adopter sets `catalog.orphanProviderStrategy: keep`
     ([catalog configuration](https://backstage.io/docs/features/software-catalog/configuration/)). Each entity has
     `locationKey` `apigee-explorer:<organization>` and location annotations
     `apigee-explorer:<organization>` (corrected 2026-12-25, LOT-034: the annotation source ignores the entities so
     marked; a `url:` location could not be told apart from the adopter's own entities).
   - Proxy names that are not valid entity names are skipped and reported; nothing is silently renamed.
   - If an organisation's inventory cannot be read, its instance applies no mutation (the catalog keeps that
     organisation's previous entities).
   - Unassigned proxies are emitted only when `emitUnassigned: true`, with the configured default owner.
4. **Owner** is an entity reference (`group:default/<team>`) required for each Space in `spaces.json`; the UI's
   "Owner" action link goes to that entity.
5. **Action links** are built from URL templates in configuration (`apigeeExplorer.links.<name>`) with
   placeholders `{organization}`, `{environment}`, `{proxy}`, `{revision}`; the "IaC source" link is the
   `sourceUrl` of the desired state. **No URL template ships in code** (ADR 0007): a link whose template is not
   configured is not rendered. Templates must be `https:` and may use placeholders only in the path and query.
6. The UI always says "Space" for the product concept and "Apigee Space" for the native one.
7. **Syntax of `proxyPatterns`** (amended 2026-11-30, LOT-009, issue #16; ADR 0002 left it to the resolver). The
   simplest option that covers "the proxies of a team, by name prefix or suffix". **The syntax is shared with the
   exclusion patterns of the drift engine** (ADR 0004, ADR 0007): one syntax for the adopter to learn, one
   implementation (`compileNamePattern` and `matchesNamePattern` of `-common`), which the drift lot reuses.
   - `*` matches any run of characters, including none; **every other character is literal**; matching is exact,
     case-sensitive and on the whole name; a pattern without `*` is an exact name.
   - **Visible ASCII only**: a restriction of this plugin, not a documented Apigee rule (no Apigee character set has
     been verified). Excluded: whitespace, control and Unicode format characters (such as U+200B, invisible in a
     review), and `? [ ] { } ( ) ! \ | ^ $ +` (they mean something in other glob or regular expression dialects, so
     accepting them as literals would be ambiguous for the reader of the file).
   - Also refused: an empty pattern; `**` (adjacent wildcards); more than 4 wildcards; more than 128 characters; a
     pattern with no literal character. A bare `*` claims every name: a Space refuses it (two such Spaces would
     conflict on every proxy); a caller may accept it explicitly (`allowMatchAll`; the drift exclusions do, only with
     their own acknowledgement flag, ADR 0004).
   - **Expressed in the JSON Schema** (`maxLength: 128` and one `pattern`), so that any validator in the adopter's CI
     refuses a bad pattern, and by the reader (`parseSpaces`) with the JSON pointer of the pattern, never quoting it.
     The regular expression of the schema and the code are built from the same constants; a test checks that they
     agree. Nothing of this syntax remains outside the schema.
   - **Linear time, no ReDoS**: no regular expression is built from a pattern to match names (the one of the schema
     only validates the pattern). The literal pieces between wildcards are looked up in order, leftmost first, which
     is complete for this grammar; there is no backtracking, and with the two bounds above the work is at most the
     length of the name times 128.
   - Options not taken: `?` and character classes (more to specify and to document, no need identified in the first
     measurements); `**` as a separate wildcard (nothing for it to do beside `*`, a name is one string); regular
     expressions (ReDoS, and an escape syntax for adopters); case-insensitive matching (proxy names are matched
     exactly everywhere else in the plugin, ADR 0004 §5). A superseding amendment can add `?` later without breaking
     a file, because it is refused today.
   - A tightening of the contract, not a loosening: a `spaces.json` that held a pattern with one of the rejected
     characters, valid before this amendment, is now refused; the contract had left the syntax open, and the plugin
     is pre-alpha.
   - Resolver output (LOT-009): `{ bySpace, unassigned, conflicts, warnings }`, sorted and independent of the order
     of the inputs, except that a warning carries the JSON pointer of its pattern. `bySpace` is a list of
     `{ id, declared, proxies }` (a Space known only from annotations has `declared: false`), and each proxy is
     `{ name, source }` with `source` one of `name`, `pattern`, `annotation` (LOT-040 adds `native`), so that the UI
     can say why a proxy is in a Space. A pattern that matches no proxy is a warning (code and pointer, not the
     pattern), not an error. Ties between ids that differ only in case are broken on the raw spelling, then on the
     source. Sources are **layers** of claims, the first layer with a claim on a proxy decides and a conflict inside
     it stops the fall-through: names of `spaces.json`, its patterns, annotations; the optional native source (§1,
     LOT-040) is one more layer, its rank set by that lot.

## Consequences

- Adopters with a mature catalog add two annotations and install no provider; adopters with nothing get Systems and
  Resources from one JSON file.
- API entities with real OpenAPI definitions remain possible: the adopter owns them and links them by annotation.
- `Resource` entities for hundreds of proxies appear in the catalog; the provider is opt-in for that reason.
- If Google or the Backstage community later publishes annotations under `apigee.googleapis.com/` with other
  meanings, a superseding ADR renames ours and the reader accepts both for a deprecation period.

## Open questions

- *Closed 2026-11-30:* **native Apigee Spaces as a third source** (operator, DEC-3 #4): reading `ApiProxy.space`
  gives Spaces with no file to maintain. Decided: an optional source, off by default, below `spaces.json`, also able
  to supply the default owner; not in 0.1.0; new lot LOT-040 (#71). The naming collision is handled by the UI rule
  of §6 ("Space" and "Apigee Space").
- *Closed 2026-11-30:* **`Resource` versus `API`** for provider-emitted proxies (operator, DEC-4 #5): the provider
  emits `Resource` of type `apigee-api-proxy`; the card attaches to existing `API` and `Component` entities through
  the configurable annotation key.
- Console deep-link patterns for a proxy, an environment and a deployment: not documented on the pages read. They
  are adopter configuration (ADR 0007); if a maintainer verifies a pattern on a real console (LOT-015), it is shown
  as a commented example in `templates/app-config.example.yaml`, never as a default in code.
- *Closed 2026-11-28:* **annotation prefix** `apigee.googleapis.com/` instead of the brief's
  `apigee.cloud.google.com/…` (operator, DEC-5, #6).
- **Systems for an adopter that already has one entity per proxy** (new, 2026-11-30): the Space tab needs a `System`
  that carries `…/space`; the first use case has a single platform `System`, not one per Space. Whether such an
  adopter writes those Systems by hand or the provider may emit Systems only (no `Resource`) is for LOT-016 and the
  integration guide to settle, with the operator.

## Measurements of the first use case (2026-11-30)

Source: the measurements M2, M3 and M4 of [FIRST-USE-CASE.md](../FIRST-USE-CASE.md), taken on the first real use
case (orders of magnitude only, ADR 0007).

**M4, the catalog.** The first adopter's catalog already holds one `kind: API` entity per proxy, emitted by its own
CI, in the `default` namespace, and one `System` entity for the platform. The owners are a few groups. The
annotation keys are in-house, under the company's own domain prefix; there is no `apigee.googleapis.com/*`
annotation yet. **DEC-4 decided 2026-11-30:**

- the optional provider emits `Resource` (type `apigee-api-proxy`), as §3 says, and is **off when the adopter already
  has entities**;
- the card attaches to existing `API` and `Component` entities;
- the annotation key the card reads is **configurable**, default `apigee.googleapis.com/proxy-name` (§2 amended):
  issue #70, extending LOT-015 (#24); the annotation source of LOT-034 reads the same setting.

What it changes: the entity-identity risk that froze LOT-016 (namespace = organisation, `Resource` versus `API`) is
settled for the emitted kind. For this adopter the provider is not enabled, so no entity is orphaned by a later
rename. The prefix `apigee.googleapis.com/` stays the default and is not imposed on existing entities. The open
question "Systems for an adopter that already has one entity per proxy" is new.

**M3, native Spaces.** Native Apigee Spaces are used for a minority of proxies (about 1 in 8) and for some shared
flows; the rest are grouped logically in a Git-managed `spaces.json`; the operator is moving to one native Space per
team as the IAM boundary. **Decision 2026-11-30** (`docs/DECISIONS.md`, `spaces.native-source`): native Spaces become
an optional grouping source, off by default and below `spaces.json` in precedence; they can supply the default
owner; a new lot after M1, LOT-040 (#71); 0.1.0 unchanged (§1 amended). Facts from the official documentation:

- a Space holds proxies, shared flows and API products only, 20 Spaces at most per organisation
  ([Spaces overview](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/apigee-spaces-overview));
- Space roles do not grant deploy, which needs environment-level admin; a list without a Space filter returns the
  resources in no Space and those in the Spaces the principal can access
  ([manage Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/manage-space-resources));
- resources can be moved between Spaces with a `:move` method
  ([move Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/move-space-resources));
- Terraform `google_apigee_space` exists from google provider 7.28.0
  ([provider changelog](https://raw.githubusercontent.com/hashicorp/terraform-provider-google/v8.0.0/CHANGELOG.md)),
  but `google_apigee_api` has no `space` argument (checked on its documentation at v7.28.0, which lists `name`,
  `org_id`, `config_bundle` and computed attributes only:
  [apigee_api](https://raw.githubusercontent.com/hashicorp/terraform-provider-google/v7.28.0/website/docs/r/apigee_api.html.markdown));
- `apigeecli` supports `--space` on import and move
  ([apigeecli docs](https://github.com/apigee/apigeecli/tree/main/docs)).

None of these changes the entity model: a product Space stays a `System` (Decision, "What a Space maps to").

**M2, the identity caveat.** With an organisation-level read identity every deployed proxy appears in `apis.list`;
a list without a Space filter returns the resources in no Space and those in the Spaces the principal can access
([manage Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/manage-space-resources)).
So the native-Spaces source works only when the role is granted at organisation or project level, never per Space;
otherwise coverage becomes partial (ADR 0003 §9). The UI says "Apigee Space" for a native one (§6).

## Amendment 2026-12-25 (LOT-034, issue #19): how the catalog is read

- **API:** `catalogServiceRef` of `@backstage/plugin-catalog-node`, method `queryEntities`, with
  `auth.getOwnServiceCredentials()`
  (`plugins/catalog-node/src/catalogService.ts` of `backstage/backstage` at v1.57.4;
  [auth service](https://backstage.io/docs/backend-system/core-services/auth)). The filter asks for the annotation keys
  of §2 (`CATALOG_FILTER_EXISTS` of `@backstage/catalog-client`), 500 entities a page, at most 50 000.
- **Accepted** (`docs/DECISIONS.md` › `annotations.lifecycle-exception`, `deps.catalog-node`): lifecycle exceptions
  of annotations are taken only with `apigeeExplorer.annotations.lifecycleExceptions: true`, off by default (ADR 0004,
  amendment LOT-034); the catalog is read with `@backstage/plugin-catalog-node`.
- **Proposed, awaiting the operator:**
  - the organisation annotation is required, with several organisations, on an entity **that names proxies**; a `System`
    without it and without proxy names still declares its Space;
  - with the setting on, an exception counts only for a proxy placed in the entity's own Space, and two different
    classes there give none (`checkAnnotationClaims` of `-common`);
  - the refresh period is `schedules.spaces`, shared with `spaces.json`.

## Amendment 2026-12-28 (LOT-015, issue #24): the action links

- **No console URL pattern was verified** on a real console: none is shown, the example keeps placeholders.
- The browser builds the links from `apigeeExplorer.links`, which is therefore given to the frontend (ADR 0007 §1).
- A template names its host outright; a value goes into the path or a query value only, percent-encoded.
- A template using `{environment}` or `{revision}` is shown per deployment, the others per proxy. Shared flows get none.
- The "IaC source" link is the drift one (#29); the owner link goes to the catalog page of the Space's owner.

## Amendment 2026-12-28 (LOT-016, issue #25): what the provider removes

- Only a complete, recent reading removes an entity; a partial or old one adds and updates. One run removes at most
  `catalogProvider.maxRemovalPercent` of its entities, and an empty reading removes nothing unless that is 100
  (**proposed**, default 20).
- A mistake in the settings leaves the providers registered and idle, so that the catalog deletes nothing.

**Proposed, awaiting the operator** (open question "Systems for an adopter that already has one entity per proxy"): a
later option of the provider, "Systems only", off by default, that emits the `System` of each Space with
`apigee.googleapis.com/space` and no `Resource`. Not built.

