# Storage for the hosted tools' state (remote AI access). Applied by
# .github/workflows/tool-state-storage.yml with its own state key, so it holds only this table.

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

data "terraform_remote_state" "encryption_resources" {
  backend = "s3"
  config = {
    bucket = "vm-tfstate-${var.aws_env}"
    key    = "encryption-resources/terraform.tfstate"
    region = "us-east-1"
  }
}
