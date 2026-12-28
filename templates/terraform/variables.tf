variable "project_id" {
  description = "Google Cloud project of the Apigee organization, for example <project-id>. The role is granted on the whole project, never on an Apigee Space."
  type        = string
}

variable "runtime_service_account_email" {
  description = "Existing service account the Backstage backend runs as, for example <service-account-email>. No key is created for it."
  type        = string
}

variable "role_id" {
  description = "Identifier of the custom role."
  type        = string
  default     = "apigeeExplorerReader"
}

variable "compare_api_products" {
  description = "Set to true only when apigeeExplorer.drift.compareApiProducts is on: it adds apigee.apiproducts.list."
  type        = bool
  default     = false
}

variable "collect_usage" {
  description = "Leave false: nothing reads the traffic of the proxies yet. It adds apigee.environments.getStats."
  type        = bool
  default     = false
}

variable "gke_workload_identity" {
  description = "When Backstage runs on GKE: the Kubernetes service account allowed to act as the runtime service account (Workload Identity Federation for GKE). Leave null when the service account is attached to the runtime itself."
  type = object({
    cluster_project_id         = string
    namespace                  = string
    service_account            = string
    runtime_service_account_id = string # projects/<project-id>/serviceAccounts/<service-account-email>
  })
  default = null
}
