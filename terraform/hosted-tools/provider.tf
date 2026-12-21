# The hosted tools function (remote AI access): the Lambda container behind
# connect.villagemetrics.com/mcp, its image repository, its role and its place on the shared
# load balancer. Applied by .github/workflows/hosted-tools-deploy.yml with its own state key
# (ask-anything-mcp-hosted-tools). The tools' table is a separate root, terraform/tool-state.

provider "aws" {
  region = var.aws_primary_region
}

terraform {
  backend "s3" {
  }
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.77"
    }
  }
}

data "aws_caller_identity" "current" {}

data "terraform_remote_state" "encryption_resources" {
  backend = "s3"
  config = {
    bucket = "vm-tfstate-${var.aws_env}"
    key    = "encryption-resources/terraform.tfstate"
    region = "us-east-1"
  }
}

data "terraform_remote_state" "shared_alb" {
  backend = "s3"
  config = {
    bucket = "vm-tfstate-${var.aws_env}"
    key    = "infrastructure-shared-alb/terraform.tfstate"
    region = "us-east-1"
  }
}

# The key every /vm/secrets SecureString is encrypted with.
data "aws_kms_alias" "ssm_parameters" {
  name = "alias/ssm-parameter-key"
}

locals {
  function_name = "vm-hosted-tools"
  connect_host  = "connect${var.env_suffix}.villagemetrics.com"
  # Created create-only by .github/workflows/tool-state-storage.yml; never in Terraform state.
  exchange_secret_parameter = "/vm/secrets/assistant_connection_exchange_secret"
  # Owned by terraform/tool-state; referenced by name, not by its state.
  tool_state_table     = "assistant_tool_state"
  tool_state_table_arn = "arn:aws:dynamodb:${var.aws_primary_region}:${data.aws_caller_identity.current.account_id}:table/${local.tool_state_table}"
}
