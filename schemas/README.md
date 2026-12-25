# Schemas: the two files your CI produces

The plugin will read (planned: loading in LOT-033 and LOT-017) two JSON documents that **your** CI writes, in any
language and from any IaC tool. These schemas are the contract; `parseSpaces` and `parseDesiredState` validate them today. You never need the plugin's code to produce a valid file.

| File | What it says | Schema |
|---|---|---|
| `spaces.json` | which API proxies belong to which Space (a team or domain), and who owns it | [`spaces.schema.json`](spaces.schema.json) |
| `desired-state.json` | what your IaC intends to run in Apigee X, so the plugin can report every gap | [`desired-state.schema.json`](desired-state.schema.json) |

Both are JSON Schema **draft 2020-12**, generated from the Zod contracts of
`plugins/apigee-explorer-common/src/contracts/` (decision: [ADR 0002](../docs/adr/0002-contracts-first-schemas.md))
and committed here. A change to a contract without regenerating the files fails CI (`yarn schemas:check`).
**Do not edit the schema files by hand**: run `yarn schemas:generate`.

Backward compatible by construction: a minor only adds optional properties. The schemas are at **1.1**; a `"1.0"`
document is read as before.

**Upgrading.** A CI that validates with its own copy of the 1.0 schema rejects the properties of 1.1: update the copy
before writing one, and write `"schemaVersion": "1.1"` in a document that uses one.

## How to use them

1. Write the document, with `"schemaVersion": "1.1"` (`"1.0"` if it uses nothing from 1.1).
2. Validate it in your CI with any JSON Schema validator that supports draft 2020-12, against the schema file (for
   example `check-jsonschema --schemafile schemas/spaces.schema.json spaces.json`, or Ajv with its 2020 build).
3. The reader of the plugin applies the same rules, and more: `parseSpaces` and `parseDesiredState` (package
   `@gcp-backstage/backstage-plugin-apigee-explorer-common`) can be used now and refuse a bad document with the JSON pointer of each
   problem; nothing is half loaded. The Spaces resolver (`resolveSpaces`) is available in the same package. Loading the
   files in the plugin (LOT-033, LOT-017), the display and the drift report (LOT-018 and later) are planned, not
   shipped yet.

**Strict for you, tolerant for the plugin.** The schemas reject any property they do not define
(`additionalProperties: false`), so that a typo fails in your CI. The one place for your own data is the optional
`extensions` object, which the plugin never reads. A top-level `$schema` is also accepted, so that your editor can
find the schema; the plugin ignores it. The plugin accepts a document whose `schemaVersion` has a higher *minor* of
the same *major* than it knows (for example `1.9`): it ignores the properties it does not know and reports a warning
for each. In that case an unknown value of `coverage.resourceTypes` or of a flow hook `point` is set aside the same
way (for a hook, the whole hook, with a warning). A different major (`2.0`), a missing or malformed `schemaVersion`, a
document larger than 10 MB, or text that is not JSON is refused with an error that names the supported versions.

**The `$id` of the schemas** is
`https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/schemas/v1/<name>.schema.json`. It is an
identifier and does not serve the file. Nothing was published under the former `$id` (`francoisgn.github.io/...`). If
you copied a schema before and your validator or its cache looks it up by the former `$id` (a `$ref`, an Ajv
`getSchema` call), copy the new file and replace that `$id` with the new one. A document that names the former address
in `$schema` is still read.

## `spaces.json`

[Valid minimal example](examples/valid/spaces.minimal.json), [full example](examples/valid/spaces.full.json).

