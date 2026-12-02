# PreFlight infrastructure

Terraform for everything PreFlight runs on in AWS, built for the AWS Academy Learner Lab (region `us-east-1`,
existing `LabRole`). This document describes what the configuration creates and how the pieces fit together.

## Overview

```
                         Internet
                            |
                  +---------v---------+
   public subnets |   Application     |   NAT Gateway (outbound only)
                  |   Load Balancer   |          ^
                  +----+---------+----+          |
        /api/*, /r/*   |         |  everything else
   private subnets     |         |                |
              +--------v--+   +--v---------+      |
              |  Backend  |   | Streamlit  |------+
              |  (Fargate)|   | UI (Fargate)|
              +--+-----+--+   +-----+------+
                 |     |            | reads status.json
          +------v--+  |            |
          |   RDS   |  |      +-----v---------------------+
          | Postgres|  +----->|  S3 bucket                |<------ health-checker Lambda
          +---------+         |  reports/ and status/     |        (every 5 minutes, calls
                              +---------------------------+         /api/health/deep via the ALB)
```

## What is created

### Network (`network.tf`)

| Resource | Details |
|---|---|
| VPC | `10.0.0.0/16`, DNS support and hostnames enabled |
| Internet gateway | Public internet access for the load balancer and NAT Gateway |
| Public subnets (2) | `10.0.0.0/24`, `10.0.1.0/24`, one per AZ. Hold the ALB and the NAT Gateway |
| Private subnets (2) | `10.0.10.0/24`, `10.0.11.0/24`, one per AZ. Hold the Fargate tasks and RDS. Nothing here has a public IP |
| NAT Gateway + Elastic IP | One gateway, in the first public subnet. Gives private tasks outbound access for image pulls, Secrets Manager and CloudWatch Logs |
| Route tables (2) | Public: default route to the internet gateway. Private: default route to the NAT Gateway |
| S3 gateway endpoint | Attached to the private route table. S3 traffic from the tasks skips the NAT Gateway |

### Security groups (`network.tf`)

| Group | Inbound | Outbound |
|---|---|---|
| ALB | TCP 80 from anywhere | All traffic, within the VPC |
| Backend tasks | TCP 3000 from the ALB group only | All traffic (through the NAT Gateway) |
| UI tasks | TCP 8501 from the ALB group only | All traffic (through the NAT Gateway) |
| RDS | TCP 5432 from the backend group only | None |

### Load balancer (`alb.tf`)

| Resource | Details |
|---|---|
| Application Load Balancer | Internet-facing, in the public subnets, drops invalid header fields |
| HTTP listener (port 80) | Default action forwards to the UI target group |
| Listener rule (priority 10) | Paths `/api/*` and `/r/*` forward to the backend target group |
| Backend target group | IP targets on port 3000. Health check `GET /api/health`, expects 200. This check does not touch RDS or S3, so a dependency outage does not make the ALB remove healthy tasks |
| UI target group | IP targets on port 8501. Health check `GET /_stcore/health`. Sticky sessions (1 day), because Streamlit keeps session state in the task |

The listener is HTTP only. HTTPS would need an ACM certificate, which needs a domain name.

### Compute (`ecs.tf`)

| Resource | Details |
|---|---|
| ECS cluster `preflight-cluster` | Fargate. Container Insights disabled to save cost |
| Backend task definition and service `preflight-api` | linux/amd64, 0.5 vCPU / 1 GiB, one task in the private subnets. Image from `api_image`. 90 s health-check grace period (the app retries its database connection at startup) |
| UI task definition and service `preflight-ui` | linux/amd64, 0.5 vCPU / 1 GiB, one task in the private subnets. Image from `ui_image`. 60 s grace period |
| CloudWatch log groups | `/ecs/preflight-api` and `/ecs/preflight-ui`, 7-day retention |

Both services use a deployment circuit breaker with automatic rollback. Both task definitions use the existing
`LabRole` as execution role and task role.

