resource "aws_ecr_repository" "ecr_repo" {
  name = var.image_name
}

resource "aws_ecr_lifecycle_policy" "ecr_policy" {
  # Dev only: prod keeps every image it has run.
  count = var.aws_env == "dev" ? 1 : 0

  repository = aws_ecr_repository.ecr_repo.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Protect images with 'active' tag"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["active"]
          countType     = "imageCountMoreThan"
          countNumber   = 999999 # never triggers
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 2
        description  = "Keep only the most recent images (regardless of tag status)"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = var.ecr_image_lifecycle_count
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}
