variable "aws_env" {
  type        = string
  description = "Environment name (dev or prod)"
}

variable "aws_primary_region" {
  type = string
}

variable "env_suffix" {
  type        = string
  description = "Suffix of this environment's public host names: \"-dev\" in dev, empty in prod"
}

variable "api_base_url" {
  type        = string
  description = "Origin of the VillageMetrics API that issued Claude's credentials, the only place they are sent"
}

variable "image_name" {
  type    = string
  default = "vm-hosted-tools"
}

variable "image_tag" {
  type        = string
  description = "Image tag to run; the deploy workflow passes the commit hash"
  default     = "latest"
}

variable "ecr_image_lifecycle_count" {
  type    = number
  default = 20
}

variable "reserved_concurrency" {
  type        = number
  description = "Most requests served at once; each one calls the API, so this bounds what Claude can ask of it"
}

variable "log_retention_days" {
  type = number
}

variable "report_tools_enabled" {
  type        = bool
  description = "Whether Claude is offered the report guides and the tools behind them. False in production until its release step"
}
