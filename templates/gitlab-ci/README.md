# GitLab CI: publish `spaces.json` and `desired-state.json`

Two files the plugin reads, produced, checked and published by your CI. **Nothing here has run on a real GitLab
runner or against a real Google Cloud project**: see [What was proven](#what-was-proven).

## Files

| File | What it does |
|---|---|
| `apigee-explorer.gitlab-ci.yml` | The export and check jobs. Always include it |
| `publish-bucket.gitlab-ci.yml` | Publishes to a Cloud Storage bucket, with Workload Identity Federation |
| `publish-commit.gitlab-ci.yml` | Or: publishes by a commit to the project's default branch |
| `../ci/adapter-spaces.sh`, `../ci/adapter-desired-state.sh` | **The step you fill in** |
| `../ci/inventory.py`, `../ci/current-commit.sh`, `../ci/publish-bucket.sh`, `../ci/publish-git.sh` | The check and the publication |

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

   A `stages` list in your root file **replaces** the included one: it must then name the templates' three stages,
   `apigee-explorer-export`, `apigee-explorer-check` and `apigee-explorer-publish`, in that order, among yours.
3. **Fill the adapter step.** Each adapter script fails until you do. It writes one file to `$OUTPUT`. Change the
   `image` of the `.apigee-explorer-export` job to the one that holds your tool, **by digest** (`name@sha256:…`).
   That image needs `bash`, and must not start your tool as its entrypoint: the job's script runs in a shell. Where it
   does, write `image: { name: <name@sha256:…>, entrypoint: [""] }`
   ([override the entrypoint](https://docs.gitlab.com/ci/docker/using_docker_images/#override-the-entrypoint-of-an-image)).
4. Set the CI/CD variables named at the top of the publisher file. None is a secret.
5. **Protect the default branch** (Settings, Repository, Protected branches), and check it: only it publishes, and
   the job `apigee-explorer-guard` fails while it is not protected.

## Bucket or commit

**The bucket is the recommended way.** `publish-commit.gitlab-ci.yml` is for a project made for these files and nothing
else: the setting it needs, "Allow Git push requests to the repository", applies to the whole project.

## Identity (bucket)

The publish job presents GitLab's ID token to Google Cloud; no key exists anywhere. Create the pool and the provider as
[`docs/iam-permissions.md`](../../docs/iam-permissions.md) › "The CI identity" shows. **The attribute condition is not
optional**: every project of `gitlab.com` gets tokens from the same issuer, so a provider without a condition on the
ids of your group and project accepts anybody's job
([Google's warning](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)). The
claims are listed in
[GitLab's documentation](https://docs.gitlab.com/ci/secrets/id_token_authentication/). A self-managed instance has its
own issuer URI, which is not `https://gitlab.com`.

The publisher's provider accepts pipelines started by a push, a schedule or the web interface only
(`pipeline_source`): a pipeline started otherwise does not publish.

The publisher needs **no Apigee role**. It reads and replaces the two objects (`roles/storage.objectUser` on the
bucket).

**Two identities.** If an adapter step reads Google Cloud, it gets another one, that only reads, from another pool: never
the publisher's, whose pool accepts the publish jobs only (environment `apigee-explorer-publish`).

## What protects the last good file

- The check jobs (`apigee-explorer-check-spaces`, `apigee-explorer-check-desired-state`) refuse a file that is missing, not JSON, against the schema or its extra rules, over 10 MB, list no
  Space or no environment, are dated in the future or are of another organisation; without `APIGEE_ORGANIZATION` it fails
  and name it. A publish job needs its check job.
- Only an export of the **present commit** of the default branch is published, checked at the moment of the publication:
  an older pipeline, or a job retried after the branch moved, fails and publishes nothing. Run a new pipeline.
- An unchanged desired state file publishes nothing. An unchanged `spaces.json` of a later export is published again, for
  its time. A desired state older than the published one, or of another organisation, is
  refused. `spaces.json` carries the time of its export (`extensions`, which the plugin never reads): one of an earlier
  export is refused.
- The upload says which version it replaces
  ([`--if-generation-match`](https://docs.cloud.google.com/storage/docs/request-preconditions)): a change made
  meanwhile is not overwritten. A commit is never forced.
- Not covered: an export that is valid and merely incomplete (half your proxies) is published. The plugin then shows
  what you no longer declare as `unmanaged`, it deletes nothing. Make your adapter fail when its tool fails
  (`set -euo pipefail` is there for that).

**The desired state** carries the time of its run (`generatedAt`), so it is published at every run, and the plugin calls
one older than `drift.maxDesiredAgeHours` (48) stale: add a
[scheduled pipeline](https://docs.gitlab.com/ci/pipelines/schedules/) on the default branch if your code changes less
often than that.

## "Refresh now"

The templates do not call it yet. The backend accepts the job's own ID token, off by default:
[HOW_TO_INTEGRATE.md](../../HOW_TO_INTEGRATE.md#refresh-now-optional).

## What was proven

Proven by `scripts/ci-templates/` in this repository: the files against the schema GitLab publishes for its CI
configuration; every script line of the jobs run in order on synthetic data, with a fake `gcloud` that keeps object
generations and a local git remote; the check against every example of the contract. The publish image ships no `python3` on its path
(the recipe of the image, `GoogleCloudPlatform/cloud-sdk-docker` on GitHub): the script takes the one `gcloud` uses.

**Not proven**: a real runner (merge of the included files, `id_tokens`, artifacts, `resource_group`), the images, the
real `gcloud` commands, the federation and the job token push. Run it once on a test bucket and read the job logs
before you point the plugin at it.
