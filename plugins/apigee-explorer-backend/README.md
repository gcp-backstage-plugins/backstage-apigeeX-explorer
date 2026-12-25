# @gcp-backstage/backstage-plugin-apigee-explorer-backend

Backend plugin of the Apigee explorer (New Backend System). It registers under the id `apigee-explorer` and answers `GET /api/apigee-explorer/health`.

`src/apigee/` holds the read-only Apigee Management API client (LOT-007, [ADR 0003](../../docs/adr/0003-apigee-data-access.md)): Application Default Credentials, a rate limiter that defaults to the configured Management limit, retries with jittered backoff, and only the allow-listed `GET` methods (never a key value map entry). `collectInventory` reads one organisation into the observed snapshot. No collector, schedule or route uses it yet (LOT-008).

`src/sources/` reads a contract document from a file or a URL and keeps the last valid one (LOT-033). `spaces.json` is its first user: read at start-up and then on the scheduler, in memory, by each instance ([where it is read from](../../HOW_TO_INTEGRATE.md#where-spacesjson-is-read-from)). No route serves it yet (LOT-011).

`src/sources/catalogAnnotations.ts` reads the [annotated entities](../../HOW_TO_INTEGRATE.md#spaces-from-catalog-annotations) of the catalog (LOT-034) with `catalogServiceRef` and gives, per organisation, the `annotations` input of `resolveSpaces` and the lifecycle exception claims, with warnings. What a claim changes is decided by `checkAnnotationClaims` once the proxies are placed: never use the raw claims. Read only, in memory, on each instance.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not published yet.
