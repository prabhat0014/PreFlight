# ---- secrets ----
# Injected into the backend tasks by ECS (LabRole reads them). recovery_window_in_days = 0 deletes them
# immediately on destroy, so the same names can be created again after a teardown or a lab reset.

resource "random_password" "db" {
  length  = 32
  special = false
}

resource "random_password" "jwt" {
  length  = 64
  special = false
}

resource "aws_secretsmanager_secret" "db_password" {
  name                    = "${var.name_prefix}/db-password"
  description             = "PreFlight RDS password"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "db_password" {
  secret_id     = aws_secretsmanager_secret.db_password.id
  secret_string = random_password.db.result
}

resource "aws_secretsmanager_secret" "jwt" {
  name                    = "${var.name_prefix}/jwt-signing-key"
  description             = "PreFlight session signing key"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "jwt" {
  secret_id     = aws_secretsmanager_secret.jwt.id
  secret_string = random_password.jwt.result
}

# ---- database ----

resource "aws_db_subnet_group" "main" {
  name       = "${var.name_prefix}-db"
  subnet_ids = aws_subnet.private[*].id

  tags = { Name = "${var.name_prefix}-db-subnets" }
}

resource "aws_db_instance" "main" {
  identifier = "${var.name_prefix}-db"

  engine         = "postgres"
  engine_version = "16" # latest 16.x minor that RDS offers
  instance_class = var.db_instance_class

  allocated_storage = var.db_allocated_storage
  storage_type      = "gp3"
  storage_encrypted = true

  db_name  = var.db_name
  username = var.db_username
  password = random_password.db.result

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  publicly_accessible    = false
  multi_az               = false

  backup_retention_period    = 1
  auto_minor_version_upgrade = true
  apply_immediately          = true

  # Learner Lab: easy teardown. Production would keep a final snapshot and deletion protection.
  skip_final_snapshot = true
  deletion_protection = false

  tags = { Name = "${var.name_prefix}-db" }
}

# ---- report storage ----
# Reports (reports/<user>/<id>.pdf) and the health result (status/status.json) live in one private bucket.
#
# Created with the AWS CLI instead of the aws_s3_bucket resource: the Learner Lab policy denies
# s3:GetBucketObjectLockConfiguration, which the provider calls every time it reads that resource.
# New buckets are already private and encrypted (SSE-S3) by default; the public access block is set explicitly.
# Requires the AWS CLI on PATH, with the same credentials Terraform uses.
resource "terraform_data" "reports_bucket" {
  input = {
    bucket      = local.reports_bucket
    region      = local.region
    create_args = local.region == "us-east-1" ? "" : "--create-bucket-configuration LocationConstraint=${local.region}"
  }

  provisioner "local-exec" {
    command = <<-EOT
      set -e
      if ! aws s3api head-bucket --bucket ${self.input.bucket} --region ${self.input.region} 2>/dev/null; then
        aws s3api create-bucket --bucket ${self.input.bucket} --region ${self.input.region} ${self.input.create_args}
      fi
      aws s3api put-public-access-block --bucket ${self.input.bucket} --region ${self.input.region} \
        --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
    EOT
  }

  # Empties and deletes the bucket (reports included) on terraform destroy.
  provisioner "local-exec" {
    when    = destroy
    command = "aws s3 rb s3://${self.input.bucket} --force --region ${self.input.region}"
  }
}