| Field | Required | Meaning |
|---|---|---|
| `$schema` | no | address of the JSON Schema, for editors; ignored by the plugin |
| `schemaVersion` | yes | `"1.1"` (or `"1.0"`); major 1, any minor |
| `spaces[]` | yes | the Spaces |
| `spaces[].id` | yes | unique, compared case-insensitively (`Orders` and `orders` collide, as catalog names do); becomes the name of the catalog `System` (1 to 63 characters, starting and ending with a letter or digit, `-`, `_` and `.` inside) |
| `spaces[].title` | yes | display name |
| `spaces[].owner` | yes | catalog entity reference of the owning team, `group:default/team-a`; a bare `team-a` is read as `group:default/team-a` |
| `spaces[].description` | no | text shown with the Space |
| `spaces[].domain` | no | catalog entity reference of a domain |
| `spaces[].proxies[]` | no | proxies of the Space, by `name`; an explicit name wins over a pattern |
| `spaces[].proxies[].lifecycleException` | no | class of dormancy exception, an opaque name you define in the plugin configuration |
| `spaces[].proxyPatterns[]` | no | patterns that add proxies to the Space, matched against the whole proxy name: `*` matches any run of characters (including none), every other character is literal, case-sensitive; `team-a-*`, `*-batch`, `pric*-api`; a pattern without `*` is an exact name. Enforced by the schema (`maxLength` 128 and a `pattern`): visible ASCII only (a restriction of this plugin), none of `? [ ] { } ( ) ! \ \| ^ $ +`, no whitespace, no `**`, at most 4 `*`, never a bare `*` |
| `spaces[].allowedEnvironments[]` | no | since 1.1: the environments the proxies of the Space may be deployed in, exact Apigee names, at least one, none twice; without it, no restriction. A deployment elsewhere is reported (the engine exists; the plugin does not show it yet). A proxy in a conflict between Spaces is not evaluated |
| `extensions` | no | your own data; never read |

A Space is **your** logical group, independent of the native Spaces of Apigee. A proxy named in two Spaces (or matched
by the patterns of two) is **not** an error of the file: the Spaces resolver (`resolveSpaces` of `@gcp-backstage/backstage-plugin-apigee-explorer-common`, not yet wired into the plugin UI)
reports a conflict and assigns it to neither. An explicit name wins over a pattern: a proxy named in Space A and matched
by a pattern of Space B is in A, without a conflict.

## `desired-state.json`

[Valid minimal example](examples/valid/desired-state.minimal.json) (the core set: proxy and shared-flow revision,
target server host, port and `tls.enabled`, key value map names), [full example](examples/valid/desired-state.full.json)
(every compared attribute).

**Declare what your IaC really holds, and nothing it cannot back.** Only identity fields are required: the document
header (`schemaVersion`, `generatedAt`, `generator`, `organization`), the environments with their `name`, and the
identity of each resource (`name`, or `point` for a flow hook). The root `environments` array is required (it may be empty). Every other attribute and every resource array
(`proxies`, `sharedFlows`, `targetServers`, `flowHooks`, `keyValueMaps`) is optional,
and **an omitted attribute is not managed**: it is not compared and is never a deviation. An omitted array means that
none of its items' attributes are compared. Declaring a guess would turn a gap in your export into false drift.

What stays a deviation, whatever the file says: a resource observed in Apigee that the file does not declare is
reported as `unmanaged`, unless you exclude it explicitly in the plugin configuration
(`apigeeExplorer.drift.exclusions[]`, with a reason); and a declared attribute whose value differs is `changed`.
`coverage` is informational: it never suppresses a finding. All comparisons are exact (case sensitive, no trimming, no
default-value equivalence); the two lists `tls.protocols` and `tls.ciphers` are compared element by element, order
included.

