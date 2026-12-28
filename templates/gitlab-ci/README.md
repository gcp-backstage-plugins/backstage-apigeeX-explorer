# GitLab CI: publish `spaces.json` and `desired-state.json`

Two files the plugin reads, produced, checked and published by your CI. **Nothing here has run on a real GitLab
runner or against a real Google Cloud project**: see [What was proven](#what-was-proven).

## Files

| File | What it does |
|---|---|
| `apigee-explorer.gitlab-ci.yml` | The `export` and `check` jobs. Always include it |
| `publish-bucket.gitlab-ci.yml` | Publishes to a Cloud Storage bucket, with Workload Identity Federation |
| `publish-commit.gitlab-ci.yml` | Or: publishes by a commit to the project's default branch |
| `../ci/adapter-spaces.sh`, `../ci/adapter-desired-state.sh` | **The step you fill in** |
| `../ci/inventory.py`, `../ci/publish-bucket.sh`, `../ci/publish-git.sh` | The check and the publication |

## Set up

1. In the project that holds your infrastructure code, copy `templates/ci/` and `schemas/*.schema.json` of this
   repository to `apigee-explorer/ci/` and `apigee-explorer/schemas/`, and the `.yml` files you need next to them.
   Note the commit you copied from: an update is a new copy, reviewed like any change.
2. Include them:

   ```yaml
   include:
     - local: apigee-explorer/apigee-explorer.gitlab-ci.yml
     - local: apigee-explorer/publish-bucket.gitlab-ci.yml
   ```

   The templates declare the stages `export`, `check`, `publish`: add yours to the same `stages` list.
3. **Fill the adapter step.** Each adapter script fails until you do. It writes one file to `$OUTPUT`. Change the
   `image` of the `.export` job to the one that holds your tool, **by digest** (`name@sha256:…`).
4. Set the CI/CD variables named at the top of the publisher file. None is a secret.
5. Protect the default branch: only it publishes.

## Identity (bucket)

The publish job presents GitLab's ID token to Google Cloud; no key exists anywhere. Create the pool and the provider as
[`docs/iam-permissions.md`](../../docs/iam-permissions.md) › "The CI identity" shows. **The attribute condition is not
optional**: every project of `gitlab.com` gets tokens from the same issuer, so a provider without a condition on the
ids of your group and project accepts anybody's job
([Google's warning](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)). The
claims are listed in
[GitLab's documentation](https://docs.gitlab.com/ci/secrets/id_token_authentication/). A self-managed instance has its
own issuer URI, which is not `https://gitlab.com`.

The identity needs **no Apigee role** for the publication. It needs to read and replace the two objects
(`roles/storage.objectUser` on the bucket). What your adapter step reads is yours to grant, read-only.

## What protects the last good file

- The `check` job refuses a file that is missing, not JSON, against the schema or its extra rules, lists no Space or no
  environment, is dated in the future or is of another organisation. The publish job needs it.
- An unchanged file publishes nothing. A desired state older than the published one, or of another organisation, is
  refused.
- The upload says which version it replaces
  ([`--if-generation-match`](https://docs.cloud.google.com/storage/docs/request-preconditions)): a change made
  meanwhile is not overwritten. A commit is never forced.
- Not covered: an export that is valid and merely incomplete (half your proxies) is published. The plugin then shows
  what you no longer declare as `unmanaged`, it deletes nothing. Make your adapter fail when its tool fails
  (`set -euo pipefail` is there for that).

The desired state carries the time of its run (`generatedAt`), so it is published at every run: the plugin calls a
document older than `drift.maxDesiredAgeHours` (48) stale. Add a
[scheduled pipeline](https://docs.gitlab.com/ci/pipelines/schedules/) on the default branch if your code changes less
often than that.

## "Refresh now"

Not built yet (issue #30): the plugin reads the files on its own schedule. There is no token to set up for it.

## What was proven

Proven by `scripts/ci-templates/` in this repository: the files against the schema GitLab publishes for its CI
configuration; every script line of the jobs run in order on synthetic data, with a fake `gcloud` that keeps object
generations and a local git remote; the check against every example of the contract.

**Not proven**: a real runner (merge of the included files, `id_tokens`, artifacts, `resource_group`), the images, the
real `gcloud` commands, the federation and the job token push. Run it once on a test bucket and read the job logs
before you point the plugin at it.
