# The API refused the function's own secret: the exchange parameter and the API disagree, and
# nobody's Claude can reach VillageMetrics until that is put right.
resource "aws_cloudwatch_log_metric_filter" "service_identity_rejected" {
  name           = "${local.function_name}-service-identity-rejected"
  log_group_name = aws_cloudwatch_log_group.hosted_tools.name
  pattern        = "{ $.outcome = \"service_identity_rejected\" }"

  metric_transformation {
    name          = "ServiceIdentityRejected"
    namespace     = "VillageMetrics/HostedTools"
    value         = "1"
    default_value = "0"
  }
}

# The account's operational alerts topic, the one the API's alarms notify.
data "aws_sns_topic" "operational_alerts" {
  name = "vm-ops-alerts-${var.aws_env}"
}

resource "aws_cloudwatch_metric_alarm" "service_identity_rejected" {
  alarm_name          = "${local.function_name}-service-identity-rejected"
  alarm_description   = "The API rejected the hosted tools function's exchange secret"
  namespace           = "VillageMetrics/HostedTools"
  metric_name         = "ServiceIdentityRejected"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.operational_alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "throttles" {
  alarm_name          = "${local.function_name}-throttled"
  alarm_description   = "Hosted tools requests were refused at the function's concurrency limit"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    FunctionName = aws_lambda_function.hosted_tools.function_name
  }
  alarm_actions = [data.aws_sns_topic.operational_alerts.arn]
}
