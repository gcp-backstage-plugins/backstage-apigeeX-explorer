# @gcp-backstage/backstage-plugin-apigee-explorer-common

Isomorphic package shared by the frontend, the backend and the catalog module: contracts, DTOs and pure engines live here.

- `src/config/`: the validated reader of the `apigeeExplorer` configuration.
- `src/contracts/`: the two public documents, `spaces.json` and `desired-state.json`. The Zod schemas are the authoring
  source (ADR 0002); `parseSpaces` and `parseDesiredState` read a document into typed data with warnings, or into
  located errors; `generateContractSchemas` produces the JSON Schemas committed in `schemas/` (`yarn schemas:generate`,
  `yarn schemas:check`). `DESIRED_STATE_COMPARED_RESOURCES` is the table of compared attributes shared with the drift
  engine.
- `src/engine/`: pure engines. `checkAllowedEnvironments` reports the deployments of a proxy outside the
  `allowedEnvironments` of its Space.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not published yet.
