# GitHub Actions: publish `spaces.json` and `desired-state.json`

The same two files and the same scripts as the [GitLab CI templates](../gitlab-ci/README.md). **Nothing here has run on
a real GitHub runner for an adopter or against a real Google Cloud project**: see
[What was proven](#what-was-proven).

## Inputs and outputs

| Workflow | Input: the step you fill in | Output |
|---|---|---|
| `sync-spaces.yml` | `ci/adapter-spaces.sh` | `spaces.json`, in the bucket or on a branch |
| `export-iac-state.yml` | `ci/adapter-desired-state.sh` | `desired-state.json`, in the bucket or on a branch |

The repository variables are listed at the top of each workflow.

## Set up

1. In the repository that holds your infrastructure code, copy `templates/ci/` and `schemas/*.schema.json` to
   `apigee-explorer/ci/` and `apigee-explorer/schemas/`, and the two workflows to `.github/workflows/`. Note the commit
   you copied from.
2. **Fill the adapter step**: each script fails until you do, and writes one file to `$OUTPUT`. Add the setup of your
   tool to the `export` job, its actions pinned by commit SHA.
3. Set the repository variables. No secret is needed.
   **Protect the branch that publishes** (`PUBLISH_BRANCH`, a branch protection rule or a ruleset) and check it: the
   workflows fail while it is not protected. You may also restrict the environment `apigee-explorer-publish` to it
   (Settings, Environments).
4. Publishing by a commit: the branch in `INVENTORY_BRANCH` must exist and let the workflow's token push. A push made
   with that token starts no other workflow.

## Identity (bucket)

`google-github-actions/auth` exchanges the job's OIDC token; no key exists. Create the pool and the provider as
[`docs/iam-permissions.md`](../../docs/iam-permissions.md) › "The CI identity" shows. **The attribute condition is not
optional**: every repository of GitHub gets tokens from the same issuer
([Google's warning](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)). If
you set `PUBLISH_BRANCH` to another branch than `main`, the condition must name it.

The publisher needs **no Apigee role**; it needs `roles/storage.objectUser` on the bucket. Its condition names **both
workflow files** at that branch and the environment `apigee-explorer-publish`, and the bucket role is granted once for
each workflow.

**Two identities.** If an adapter step reads Google Cloud, it gets another one, that only reads, from another pool: never
the publisher's.

The bucket is the recommended publication.

## What protects the last good file

As in the [GitLab README](../gitlab-ci/README.md#what-protects-the-last-good-file): the check comes before the
publication; an empty, invalid, oversized, older or foreign export never replaces the published one; only an export of
the **present commit** of `PUBLISH_BRANCH` is published, so a re-run of an earlier run fails; the upload names the
version it replaces; a push is never forced. A missing variable or an unprotected branch fails the run and is named:
a green run has published, or had nothing new to publish. Only the branch in `PUBLISH_BRANCH` runs the jobs. A schedule
runs on the default branch: keep the two the same, or the schedule does nothing.

**The desired state** is stale for the plugin after `drift.maxDesiredAgeHours` (48): keep the daily schedule of
`export-iac-state.yml`.

## "Refresh now"

The templates do not call it yet. The backend accepts the job's own ID token, off by default:
[HOW_TO_INTEGRATE.md](../../HOW_TO_INTEGRATE.md#refresh-now-optional).

## What was proven

`actionlint` and `zizmor` pass on both workflows; every `run` script of their jobs is run on synthetic data with a fake
`gcloud` and a local git remote (`scripts/ci-templates/`).

**Not proven**: a real runner (artifacts, permissions, the schedule), the actions, the federation, real `gcloud`, a push
with the workflow's token. Run each once by hand (`workflow_dispatch`) against a test bucket first.