| Field | Required | Meaning |
|---|---|---|
| `schemaVersion`, `generatedAt` (RFC 3339), `generator`, `organization` | yes | header |
| `source.repository`, `source.revision` | no | where the state comes from; informational |
| `coverage.environments[]`, `coverage.resourceTypes[]` | no | what your export says it covers; informational only |
| `keyValueMaps[].name` | no | organization-scope key value map names (presence) |
| `apiProducts[]`: `name` (yes), `displayName`, `approvalType`, `environments[]`, `proxies[]`, `quota.limit`, `quota.interval`, `quota.timeUnit` | no | since 1.1: API products of the organization, compared only with `apigeeExplorer.drift.compareApiProducts` (off by default). `environments` and `proxies` are compared as sets. Operation groups and their quotas are not compared, and the finding of a product that has one says so (`notCompared`) |
| `environments[].name` | yes | environment name, listed once |
| `environments[].proxies[]`: `name` (yes), `revision`, `serviceAccount`, `sourceUrl`, `keyValueMaps[].name` | no | proxy deployments; `sourceUrl` (http or https) feeds the "IaC source" link and is not compared |
| `environments[].sharedFlows[]`: `name` (yes), `revision`, `serviceAccount` | no | shared-flow deployments |
| `environments[].targetServers[]`: `name` (yes) and the attributes in the table below | no | target servers |
| `environments[].flowHooks[]`: `point` (yes), `sharedFlow` | no | flow hooks; `point` is one of `PreProxyFlowHook`, `PostProxyFlowHook`, `PreTargetFlowHook`, `PostTargetFlowHook`; a hook declared without `sharedFlow` has its attachment not managed (nothing is compared); a hook point with nothing attached in Apigee is never reported |
| `environments[].keyValueMaps[].name` | no | environment-scope key value map names (presence) |
| `extensions` | no | your own data; never read |

`coverage.resourceTypes` takes `proxy`, `sharedFlow`, `targetServer`, `flowHook`, `keyValueMap`, `apiProduct`.

Key value map **entries** and the **content** of keystores and truststores (keys, certificates) are never read and
never compared; `keyStore`, `keyAlias` and `trustStore` are resource identifiers (strings).

### Compared attributes and the Apigee API field each one is compared with

| Contract attribute (per environment) | Apigee API field | Reference |
|---|---|---|
| `targetServers[].host` | `TargetServer.host` | [targetservers](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers) |
| `targetServers[].port` | `TargetServer.port` (1 to 65535) | same |
| `targetServers[].enabled` | `TargetServer.isEnabled` | same |
| `targetServers[].protocol` | `TargetServer.protocol` | same |
| `targetServers[].tls.enabled` | `sSLInfo.enabled` | same (`TlsInfo`) |
| `targetServers[].tls.clientAuthEnabled` | `sSLInfo.clientAuthEnabled` | same |
| `targetServers[].tls.ignoreValidationErrors` | `sSLInfo.ignoreValidationErrors` | same |
| `targetServers[].tls.enforce` | `sSLInfo.enforce` | same |
| `targetServers[].tls.protocols` | `sSLInfo.protocols` | same |
| `targetServers[].tls.ciphers` | `sSLInfo.ciphers` | same |
| `targetServers[].tls.keyStore` | `sSLInfo.keyStore` | same |
| `targetServers[].tls.keyAlias` | `sSLInfo.keyAlias` | same |
| `targetServers[].tls.trustStore` | `sSLInfo.trustStore` | same |
| `targetServers[].tls.commonName.value` | `sSLInfo.commonName.value` | same (`CommonName`) |
| `targetServers[].tls.commonName.wildcardMatch` | `sSLInfo.commonName.wildcardMatch` | same |
| `flowHooks[].point` | `FlowHook.flowHookPoint` | [flowhooks](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks) |
| `flowHooks[].sharedFlow` | `FlowHook.sharedFlow` | same |
| `proxies[].revision`, `sharedFlows[].revision` | `revision` of a deployment | [deployments.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.deployments/list) |
| `proxies[].serviceAccount`, `sharedFlows[].serviceAccount` (since 1.1) | `serviceAccount` of a deployment: the bare e-mail or `projects/-/serviceAccounts/<email>`, one account either way (that exact prefix is removed on both sides); a project id in place of `-` is a difference. Declared and not reported by Apigee: `unknown`, never in sync | [Deployment and `deploy`, REST API definition](https://apigee.googleapis.com/$discovery/rest?version=v1) |
| `apiProducts[].name`, `.displayName`, `.approvalType`, `.environments`, `.proxies` | `ApiProduct` fields of the same names | [apiproducts](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts) |
| `apiProducts[].quota.limit`, `.interval`, `.timeUnit` (strings) | `ApiProduct.quota`, `quotaInterval`, `quotaTimeUnit` | same |
| `keyValueMaps[].name` (organization, environment, proxy scope) | names from `keyvaluemaps.list` (never the entries) | [apis.keyvaluemaps.list](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.keyvaluemaps/list) |

Presence (an item's `name`, or a hook's `point`) is compared for every resource. The list of compared attributes is
the table of [ADR 0004](../docs/adr/0004-drift-and-dormancy-engine.md) section 5; a test keeps the schema and that
table identical.

## Rules that are not expressible in JSON Schema, enforced by the CLI

JSON Schema validates each value on its own. These rules compare values with each other, so a JSON Schema validator
**accepts** such a file; the plugin's reader refuses it, with the pointer of both occurrences (the message cites paths,
never the names from your file). The validation CLI (planned, LOT-025) will give your CI the same verdict; until it
ships, the reader (`parseSpaces`, `parseDesiredState` of `@gcp-backstage/backstage-plugin-apigee-explorer-common`) is the reference.
Names are compared exactly, except Space ids:

