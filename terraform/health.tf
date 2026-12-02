data "archive_file" "health_checker" {
  type        = "zip"
  source_file = "${path.module}/lambda/health_checker.py"
  output_path = "${path.module}/health_checker.zip"
}

resource "aws_cloudwatch_log_group" "health_checker" {
  name              = "/aws/lambda/${var.name_prefix}-health-checker"
  retention_in_days = var.log_retention_days
}

# Runs outside the VPC: it reaches the ALB over its public address, so it needs no NAT Gateway.
resource "aws_lambda_function" "health_checker" {
  function_name    = "${var.name_prefix}-health-checker"
  role             = data.aws_iam_role.lab.arn
  runtime          = "python3.12"
  handler          = "health_checker.handler"
  filename         = data.archive_file.health_checker.output_path
  source_code_hash = data.archive_file.health_checker.output_base64sha256
  timeout          = 30
  memory_size      = 128

  environment {
    variables = {
      HEALTH_URL    = "http://${aws_lb.main.dns_name}/api/health/deep"
      STATUS_BUCKET = local.reports_bucket
      STATUS_KEY    = var.status_key
    }
  }

  depends_on = [aws_cloudwatch_log_group.health_checker, terraform_data.reports_bucket]
}

resource "aws_cloudwatch_event_rule" "health_checker" {
  name                = "${var.name_prefix}-health-every-5-min"
  description         = "Triggers the PreFlight backend health check"
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_target" "health_checker" {
  rule = aws_cloudwatch_event_rule.health_checker.name
  arn  = aws_lambda_function.health_checker.arn
}

resource "aws_lambda_permission" "events" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.health_checker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.health_checker.arn
}
