# Read-only access of the Apigee explorer backend to one Apigee organization. Each permission is the one the
# reference page of a method the client calls requires: docs/iam-permissions.md, checked by a test.

locals {
  read_permissions = [
    "apigee.deployments.list",
    "apigee.environments.list",
    "apigee.flowhooks.getSharedFlow",
    "apigee.flowhooks.list",
    "apigee.keyvaluemaps.list",
    "apigee.proxies.list",
    "apigee.proxyrevisions.get",
    "apigee.sharedflows.list",
    "apigee.targetservers.get",
    "apigee.targetservers.list",
  ]

  api_product_permissions = ["apigee.apiproducts.list"]

  usage_permissions = ["apigee.environments.getStats"]
}

resource "google_project_iam_custom_role" "apigee_explorer" {
  project     = var.project_id
  role_id     = var.role_id
  title       = "Apigee explorer reader"
  description = "Read-only access of the Apigee explorer Backstage plugin: no write, no key value map entry."
  permissions = concat(
    local.read_permissions,
    var.compare_api_products ? local.api_product_permissions : [],
    var.collect_usage ? local.usage_permissions : [],
  )
}

resource "google_project_iam_member" "apigee_explorer" {
  project = var.project_id
  role    = google_project_iam_custom_role.apigee_explorer.id
  member  = "serviceAccount:${var.runtime_service_account_email}"
}

resource "google_service_account_iam_member" "workload_identity" {
  count = var.gke_workload_identity == null ? 0 : 1

  service_account_id = var.gke_workload_identity.runtime_service_account_id
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.gke_workload_identity.cluster_project_id}.svc.id.goog[${var.gke_workload_identity.namespace}/${var.gke_workload_identity.service_account}]"
}
