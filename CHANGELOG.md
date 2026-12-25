# Changelog

Changes an adopter has to know about. Nothing is released yet: entries are by pull request.

## Unreleased

- **The backend reads the software catalog** (#19). With `apigeeExplorer.organizations` set, the upgrade makes it query,
  with its own service credentials and on `schedules.spaces`, the entities that carry an `apigee.googleapis.com/`
  annotation ([playbook](HOW_TO_INTEGRATE.md#spaces-from-catalog-annotations)). Read only; nothing to grant in Google
  Cloud.
