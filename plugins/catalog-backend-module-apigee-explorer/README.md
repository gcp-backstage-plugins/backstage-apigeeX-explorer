# @gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer

**Optional** catalog backend module: a `System` for each Space of `spaces.json` and a `Resource` (type
`apigee-api-proxy`) for each proxy of it, so that the tab and the card appear without writing YAML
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
    # defaultOwner: <owner-entity-ref>
catalog:
  rules:
    - allow: [Component, API, Resource, System, Location]
```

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

## When nothing changes

The entities are replaced only after a whole read of one state of the data with status `ok` **and a complete
inventory**. Backend unreachable, collecting, unavailable, or an environment that could not be read: a warning, and
the previous entities stay. So an environment that always fails freezes them.

An entity of the same reference from another location is not taken over: the catalog says so in its own log. An
organisation removed from the configuration leaves its entities to `catalog.orphanProviderStrategy` (removed by
default).

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not
published yet. Not tried against a real Apigee organization.
