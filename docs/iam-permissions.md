# Identities and permissions

What a security reviewer needs to approve the plugin: who calls Apigee, with which permissions, and why. Project,
pool, repository and account names are placeholders.

The custom role below has **not been tried on a real Apigee organization**: the permissions are those the reference
page of each method states, and each is listed as supported in custom roles
([support level of permissions](https://docs.cloud.google.com/iam/docs/custom-roles-permissions-support)), both read
on 2026-12-26.

## Who calls what

| Identity | Calls Apigee | Needs |
|---|---|---|
| The Backstage backend (runtime service account) | yes, `GET` only | the custom role below, on the project of the Apigee organization |
| The CI that exports `spaces.json` and the desired state | no | write access to where it publishes them, nothing on Apigee |
| Users of Backstage | no | the Backstage permission `apigee-explorer.read` |

The backend authenticates with
[Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials)
and the scope `https://www.googleapis.com/auth/cloud-platform`. **No service account key is needed**: attach the
service account to the runtime, or use Workload Identity Federation for GKE (below). The plugin has no configuration
key for a credential.

## Permissions of the backend

One row per method the client can call. A test fails when a method is added without its row.

| Method | Permission | Reference |
|---|---|---|
| `organizations.environments.list` | `apigee.environments.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments/list) |
| `organizations.apis.list` | `apigee.proxies.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis/list) |
| `organizations.apis.revisions.get` | `apigee.proxyrevisions.get` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.revisions/get) |
| `organizations.deployments.list` | `apigee.deployments.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.deployments/list) |
| `organizations.environments.deployments.list` | `apigee.deployments.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.deployments/list) |
| `organizations.sharedflows.list` | `apigee.sharedflows.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.sharedflows/list) |
| `organizations.environments.targetservers.list` | `apigee.targetservers.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers/list) |
| `organizations.environments.targetservers.get` | `apigee.targetservers.get` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers/get) |
| `organizations.environments.flowhooks.list` | `apigee.flowhooks.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks/list) |
| `organizations.environments.flowhooks.get` | `apigee.flowhooks.getSharedFlow` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks/get) |
| `organizations.keyvaluemaps.list` | `apigee.keyvaluemaps.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.keyvaluemaps/list) |
| `organizations.environments.keyvaluemaps.list` | `apigee.keyvaluemaps.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.keyvaluemaps/list) |
| `organizations.apis.keyvaluemaps.list` | `apigee.keyvaluemaps.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis.keyvaluemaps/list) |
| `organizations.apiproducts.list` | `apigee.apiproducts.list` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apiproducts/list) |
| `organizations.environments.stats.get` | `apigee.environments.getStats` | [method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get) |

`apigee.environments.list` serves only `environments: all` in the configuration: with the environments named, the
client does not list them. `apigee.apiproducts.list` is needed **only** with `apigeeExplorer.drift.compareApiProducts: true`. `apigee.environments.getStats` is needed
**only** to read the traffic of the proxies ([analytics](analytics.md)), which is off by default; nothing reads it yet.

