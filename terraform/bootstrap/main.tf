# Creates the S3 bucket that holds the Terraform state of the main configuration.
# Run this once per Learner Lab (it uses local state). A lab reset deletes the bucket: run it again.
#
# The bucket is created with the AWS CLI instead of the aws_s3_bucket resource: the Learner Lab policy
# denies s3:GetBucketObjectLockConfiguration, which the provider calls every time it reads that resource.
# Requires the AWS CLI on PATH, with the same credentials Terraform uses.
terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.80, < 7.0"
    }
  }
}

variable "region" {
  type    = string
  default = "us-east-1"

  validation {
    condition     = contains(["us-east-1", "us-west-2"], var.region)
    error_message = "Learner Lab only allows us-east-1 and us-west-2."
  }
}

variable "name_prefix" {
  type    = string
  default = "preflight"
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "PreFlight"
      ManagedBy = "Terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  bucket = "${var.name_prefix}-tfstate-${data.aws_caller_identity.current.account_id}"
  # us-east-1 is the only region that must not be given a LocationConstraint.
  create_args = var.region == "us-east-1" ? "" : "--create-bucket-configuration LocationConstraint=${var.region}"
}

# Safe to run again: an existing bucket is kept. Versioning protects the state file.
# There is no destroy step on purpose: a versioned bucket holding state should be deleted by hand.
resource "terraform_data" "state_bucket" {
  input = {
    bucket      = local.bucket
    region      = var.region
    create_args = local.create_args
  }

  provisioner "local-exec" {
    command = <<-EOT
      set -e
      if ! aws s3api head-bucket --bucket ${self.input.bucket} --region ${self.input.region} 2>/dev/null; then
        aws s3api create-bucket --bucket ${self.input.bucket} --region ${self.input.region} ${self.input.create_args}
      fi
      aws s3api put-public-access-block --bucket ${self.input.bucket} --region ${self.input.region} \
        --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
      aws s3api put-bucket-versioning --bucket ${self.input.bucket} --region ${self.input.region} \
        --versioning-configuration Status=Enabled
    EOT
  }
}

output "state_bucket" {
  value = local.bucket
}

output "init_command" {
  value = "terraform init -backend-config=\"bucket=${local.bucket}\" -backend-config=\"region=${var.region}\""
}
