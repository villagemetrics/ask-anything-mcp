resource "aws_cloudwatch_log_group" "hosted_tools" {
  name              = "/aws/lambda/${local.function_name}"
  retention_in_days = var.log_retention_days
}

# Outside the VPC: it reaches the API by its public address, like Claude reaches it.
resource "aws_lambda_function" "hosted_tools" {
  function_name = local.function_name
  role          = aws_iam_role.hosted_tools.arn
  package_type  = "Image"
  image_uri     = "${aws_ecr_repository.ecr_repo.repository_url}:${var.image_tag}"
  architectures = ["arm64"]
  memory_size   = 512
  # Work stops at 50 seconds; the last five are kept to answer with a timeout. The load
  # balancer gives up at 60.
  timeout = 55
  # Each request calls the API; this caps how many can at once.
  reserved_concurrent_executions = var.reserved_concurrency

  environment {
    variables = {
      CONNECT_BASE_URL          = "https://${local.connect_host}"
      VM_API_BASE_URL           = var.api_base_url
      EXCHANGE_SECRET_PARAMETER = local.exchange_secret_parameter
      TOOL_STATE_TABLE          = local.tool_state_table
      REPORT_TOOLS_ENABLED      = tostring(var.report_tools_enabled)
    }
  }

  depends_on = [aws_cloudwatch_log_group.hosted_tools]
}

resource "aws_iam_role" "hosted_tools" {
  name = "${local.function_name}-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

# Everything the function may do. It holds no right to read users, children or approvals: what
# it learns about a family it learns from the API, with the credential it exchanged.
resource "aws_iam_role_policy" "hosted_tools" {
  name = "${local.function_name}-policy"
  role = aws_iam_role.hosted_tools.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.hosted_tools.arn}:*"
      },
      {
        # Selection and import state, by partition: an approval's own rows and a child's.
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query"
        ]
        Resource = local.tool_state_table_arn
        Condition = {
          "ForAllValues:StringLike" = {
            "dynamodb:LeadingKeys" = ["connection#*", "child#*"]
          }
        }
      },
      {
        # The API-owned guard rows: the function may only require, inside a transaction, that
        # one exists. It can neither read nor write one, and a failed check returns nothing.
        Effect   = "Allow"
        Action   = ["dynamodb:ConditionCheckItem"]
        Resource = local.tool_state_table_arn
        Condition = {
          "ForAllValues:StringLike" = {
            "dynamodb:LeadingKeys" = ["guard#*"]
          }
          "StringEqualsIfExists" = {
            "dynamodb:ReturnValues" = "NONE"
          }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = "arn:aws:ssm:${var.aws_primary_region}:${data.aws_caller_identity.current.account_id}:parameter${local.exchange_secret_parameter}"
      },
      {
        Effect = "Allow"
        Action = ["kms:Decrypt"]
        Resource = [
          data.aws_kms_alias.ssm_parameters.target_key_arn,
          data.terraform_remote_state.encryption_resources.outputs.dynamodb_kms_key_arn
        ]
      },
      {
        # Writes to the encrypted table.
        Effect   = "Allow"
        Action   = ["kms:GenerateDataKey", "kms:Encrypt", "kms:DescribeKey"]
        Resource = data.terraform_remote_state.encryption_resources.outputs.dynamodb_kms_key_arn
      }
    ]
  })
}
