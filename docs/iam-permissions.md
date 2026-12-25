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

`apigee.apiproducts.list` is needed **only** with `apigeeExplorer.drift.compareApiProducts: true`. Apigee Analytics is
not read today, so no permission for it is needed.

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
([the read API](../HOW_TO_INTEGRATE.md#the-read-api)). Expected for each organization: `freshness.coverage` is
`complete` and `freshness.warnings` is empty.

```sh
curl -sS -H "Authorization: Bearer <backstage-token>" \
  "https://<backstage-host>/api/apigee-explorer/v1/status"
# expected, per organization: "freshness": { ..., "coverage": "complete", "warnings": [] }
```

| What is seen | Likely cause |
|---|---|
| Run log: `Apigee refused <method> (HTTP 403): the runtime identity needs the permission <permission>` | That permission is missing: the row of the method above |
| `freshness.warnings` holds `environments-not-checked` or `environments-stale` | The reads of an environment were refused or failed: the run log names it |
| `coverage: partial` with `unlisted` proxies | The role is granted on Spaces, not on the project |
| Run log: `No Application Default Credentials are available` | No identity is attached to the runtime |
| Run log: `api-products-partial` | `apigee.apiproducts.list` is missing, or the listing failed |

## The CI identity

The CI publishes files; it needs **no Apigee role**. Publishing to a Cloud Storage bucket needs write access to that
bucket only, for example `roles/storage.objectUser`, which lets it replace a file
([Cloud Storage roles](https://docs.cloud.google.com/storage/docs/access-control/iam-roles)).

For GitHub Actions, use Workload Identity Federation instead of a key
([deployment pipelines](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)),
with an attribute condition that restricts the repository and the branch:

```sh
gcloud iam workload-identity-pools create <pool-id> --location="global"

gcloud iam workload-identity-pools providers create-oidc <provider-id> \
  --location="global" --workload-identity-pool="<pool-id>" \
  --issuer-uri="https://token.actions.githubusercontent.com/" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='<owner>/<repository>' && assertion.ref=='refs/heads/main'"
```

Then grant the bucket role to
`principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool-id>/attribute.repository/<owner>/<repository>`.

The CI templates of this repository are **not written yet** ([docs/LOTS.md](LOTS.md), LOT-021), and so is the
"refresh now" call a CI would make to Backstage: there is no token to configure for it today.

## Other setups

Not tried, listed so that they are not mistaken for the reference: a runtime outside Google Cloud with Workload
Identity Federation; a service account key in `GOOGLE_APPLICATION_CREDENTIALS` (avoid: a long-lived secret).
