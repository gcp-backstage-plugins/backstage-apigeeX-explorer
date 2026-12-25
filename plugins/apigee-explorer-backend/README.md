# @gcp-backstage/backstage-plugin-apigee-explorer-backend

Backend plugin of the Apigee explorer (New Backend System). It registers under the id `apigee-explorer` and serves a read-only API under `/api/apigee-explorer/v1`.

## Install

```ts
backend.add(import('@gcp-backstage/backstage-plugin-apigee-explorer-backend'));
```

The routes, the permission `apigee-explorer.read` and the states of an answer: [HOW_TO_INTEGRATE.md › The read API](../../HOW_TO_INTEGRATE.md#the-read-api). The contract is [`openapi.json`](openapi.json), generated from the Zod schemas of `-common` (`yarn openapi:generate`, checked by `yarn check:generated`). `src/router.ts` serves what `src/service/` derives from the stored snapshot and the two sources, computed again only when the stored row or a source changes.

`src/service/drift.ts` (LOT-019) runs the drift engine of `-common` on the stored snapshot and the desired state, keeps the report in `apigee_drift_reports` and serves it while it matches what is held; the task `drift` does the same every minute.

`src/apigee/` holds the read-only Apigee Management API client (LOT-007, [ADR 0003](../../docs/adr/0003-apigee-data-access.md)): Application Default Credentials, a rate limiter that defaults to the configured Management limit, retries with jittered backoff, and only the allow-listed `GET` methods (never a key value map entry). `collectInventory` reads one organisation into the observed snapshot. The inventory collector below is its user.

`src/sources/` reads a contract document from a file or a URL and keeps the last valid one (LOT-033). `spaces.json` is its first user: read at start-up and then on the scheduler, in memory, by each instance ([where it is read from](../../HOW_TO_INTEGRATE.md#where-spacesjson-is-read-from)).

`src/sources/desiredState.ts` (LOT-017) reads the desired state of each organisation through the same document source, checks it is that organisation's and ages it with `desiredStateAge` of `-common`, the rule the drift engine uses. The organisations are read side by side, each with its own time limit; an export that cannot be used never replaces the good one.

`src/sources/catalogAnnotations.ts` reads the [annotated entities](../../HOW_TO_INTEGRATE.md#spaces-from-catalog-annotations) of the catalog (LOT-034) with `catalogServiceRef` and gives, per organisation, the `annotations` input of `resolveSpaces` and the lifecycle exception claims, with warnings. What a claim changes is decided by `checkAnnotationClaims` once the proxies are placed: never use the raw claims, and pass it `apigeeExplorer.annotations.lifecycleExceptions` (off by default). Read only, in memory, on each instance.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not published yet.

## Inventory collector and snapshot store (LOT-008)

The scheduler task `inventory` (global scope, every `schedules.inventory.frequencyMinutes`) reads each configured organisation and stores it. One instance collects at a time (PostgreSQL advisory lock). A run that fails keeps the previous snapshot (and the revisions it had read, in the cache). An environment the organisation does not have (404), or whose reads are refused, fail or time out, is left out, keeps what was stored of it, flagged stale with its date, and the reason class; when no environment can be read and one was refused or failed, the run fails. An inventory with nothing in it that would replace one with content is stored with `coverage: partial` and a warning. A database that cannot be used stops the collector, not Backstage. Nothing is collected in demo mode, with an invalid `organizations` or `apigee` section, or when the database is not PostgreSQL; what is already stored is served all the same.

Migrations (`migrations/`, forward only, never edit a released one) run at start, unless `backend.database.migrations.skip` is set: then the missing ones are logged and nothing is collected.

| Table | Holds | Kept |
|---|---|---|
| `apigee_snapshots` | One row per organisation: `data`, the JSON of the latest snapshot and of the stale environments (at most 32 MiB), `format_version`, `collected_at` | Replaced by each successful or partial run; the row of an organisation removed from the configuration stays |
| `apigee_revision_metadata` | Base paths, shared flows and target servers of a proxy revision | Served for 24 hours, removed after 7 days |
| `apigee_collector_runs` | Per run and organisation: start, end, status (`running`, `succeeded`, `partial`, `failed`, `skipped` when a newer collection was already stored), error class, API calls, warnings (they name proxies and environments) | 30 days, the last one of each organisation always |

`partial` means an environment could not be read or the snapshot's `coverage` is not `complete`. A reader takes the JSON as stored: a field added by a later release is neither required nor dropped.
