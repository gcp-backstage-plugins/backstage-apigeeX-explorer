# @gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer

**Optional** catalog backend module: a `System` for each Space of `spaces.json` **that has a proxy**, and a `Resource`
(type `apigee-api-proxy`) for each proxy of it, so that the tab and the card appear without writing YAML
([ADR 0005](../../docs/adr/0005-entity-model-and-annotations.md) §3). **Leave it out when your catalog already has an
entity per proxy**: annotate those instead.

## Install

Add the package to your backend as in
[HOW_TO_INTEGRATE.md](../../HOW_TO_INTEGRATE.md#install-from-github), then:

```ts
backend.add(import('@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer'));
```

```yaml
apigeeExplorer:
  catalogProvider:
    enabled: true # off by default: installed, it adds nothing
    frequencyMinutes: 30
    emitUnassigned: false # true: the proxies in no Space too, owned by defaultOwner
    maxRemovalPercent: 20 # proposed default: see "What is removed"
    # defaultOwner: <owner-entity-ref>
```

No `catalog.rules` entry is needed: the entities were taken without any by the catalog backend of Backstage 1.57.4
(`@backstage/plugin-catalog-backend` 4.0.6 and `-node` 3.0.0, the versions of the release manifest
`v1/releases/1.57.4/manifest.json` of `backstage/versions`).

**Who sees the entities.** They are ordinary catalog entities: everyone who may read the catalog sees the proxy names,
the Spaces and their owners, **without** the permission `apigee-explorer.read`. If that is too much, keep the module
off, or restrict the entities with your catalog permission policy.

The module reads `GET /v1/inventory` of the backend plugin with a plugin-to-plugin token.

## What it emits

- One provider for each configured organisation, `apigee-explorer:<organisation>`. Its entities are in the namespace
  named after the organisation, with both `backstage.io/managed-by…` annotations set to that name.
- `System`: the Space id, `title`, `description`, owner and domain of `spaces.json`, annotated
  `apigee.googleapis.com/space`. An owner given as `team-a` is `group:default/team-a`.
- `Resource`: the proxy name, the Space owner, `spec.system`, annotated `apigee.googleapis.com/proxy-name`.
- Nothing is renamed: a name that is no entity name, or that another differs from only by case, is left out and listed
  in a warning, as is a Space without a usable owner. A Space known from catalog annotations only has its own `System`
  already: neither it nor its proxies are emitted.

## What is removed

**Only a complete, recent reading of a trusted configuration removes an entity**, and never most of them at once.

| Reading | What happens |
|---|---|
| Backend unreachable, `collecting`, `unavailable`, or data that changed between two pages | Nothing: the entities stay |
| An environment not read, a name Apigee does not list, an inventory that is old (`outdated`, `collector-off`, `last-run-failed`, `environments-stale`), `spaces.json` or the annotations not `ok` | What was read is added and updated; **nothing is removed**. The warning names the environments and the proxies |
| Complete, but it would remove more than `maxRemovalPercent` of this provider's entities (20; a small set may lose up to half, 5 at most), or it is empty | Added and updated; nothing is removed; the warning says how many and which |
| Complete and within the ceiling | The entities are replaced |

So a proxy deleted in Apigee and still named in `spaces.json` holds back **every removal** of its organisation until
the name is taken out of the file (additions and updates go on). An environment that always fails does the same.

**Above the ceiling, nothing is removed until somebody acts**: each run says so again and removes nothing, however
long that lasts. **Retiring a whole Space** often goes past it, so plan it: take the Space out of `spaces.json`, set
`maxRemovalPercent: 100`, restart, wait for one run (`frequencyMinutes`), check the catalog, then set the ceiling back
and restart. While it is 100 an empty reading removes everything.

To remove everything this module added: `enabled: false`, or uninstall it.

## Settings mistakes

The catalog **deletes** the entities of a provider that is no longer registered
([`catalog.orphanProviderStrategy`](https://backstage.io/docs/features/software-catalog/configuration/), `delete` by
default). So the providers stay registered, idle, unless the section says `enabled: false`: an error names a mistake in
`catalogProvider`, a section with no `enabled`, an unknown key that may be the section misspelt, or a fault in one
organisation. (The backend plugin reads no organisation while one is faulty, so nothing is read until it is fixed; the
entities stay.) `enabled` takes `true` or `false` written out: a `${VARIABLE}` gives a text, which is a mistake.

What still removes: `enabled: false`, uninstalling the module, removing or renaming an organisation, or a missing
`apigeeExplorer` section. When the list of organisations cannot be read, the module logs an error: set
`catalog.orphanProviderStrategy: keep` to keep the entities of an organisation that lost its provider.

An entity of the same reference from another location is not taken over: the catalog says so in its own log.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not
published yet. Not tried against a real Apigee organization.