**Backend container environment:** `PORT`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_SSL=verify`, `S3_BUCKET`,
`AWS_REGION`. `DB_PASSWORD` and `JWT_SECRET` are injected from Secrets Manager.

**UI container environment:** `BACKEND_URL` (the ALB address), `STATUS_BUCKET`, `STATUS_KEY`, `AWS_REGION`.

### Database and secrets (`datastores.tf`)

| Resource | Details |
|---|---|
| RDS PostgreSQL `preflight-db` | Engine 16, `db.t3.micro`, 20 GiB gp3, encrypted, single-AZ, not publicly accessible. Database `preflight`, user `preflight`. 1-day backup retention. No final snapshot and no deletion protection (easy teardown) |
| DB subnet group | The two private subnets |
| Generated passwords | A 32-character database password and a 64-character JWT signing key, created by the `random` provider |
| Secrets Manager `preflight/db-password` | The database password |
| Secrets Manager `preflight/jwt-signing-key` | The key the backend uses to sign session tokens |

Secrets are created with a recovery window of 0, so they are deleted immediately on destroy and the same names can be
created again.

### Report storage (`datastores.tf`)

One private S3 bucket, `preflight-reports-<account-id>`, with all public access blocked and default SSE-S3
encryption. It holds two kinds of objects:

- `reports/<user-id>/<scan-id>.pdf`: the PDF reports written by the backend.
- `status/status.json`: the latest health result written by the Lambda and read by the UI.

The bucket is created through the AWS CLI (`terraform_data` with `local-exec`), not the `aws_s3_bucket` resource, because
the Learner Lab policy denies `s3:GetBucketObjectLockConfiguration`, which the provider calls when it reads that
resource. On destroy the bucket is emptied and deleted.

### Health checking (`health.tf`, `lambda/health_checker.py`)

| Resource | Details |
|---|---|
| Lambda `preflight-health-checker` | Python 3.12, 128 MB, 30 s timeout, runs outside the VPC with `LabRole`. Calls `GET /api/health/deep` through the ALB (the backend checks RDS and S3), then writes the result to `status/status.json` |
| EventBridge rule | `rate(5 minutes)`, targeting the Lambda |
| Lambda permission | Allows EventBridge to invoke the function |
| Log group | `/aws/lambda/preflight-health-checker`, 7-day retention |

Only the backend is checked, not the front end. The Lambda reaches the ALB over its public address, so it needs no
NAT Gateway.

### Identity and access

No IAM resources are created. Learner Lab does not allow it, so the configuration looks up the existing `LabRole` and
uses it for the ECS tasks and the Lambda.

## Variables

| Variable | Default | Purpose |
|---|---|---|
| `api_image` | required | Backend image, for example `<dockerhub-user>/preflight-api:1.0.0` |
| `ui_image` | required | Front-end image, for example `<dockerhub-user>/preflight-ui:1.0.0` |
| `region` | `us-east-1` | Must be `us-east-1` or `us-west-2` (the only regions Learner Lab allows) |
| `name_prefix` | `preflight` | Prefix for resource names |
| `vpc_cidr` | `10.0.0.0/16` | VPC address range |
| `api_desired_count`, `ui_desired_count` | `1`, `1` | Number of tasks. `0` idles a service |
| `api_cpu`, `api_memory`, `ui_cpu`, `ui_memory` | `512`, `1024`, `512`, `1024` | Fargate sizes |
| `ui_port` | `8501` | Port the Streamlit container listens on |
| `db_instance_class`, `db_allocated_storage` | `db.t3.micro`, `20` | Database size |
| `db_name`, `db_username` | `preflight`, `preflight` | Database name and user |
| `log_retention_days` | `7` | CloudWatch log retention |
| `status_key` | `status/status.json` | S3 key of the health result |

Image variables take a Docker Hub image today and can point at ECR later.

## Outputs

| Output | Meaning |
|---|---|
| `app_url` | Base address of the application. Changes whenever the ALB is recreated |
| `alb_dns_name` | The ALB hostname, used as the agent's `--endpoint` |
| `agent_command` | Template of the `docker run` command users run |
| `reports_bucket` | Name of the S3 bucket |
| `db_endpoint` | RDS hostname |
| `api_log_group`, `ui_log_group` | CloudWatch log groups of the two services |

## State bucket (`bootstrap/`)

A separate small configuration creates the S3 bucket `preflight-tfstate-<account-id>` that stores the Terraform state
of the main configuration (key `preflight/terraform.tfstate`). It is created through the AWS CLI for the same
reason as the reports bucket, with versioning enabled and public access blocked. The main configuration uses it as
its S3 backend with lock-file locking, so no DynamoDB table exists.

## Design notes

- **Private by default.** Tasks and the database have no public IPs. The ALB is the only way in.
- **One NAT Gateway.** A single NAT Gateway in one AZ keeps cost down. It is the main availability trade-off.
- **Cost.** The NAT Gateway, ALB and RDS instance bill by the hour while they exist.
- **Tool requirements.** Terraform 1.10 or newer and the AWS CLI on the PATH (used for the two S3 buckets).
- **Providers.** `aws`, `random` and `archive` (for the Lambda zip).

## Files

| File | Contents |
|---|---|
| `versions.tf` | Terraform and provider versions, S3 backend, AWS provider |
| `variables.tf` | Input variables |
| `network.tf` | VPC, subnets, NAT, routing, S3 endpoint, security groups, `LabRole` lookup |
| `alb.tf` | Load balancer, target groups, listener, routing rule |
| `ecs.tf` | Cluster, task definitions, services, log groups |
| `datastores.tf` | Secrets, RDS, reports bucket |
| `health.tf` | Health-checker Lambda and its schedule |
| `outputs.tf` | Outputs |
| `lambda/health_checker.py` | Source of the health-checker Lambda |
| `bootstrap/main.tf` | State bucket |
| `terraform.tfvars.example` | Example values for the two image variables |
