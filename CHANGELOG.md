# Changelog

Changes an adopter has to know about. Nothing is released yet: entries are by pull request.

## Unreleased

### Read this before upgrading: the backend now calls Apigee and uses its database (#145)

Until now the backend plugin only checked its configuration. **With `apigeeExplorer.organizations` set, the upgrade
makes it read those Apigee organisations on a schedule and store the result**, with no other switch. Before you
upgrade ([playbook](HOW_TO_INTEGRATE.md#upgrading-to-the-inventory-collector)):

- **Grant** the backend's identity the read permissions of
  [phase 4](HOW_TO_INTEGRATE.md#phase-4-iam) on each organisation, and give it Application Default Credentials.
- **Database:** `backend.database` must be PostgreSQL. The plugin creates three tables at start, so its database user
  needs what Backstage needs for any plugin database. With SQLite (or another client) the backend starts, the plugin
  logs why, and nothing is collected.
- **To upgrade without collecting:** remove `apigeeExplorer.organizations`, or set `apigeeExplorer.demo: true`.
- A database that cannot be reached or migrated does not stop Backstage: the plugin logs it and collects nothing until
  the next restart.

### The backend reads the software catalog (#19)

With `apigeeExplorer.organizations` set, the upgrade makes it query,
with its own service credentials and on `schedules.spaces`, the entities that carry an `apigee.googleapis.com/`
annotation ([playbook](HOW_TO_INTEGRATE.md#spaces-from-catalog-annotations)). Read only; nothing to grant in Google
Cloud. Lifecycle exceptions set by annotation are ignored unless `apigeeExplorer.annotations.lifecycleExceptions` is
`true`.
