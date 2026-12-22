# Selected child, import in progress and guard records for the hosted tools, partitioned by
# approval or child. TTL on expiresAt; guard rows carry no expiresAt.
resource "aws_dynamodb_table" "assistant_tool_state" {
  name         = "assistant_tool_state"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "partition"
  range_key    = "item"

  attribute {
    name = "partition"
    type = "S"
  }

  attribute {
    name = "item"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = data.terraform_remote_state.encryption_resources.outputs.dynamodb_kms_key_arn
  }
}
