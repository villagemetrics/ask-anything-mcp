# The function's place on the shared load balancer: exactly /mcp on the connect host. Every
# other path there is the API's (its terraform/ecs-service.tf), or the load balancer's 404.
resource "aws_lb_target_group" "hosted_tools" {
  name        = "vm-hosted-tools-tg"
  target_type = "lambda"
  # Without this a header sent twice reaches the function as one value, and the function
  # refuses to serve (hosted/src/albEvent.js).
  lambda_multi_value_headers_enabled = true
}

resource "aws_lambda_permission" "from_target_group" {
  statement_id  = "AllowInvokeFromHostedToolsTargetGroup"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.hosted_tools.function_name
  principal     = "elasticloadbalancing.amazonaws.com"
  source_arn    = aws_lb_target_group.hosted_tools.arn
}

resource "aws_lb_target_group_attachment" "hosted_tools" {
  target_group_arn = aws_lb_target_group.hosted_tools.arn
  target_id        = aws_lambda_function.hosted_tools.arn
  depends_on       = [aws_lambda_permission.from_target_group]
}

resource "aws_lb_listener_rule" "mcp" {
  listener_arn = data.terraform_remote_state.shared_alb.outputs.shared_alb_listener_arn
  # Same hash scheme as the API's rules on this host, from a string of its own.
  priority = (parseint(substr(sha256("hosted-tools-mcp"), 0, 10), 16) % 48000) + 1000

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.hosted_tools.arn
  }

  condition {
    host_header {
      values = [local.connect_host]
    }
  }

  condition {
    path_pattern {
      values = ["/mcp"]
    }
  }
}
