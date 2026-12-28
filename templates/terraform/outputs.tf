output "role_name" {
  description = "Name of the custom role that was granted."
  value       = google_project_iam_custom_role.apigee_explorer.name
}

output "permissions" {
  description = "Permissions of the role."
  value       = google_project_iam_custom_role.apigee_explorer.permissions
}
