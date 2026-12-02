terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.80, < 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.6"
    }
  }

  # Bucket and region are passed at init time (see README.md), because the bucket name
  # depends on the Learner Lab account. Locking uses a lock file in the bucket, so no DynamoDB table is needed.
  backend "s3" {
    key          = "preflight/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

# Credentials come from the environment (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN):
# copy them from the Learner Lab "AWS Details" panel at the start of every session.
provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "PreFlight"
      ManagedBy = "Terraform"
    }
  }
}
