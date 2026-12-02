output "app_url" {
  description = "Base address of the application. It changes whenever the ALB is recreated."
  value       = "http://${aws_lb.main.dns_name}"
}

output "alb_dns_name" {
  description = "Use this as the agent's --endpoint (with http://)."
  value       = aws_lb.main.dns_name
}

output "agent_command" {
  description = "What a user runs. Replace the placeholders."
  value       = "docker run --rm <dockerhub-user>/preflight-agent --token <TOKEN> --endpoint http://${aws_lb.main.dns_name} --target http://localhost:8080/api/users"
}

output "reports_bucket" {
  value = local.reports_bucket
}

output "db_endpoint" {
  value = aws_db_instance.main.address
}

output "api_log_group" {
  value = aws_cloudwatch_log_group.api.name
}

output "ui_log_group" {
  value = aws_cloudwatch_log_group.ui.name
}
