variable "region" {
  description = "AWS region. Learner Lab only allows us-east-1 and us-west-2."
  type        = string
  default     = "us-east-1"

  validation {
    condition     = contains(["us-east-1", "us-west-2"], var.region)
    error_message = "Learner Lab only allows us-east-1 and us-west-2."
  }
}

variable "name_prefix" {
  description = "Prefix for resource names."
  type        = string
  default     = "preflight"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.name_prefix))
    error_message = "Use 2-21 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "vpc_cidr" {
  description = "CIDR block of the VPC."
  type        = string
  default     = "10.0.0.0/16"
}

# ---- images (Docker Hub for now; point these at ECR later) ----

variable "api_image" {
  description = "Backend image, for example <dockerhub-user>/preflight-api:1.0.0. Use a version tag, not latest: ECS only redeploys when the image string changes. The Docker Hub repository must be public."
  type        = string
}

variable "ui_image" {
  description = "Streamlit front-end image, for example <dockerhub-user>/preflight-ui:1.0.0. Use a version tag, not latest. The Docker Hub repository must be public."
  type        = string
}

variable "ui_port" {
  description = "Port the Streamlit container listens on."
  type        = number
  default     = 8501
}

# ---- sizing (kept small for the Learner Lab budget) ----

variable "api_desired_count" {
  description = "Number of backend tasks. Set 0 (with ui_desired_count) to idle the app and stop Fargate charges."
  type        = number
  default     = 1
}

variable "ui_desired_count" {
  description = "Number of front-end tasks."
  type        = number
  default     = 1
}

variable "api_cpu" {
  type    = number
  default = 512
}

variable "api_memory" {
  type    = number
  default = 1024
}

variable "ui_cpu" {
  type    = number
  default = 512
}

variable "ui_memory" {
  type    = number
  default = 1024
}

variable "db_instance_class" {
  type    = string
  default = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "GiB."
  type        = number
  default     = 20
}

variable "db_name" {
  type    = string
  default = "preflight"
}

variable "db_username" {
  type    = string
  default = "preflight"
}

variable "log_retention_days" {
  type    = number
  default = 7
}

variable "status_key" {
  description = "S3 key of the health result written by the Lambda and read by the front end."
  type        = string
  default     = "status/status.json"
}
