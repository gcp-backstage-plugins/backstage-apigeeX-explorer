# The two identities of the CI jobs, each optional and each its own (docs/iam-permissions.md, "The CI identity"):
# the one that publishes writes the bucket of the two files and nothing else; the one the export step reads your
# infrastructure state with only reads. Neither needs an Apigee role.

resource "google_storage_bucket_iam_member" "ci_publisher" {
  count = var.inventory_bucket == null || var.ci_publisher_member == null ? 0 : 1

  bucket = var.inventory_bucket
  role   = "roles/storage.objectUser"
  member = var.ci_publisher_member

  lifecycle {
    precondition {
      condition     = var.ci_publisher_member != var.ci_reader_member
      error_message = "The identity that publishes and the one that reads must be two."
    }
  }
}

resource "google_storage_bucket_iam_member" "ci_reader" {
  count = var.ci_state_bucket == null || var.ci_reader_member == null ? 0 : 1

  bucket = var.ci_state_bucket
  role   = "roles/storage.objectViewer"
  member = var.ci_reader_member

  lifecycle {
    precondition {
      condition     = var.ci_publisher_member != var.ci_reader_member
      error_message = "The identity that publishes and the one that reads must be two."
    }
  }
}