**No `keyvaluemapentries` permission is needed**: the plugin shows the names of key value maps, never a value.
`roles/apigee.readOnlyAdmin` would cover every method above, and it is **not** recommended: among much else it holds
`apigee.keyvaluemapentries.get` and `apigee.keyvaluemapentries.list`, which read the values
([predefined roles](https://docs.cloud.google.com/iam/docs/roles-permissions/apigee)).

## Grant it at project level, never on Spaces

Grant the role on the project of the Apigee organization. The reference of `organizations.apis.list` warns: "If the
resource has the space attribute set, the response may not return all resources"
([method](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.apis/list)); a
grant on individual Spaces therefore gives a partial inventory
([manage Space resources](https://docs.cloud.google.com/apigee/docs/api-platform/system-administration/spaces/manage-space-resources)).

## Create the role and grant it

With Terraform: [`templates/terraform`](../templates/terraform). With `gcloud`
([custom roles](https://docs.cloud.google.com/iam/docs/creating-custom-roles)), from
[`templates/iam/apigee-explorer-role.yaml`](../templates/iam/apigee-explorer-role.yaml):

```sh
gcloud iam roles create apigeeExplorerReader --project=<project-id> \
  --file=templates/iam/apigee-explorer-role.yaml

gcloud projects add-iam-policy-binding <project-id> \
  --member="serviceAccount:<service-account-email>" \
  --role="projects/<project-id>/roles/apigeeExplorerReader"
```

On GKE, let the Kubernetes service account of Backstage act as that service account
([Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/workload-identity)):

```sh
gcloud iam service-accounts add-iam-policy-binding <service-account-email> \
  --role roles/iam.workloadIdentityUser \
  --member "serviceAccount:<project-id>.svc.id.goog[<namespace>/<kubernetes-service-account>]"

kubectl annotate serviceaccount <kubernetes-service-account> --namespace <namespace> \
  iam.gke.io/gcp-service-account=<service-account-email>
```

## Check the grant

Start the backend and wait for one collection, then ask `GET /api/apigee-explorer/v1/status`
([the read API](../HOW_TO_INTEGRATE.md#the-read-api)):

```sh
curl -sS -H "Authorization: Bearer <backstage-token>" \
  "https://<backstage-host>/api/apigee-explorer/v1/status"
```

For each organization, expect `freshness.coverage: "complete"`, `freshness.failedEnvironments: []` and
`freshness.lastRun.status: "succeeded"`. **`freshness.warnings` need not be empty**: what each one means, and whether
it points to the grant:

| `freshness.warnings` | Meaning | A missing permission? |
|---|---|---|
| `environments-not-checked` | Environments are known that were not read. **Expected** when only some environments are configured: `notCheckedEnvironments` names them | Only if a configured environment is also in `failedEnvironments` |
| `environments-stale` | A configured environment could not be read this time: what was stored of it is kept | Yes, when its `errorClass` in `failedEnvironments` is `ApigeeAuthError` |
| `last-run-failed` | The last collection failed as a whole | Yes, when `lastRun.errorClass` is `ApigeeAuthError` |
| `partial` | Proxies may be missing from the inventory | Possibly: a role granted on Spaces and not on the project |
| `outdated` | No inventory stored for more than two periods and one run | Possibly: collections refused again and again give it too, with `last-run-failed`. Without `last-run-failed`, look at why the task does not run |
| `collector-off` | Demo mode, no usable `apigee` section or database | No: configuration |

`api-products-partial` is not one of these: it is a warning of the collection run (`lastRun.warningCounts` and the run
log), given only with `compareApiProducts` on, when the listing was refused (`apigee.apiproducts.list` missing),
failed or was not finished. With the switch off, products are not asked for.

In the run log, `Apigee refused <method> (HTTP 403): the runtime identity needs the permission <permission>` names the
row of the table above that is missing, and `No Application Default Credentials are available` means that no identity
is attached to the runtime.

## The CI identity

The CI publishes files; it needs **no Apigee role**. Publishing to a Cloud Storage bucket needs write access to that
bucket only, for example `roles/storage.objectUser`, which lets it replace a file
([Cloud Storage roles](https://docs.cloud.google.com/storage/docs/access-control/iam-roles)).

For GitHub Actions, use Workload Identity Federation instead of a key
([deployment pipelines](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)),
with an attribute condition on the **numeric** ids of the owner and of the repository, on the branch and on the
workflow. The guide says why ids: a name can be taken again by someone else after a deletion, an id cannot. GitHub's
REST API gives both ids (`GET /repos/<owner>/<repository>`: `id` and `owner.id`). Bind the identity to the workflow
that needs it, at the branch that publishes, and protect that branch.

The workflow is the `workflow_ref` claim, "the ref path to the workflow"
([GitHub's OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)): the workflow file and its
ref, as `<owner>/<repository>/.github/workflows/<workflow-file>@refs/heads/main`. It holds names: update it after a
rename of the owner, the repository, the file or the branch.

```sh
gcloud iam workload-identity-pools create <pool-id> --location="global"

gcloud iam workload-identity-pools providers create-oidc <provider-id> \
  --location="global" --workload-identity-pool="<pool-id>" \
  --issuer-uri="https://token.actions.githubusercontent.com/" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_owner_id=assertion.repository_owner_id,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref,attribute.workflow_ref=assertion.workflow_ref,attribute.environment=assertion.environment" \
  --attribute-condition="assertion.repository_owner_id=='<owner-id>' && assertion.repository_id=='<repository-id>' && assertion.ref=='refs/heads/main' && assertion.environment=='apigee-explorer-publish' && assertion.workflow_ref in ['<owner>/<repository>/.github/workflows/sync-spaces.yml@refs/heads/main', '<owner>/<repository>/.github/workflows/export-iac-state.yml@refs/heads/main']"
```

This is the **publisher**, in a pool of its own: the two templates publish, and only their publish jobs name the
environment `apigee-explorer-publish`. Then grant the bucket role once for each workflow, to
`principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool-id>/attribute.workflow_ref/<owner>/<repository>/.github/workflows/sync-spaces.yml@refs/heads/main`
and to
`principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool-id>/attribute.workflow_ref/<owner>/<repository>/.github/workflows/export-iac-state.yml@refs/heads/main`.

The guide asks for "an attribute mapping for all attribute condition fields": the command maps each claim its
condition names.

For GitLab, restrict on the numeric ids of the project and of its group, on a protected branch, so that a job on any
other branch cannot publish (`ref_type` and `ref_protected` are strings), on how the pipeline was started, and on the
environment `apigee-explorer-publish`, which only the publish jobs of the templates declare
([claims](https://docs.gitlab.com/ci/secrets/id_token_authentication/)). This is the **publisher**, in a pool of its own:

```sh
gcloud iam workload-identity-pools providers create-oidc <provider-id> \
  --location="global" --workload-identity-pool="<pool-id>" \
  --issuer-uri="https://gitlab.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.project_id=assertion.project_id,attribute.namespace_id=assertion.namespace_id,attribute.ref_type=assertion.ref_type,attribute.ref_protected=assertion.ref_protected,attribute.ref=assertion.ref,attribute.environment=assertion.environment,attribute.pipeline_source=assertion.pipeline_source" \
  --attribute-condition="assertion.namespace_id=='<group-id>' && assertion.project_id=='<project-id-number>' && assertion.ref_type=='branch' && assertion.ref_protected=='true' && assertion.ref=='<default-branch>' && assertion.environment=='apigee-explorer-publish' && assertion.pipeline_source in ['push','schedule','web']"
```

The bucket role then goes to
`principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool-id>/attribute.project_id/<project-id-number>`.

**Reading and publishing are two identities.** The one of the step that reads your infrastructure state only reads; it
is never the one that writes the bucket, and it comes from another pool
([`templates/terraform`](../templates/terraform), `ci.tf`). Never declare the publishing environment on another job.

Neither command has been run. Without `--allowed-audiences`, the provider accepts its own resource name, prefixed with
`https://iam.googleapis.com/`, as audience: the GitLab template asks for that one.

The CI templates are in [`templates/gitlab-ci/`](../templates/gitlab-ci/README.md) and
[`templates/github-actions/`](../templates/github-actions/README.md). The "refresh now" call a CI makes to Backstage uses the job's own ID token and needs no Google identity
([HOW_TO_INTEGRATE.md](../HOW_TO_INTEGRATE.md#refresh-now-optional)).

## Other setups

Not tried, listed so that they are not mistaken for the reference: a runtime outside Google Cloud with Workload
Identity Federation; a service account key in `GOOGLE_APPLICATION_CREDENTIALS` (avoid: a long-lived secret).