| Rule | File | Example (accepted by the schema, refused by the reader) |
|---|---|---|
| duplicate Space id: every `spaces[].id` is unique, **case-insensitive** | `spaces.json` | [`spaces.duplicate-space-id.json`](examples/invalid/semantic/spaces.duplicate-space-id.json), [`spaces.duplicate-space-id-case.json`](examples/invalid/semantic/spaces.duplicate-space-id-case.json) |
| environment listed twice: every `environments[].name` is unique | `desired-state.json` | [`desired-state.duplicate-environment.json`](examples/invalid/semantic/desired-state.duplicate-environment.json) |
| duplicate API product name | `desired-state.json` | [`desired-state.duplicate-api-product-name.json`](examples/invalid/semantic/desired-state.duplicate-api-product-name.json) |
| duplicate proxy name in one environment | `desired-state.json` | [`desired-state.duplicate-proxy-name.json`](examples/invalid/semantic/desired-state.duplicate-proxy-name.json) |
| duplicate shared flow name in one environment | `desired-state.json` | [`desired-state.duplicate-shared-flow-name.json`](examples/invalid/semantic/desired-state.duplicate-shared-flow-name.json) |
| duplicate target server name in one environment | `desired-state.json` | [`desired-state.duplicate-target-server-name.json`](examples/invalid/semantic/desired-state.duplicate-target-server-name.json) |
| duplicate key value map name in one list (organization, environment or proxy scope) | `desired-state.json` | [`desired-state.duplicate-key-value-map-name.json`](examples/invalid/semantic/desired-state.duplicate-key-value-map-name.json) |
| duplicate flow hook point in one environment | `desired-state.json` | [`desired-state.duplicate-flow-hook-point.json`](examples/invalid/semantic/desired-state.duplicate-flow-hook-point.json) |

The same proxy name in two environments is normal. Without these rules the expected value of a duplicated item would be
undefined for drift.

## Examples

- `examples/valid/`: one minimal and one full valid example per document. Both validators accept them.
- `examples/invalid/schema/`: one example per structural rule, including one per missing identity field. Both the
  schema and the reader refuse them.
- `examples/invalid/semantic/`: one example per rule of the table above.

Every example is tested against both the Zod contract and the committed schema. For `valid/` and `invalid/schema/` the
verdicts must agree. The `invalid/semantic/` examples differ on purpose: the schema accepts them and the reader refuses them.
