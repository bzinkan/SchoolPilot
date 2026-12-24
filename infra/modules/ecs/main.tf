# ============================================================================
# ECS Module — Fargate Service
# ============================================================================

locals {
  name  = "${var.project}-${var.environment}"
  image = var.api_image_digest != "" ? "${var.ecr_repository_url}@${var.api_image_digest}" : "${var.ecr_repository_url}:latest"
  # Reviewed production task sizes that passed the My Desk paperwork capacity
  # tests. tests/deploy-production-task-sizing.test.ts keeps these equal to
  # scripts/deploy.sh and infra/production.tfvars.
  reviewed_production_api_cpu       = 1024
  reviewed_production_api_memory    = 2048
  reviewed_production_worker_cpu    = 512
  reviewed_production_worker_memory = 1024
  application_secret_parameter_names = [
    "DATABASE_URL",
    "SESSION_SECRET",
    "JWT_SECRET",
    "STUDENT_TOKEN_SECRET",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_OAUTH_ENCRYPTION_KEY",
    "SENDGRID_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
  ]
  application_secret_parameter_arns = {
    for name in local.application_secret_parameter_names :
    name => "arn:aws:ssm:${var.aws_region}:${var.aws_account_id}:parameter/${var.project}/${var.environment}/${name}"
  }
  expected_google_oauth_previous_encryption_key_parameter_arn = "arn:aws:ssm:${var.aws_region}:${var.aws_account_id}:parameter/${var.project}/${var.environment}/GOOGLE_OAUTH_ENCRYPTION_KEY_PREVIOUS"
  google_oauth_previous_encryption_key_parameter_arn_valid = (
    var.google_oauth_previous_encryption_key_parameter_arn == "" ||
    var.google_oauth_previous_encryption_key_parameter_arn == local.expected_google_oauth_previous_encryption_key_parameter_arn
  )
  classpilot_turn_secret_access_arn = (
    var.classpilot_turn_secret_access_arn != ""
    ? var.classpilot_turn_secret_access_arn
    : var.classpilot_turn_rest_secret_arn
  )
  common_environment = [
    { name = "NODE_ENV", value = "production" },
    { name = "APP_ENV", value = var.environment },
    { name = "PGSSLMODE", value = "require" },
    { name = "PUBLIC_BASE_URL", value = var.public_base_url },
    { name = "CORS_ALLOWLIST", value = var.cors_allowlist },
    { name = "COOKIE_DOMAIN", value = var.cookie_domain },
    { name = "COOKIE_NAME", value = var.cookie_name },
    { name = "GOOGLE_CLIENT_ID", value = var.provider_secrets_enabled ? var.google_client_id : "" },
    { name = "RUN_MIGRATIONS_ON_STARTUP", value = "false" },
    { name = "DB_POOL_MAX", value = tostring(var.db_pool_max) },
    { name = "SCHEDULER_DB_POOL_MAX", value = tostring(var.scheduler_db_pool_max) },
    { name = "RLS_GUC_ENABLED", value = "true" },
    { name = "RLS_ENABLED_TABLES", value = var.rls_enabled_tables },
  ]
  disabled_provider_environment = var.provider_secrets_enabled ? [] : [
    for name in ["SENDGRID_API_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "GOOGLE_CLIENT_SECRET", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "TELEGRAM_BOT_TOKEN", "SENTRY_DSN"] :
    { name = name, value = "" }
  ]
  staging_reliability_environment = var.environment == "staging" && var.staging_classpilot_reliability_enabled ? concat([
    for name in ["PROTOCOL_V3_ENABLED", "CAP_SCOPED_AUTHORITY_CHECKS_V1", "CAP_SCREENSHOT_OBSERVATION_LEASE_V1", "CAP_SCREENSHOT_TRACKING_WINDOW_LEASE_V1", "CAP_SCREENSHOT_ACTIVE_OBSERVATION_CADENCE_V1", "CAP_SCREENSHOT_READ_ONLY_OBSERVATION_V1", "CAP_SCHEDULED_CLASSROOM_V1"] :
    { name = "CLASSPILOT_${name}", value = "true" }
    ], [
    { name = "CLASSPILOT_SCHEDULED_CLASSROOM_MODE", value = "on" },
    { name = "NODE_EXTRA_CA_CERTS", value = "/app/rds-ca.pem" },
  ]) : []
  classpilot_turn_environment = var.classpilot_turn_hosts != "" ? [
    { name = "CLASSPILOT_TURN_HOSTS", value = var.classpilot_turn_hosts },
    { name = "CLASSPILOT_STUN_URLS", value = join(",", [for host in split(",", var.classpilot_turn_hosts) : "stun:${host}:3478"]) },
  ] : []
  # Cleanup retains bucket configuration even when all feature modes are off.
  mydesk_environment = var.mydesk_attachments_bucket_name != "" ? [
    { name = "MYDESK_ATTACHMENTS_BUCKET", value = var.mydesk_attachments_bucket_name },
    { name = "MYDESK_MODE", value = var.mydesk_mode },
    { name = "MYDESK_SEATING_MODE", value = var.mydesk_seating_mode },
    { name = "MYDESK_AI_IMPORT_MODE", value = var.mydesk_ai_import_mode },
    { name = "STUDENT_INFORMATION_AI_IMPORT_MODE", value = var.student_information_ai_import_mode },
    { name = "MYDESK_AI_IMPORT_MODEL", value = var.mydesk_ai_import_model },
    { name = "MYDESK_IMPORT_PIPELINE_VERSION", value = tostring(var.mydesk_import_pipeline_version) },
    { name = "MYDESK_IMPORT_PIPELINE_WIDTH", value = tostring(var.mydesk_import_pipeline_width) },
    { name = "MYDESK_AI_IMPORT_TEACHER_DAILY_PAGES", value = tostring(var.mydesk_ai_import_teacher_daily_pages) },
    { name = "MYDESK_AI_IMPORT_SCHOOL_DAILY_PAGES", value = tostring(var.mydesk_ai_import_school_daily_pages) },
  ] : []
  optional_common_secrets = var.provider_secrets_enabled ? concat(
    var.anthropic_api_key_parameter_arn != "" ? [
      { name = "ANTHROPIC_API_KEY", valueFrom = var.anthropic_api_key_parameter_arn },
    ] : [],
    var.gemini_api_key_parameter_arn != "" ? [
      { name = "GEMINI_API_KEY", valueFrom = var.gemini_api_key_parameter_arn },
    ] : [],
    var.telegram_bot_token_parameter_arn != "" ? [
      { name = "TELEGRAM_BOT_TOKEN", valueFrom = var.telegram_bot_token_parameter_arn },
    ] : [],
    var.google_oauth_previous_encryption_key_parameter_arn != "" ? [
      {
        name      = "GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY_PREVIOUS"
        valueFrom = var.google_oauth_previous_encryption_key_parameter_arn
      },
    ] : []
  ) : []
  common_secrets = concat([
    { name = "DATABASE_URL", valueFrom = local.application_secret_parameter_arns["DATABASE_URL"] },
    { name = "REDIS_URL", valueFrom = aws_ssm_parameter.redis_url.arn },
    { name = "SESSION_SECRET", valueFrom = local.application_secret_parameter_arns["SESSION_SECRET"] },
    { name = "JWT_SECRET", valueFrom = local.application_secret_parameter_arns["JWT_SECRET"] },
    { name = "STUDENT_TOKEN_SECRET", valueFrom = local.application_secret_parameter_arns["STUDENT_TOKEN_SECRET"] },
    { name = "GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY", valueFrom = local.application_secret_parameter_arns["GOOGLE_OAUTH_ENCRYPTION_KEY"] },
    ], var.provider_secrets_enabled ? [
    { name = "GOOGLE_CLIENT_SECRET", valueFrom = local.application_secret_parameter_arns["GOOGLE_CLIENT_SECRET"] },
    { name = "SENDGRID_API_KEY", valueFrom = local.application_secret_parameter_arns["SENDGRID_API_KEY"] },
    { name = "STRIPE_SECRET_KEY", valueFrom = local.application_secret_parameter_arns["STRIPE_SECRET_KEY"] },
    { name = "STRIPE_WEBHOOK_SECRET", valueFrom = local.application_secret_parameter_arns["STRIPE_WEBHOOK_SECRET"] },
    ] : [], local.optional_common_secrets, var.classpilot_turn_rest_secret_arn != "" ? [
    { name = "CLASSPILOT_TURN_REST_SECRET", valueFrom = var.classpilot_turn_rest_secret_arn },
  ] : [])
}

# --- CloudWatch Log Group ---

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${local.name}-api"
  retention_in_days = var.environment == "production" ? 30 : 7

  tags = { Name = "${local.name}-api-logs" }
}

# --- ECS Cluster ---

resource "aws_ecs_cluster" "main" {
  name = "${local.name}-cluster"

  setting {
    name  = "containerInsights"
    value = var.enable_container_insights ? "enabled" : "disabled"
  }

  tags = { Name = "${local.name}-cluster" }
}

# --- IAM Roles ---

# Task execution role (ECR pull, CloudWatch logs)
resource "aws_iam_role" "ecs_execution" {
  name = "${local.name}-ecs-execution"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_execution" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Allow reading SSM parameters for ECS secrets injection
resource "aws_iam_role_policy" "ecs_secrets" {
  name = "${local.name}-ecs-secrets"
  role = aws_iam_role.ecs_execution.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameters"]
        Resource = ["arn:aws:ssm:${var.aws_region}:*:parameter/${var.project}/${var.environment}/*"]
      },
      {
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = ["*"]
        Condition = {
          StringEquals = {
            "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com"
          }
        }
      }
      ], local.classpilot_turn_secret_access_arn != "" ? [{
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [local.classpilot_turn_secret_access_arn]
    }] : [])
  })
}

# Task role (what the container itself can do)
resource "aws_iam_role" "ecs_task" {
  name = "${local.name}-ecs-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
    }]
  })
}

# --- Task Definition ---
resource "aws_iam_role_policy" "mydesk_attachments" {
  count = var.mydesk_storage_enabled ? 1 : 0
  name  = "${local.name}-mydesk-attachments"
  role  = aws_iam_role.ecs_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "NotebookObjects"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"]
        Resource = "${var.mydesk_attachments_bucket_arn}/mydesk/*"
      },
      {
        # ClassPilot teacher dashboard backgrounds share the private bucket
        # under their own prefix (src/services/classpilotThemeAssets.ts).
        Sid      = "DashboardThemeObjects"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"]
        Resource = "${var.mydesk_attachments_bucket_arn}/classpilot/themes/*"
      },
      {
        Sid       = "ReconcileNotebookObjects"
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = var.mydesk_attachments_bucket_arn
        Condition = { StringLike = { "s3:prefix" = ["mydesk/", "mydesk/*", "classpilot/themes/", "classpilot/themes/*"] } }
      },
    ]
  })
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${local.name}-api"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  # NOTE: the LIVE task definition is managed out-of-band via the AWS CLI
  # (aws_ecs_service ignores task_definition changes); this template is
  # bootstrap-only and is far leaner than the running revision. Do not
  # terraform-apply this module expecting it to update production config.
  container_definitions = jsonencode([{
    name  = "api"
    image = local.image

    portMappings = [{
      containerPort = var.container_port
      protocol      = "tcp"
    }]

    environment = concat(local.common_environment, local.disabled_provider_environment, local.staging_reliability_environment, local.classpilot_turn_environment, local.mydesk_environment, [
      { name = "PORT", value = tostring(var.container_port) },
      { name = "SCHEDULER_ENABLED", value = "false" },
    ])

    secrets = local.common_secrets

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.api.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "api"
      }
    }

    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO- http://localhost:${var.container_port}/livez || exit 1"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 10
    }
  }])

  lifecycle {
    precondition {
      condition     = var.environment != "staging" || (var.desired_count == 0 && var.worker_desired_count == 0) || var.api_image_digest != ""
      error_message = "Serving staging services requires an immutable reviewed API/worker image digest."
    }
    precondition {
      condition     = local.google_oauth_previous_encryption_key_parameter_arn_valid
      error_message = "The previous Google OAuth encryption key ARN must be empty or the exact environment-scoped GOOGLE_OAUTH_ENCRYPTION_KEY_PREVIOUS SSM parameter ARN."
    }
    precondition {
      condition     = var.environment != "production" || (var.cpu >= local.reviewed_production_api_cpu && var.memory >= local.reviewed_production_api_memory)
      error_message = "Production API tasks must keep at least the reviewed 1024 CPU / 2048 MiB that passed the paperwork capacity tests."
    }
  }

  tags = { Name = "${local.name}-api" }
}

# --- ECS Service ---

resource "aws_ecs_service" "api" {
  name            = "${local.name}-api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"
  propagate_tags  = "SERVICE"

  network_configuration {
    subnets          = var.task_subnet_ids
    security_groups  = [var.ecs_security_group_id]
    assign_public_ip = var.assign_task_public_ip
  }

  load_balancer {
    target_group_arn = var.alb_target_group_arn
    container_name   = "api"
    container_port   = var.container_port
  }

  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # Allow external changes (e.g., deploy script updating task definition)
  lifecycle {
    # Deployments and Application Auto Scaling own these runtime fields. Keep
    # Terraform focused on the reviewed task/network/capacity contracts rather
    # than fighting a legitimate scale event on the next plan.
    ignore_changes = [task_definition, desired_count]
  }

  tags = { Name = "${local.name}-api" }
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${local.name}-scheduler-worker"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = var.worker_cpu
  memory                   = var.worker_memory
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([{
    name    = "scheduler-worker"
    image   = local.image
    command = ["node", "dist/worker.js"]

    environment = concat(local.common_environment, local.disabled_provider_environment, local.staging_reliability_environment, local.classpilot_turn_environment, local.mydesk_environment, [
      { name = "SCHEDULER_ENABLED", value = "true" },
    ])

    secrets = local.common_secrets

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.api.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "scheduler-worker"
      }
    }
  }])

  lifecycle {
    precondition {
      condition     = local.google_oauth_previous_encryption_key_parameter_arn_valid
      error_message = "The previous Google OAuth encryption key ARN must be empty or the exact environment-scoped GOOGLE_OAUTH_ENCRYPTION_KEY_PREVIOUS SSM parameter ARN."
    }
    precondition {
      condition     = var.environment != "production" || (var.worker_cpu >= local.reviewed_production_worker_cpu && var.worker_memory >= local.reviewed_production_worker_memory)
      error_message = "Production scheduler-worker tasks must keep at least the reviewed 512 CPU / 1024 MiB that passed the paperwork capacity tests."
    }
  }

  tags = { Name = "${local.name}-scheduler-worker" }
}

resource "aws_ecs_service" "worker" {
  name            = "${local.name}-scheduler-worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = var.worker_desired_count
  launch_type     = "FARGATE"
  propagate_tags  = "SERVICE"

  network_configuration {
    subnets          = var.task_subnet_ids
    security_groups  = [var.ecs_security_group_id]
    assign_public_ip = var.assign_task_public_ip
  }

  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [task_definition]
  }

  tags = { Name = "${local.name}-scheduler-worker" }
}

# --- Auto Scaling ---

resource "aws_appautoscaling_target" "api" {
  max_capacity       = var.api_max_capacity
  min_capacity       = var.desired_count
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
  dynamic "suspended_state" {
    for_each = var.api_autoscaling_suspended ? [1] : []
    content {
      dynamic_scaling_in_suspended  = true
      dynamic_scaling_out_suspended = true
      scheduled_scaling_suspended   = true
    }
  }

  lifecycle {
    precondition {
      condition     = var.desired_count <= var.api_max_capacity
      error_message = "The ordinary API minimum cannot exceed api_max_capacity."
    }

    precondition {
      condition     = !var.enable_api_arrival_capacity || var.api_arrival_min_capacity <= var.api_max_capacity
      error_message = "The API arrival minimum cannot exceed api_max_capacity."
    }

    precondition {
      condition     = !var.enable_api_arrival_capacity || var.desired_count <= var.api_arrival_min_capacity
      error_message = "The ordinary API minimum cannot exceed the enabled arrival minimum."
    }
  }
}

resource "aws_appautoscaling_policy" "api_cpu" {
  name               = "${local.name}-api-cpu-scaling"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  service_namespace  = aws_appautoscaling_target.api.service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    target_value       = 70.0
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
  }
}

# CPU target tracking cannot react before a short morning reconnect wave, and
# the ALB sticky session pins each device to the task it first reached, so
# scale-out after the fact cannot shed load. Keep the measured school-day floor
# warm from before arrival until the school day ends, then restore the ordinary
# minimum and let target tracking scale in. Target tracking continues to
# operate up to the configured maximum in both windows.
resource "aws_appautoscaling_scheduled_action" "api_arrival_scale_up" {
  count = var.enable_api_arrival_capacity ? 1 : 0

  name               = "${local.name}-api-arrival-scale-up"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  schedule           = var.api_arrival_scale_up_schedule
  timezone           = var.api_arrival_schedule_timezone

  scalable_target_action {
    min_capacity = var.api_arrival_min_capacity
  }
}

resource "aws_appautoscaling_scheduled_action" "api_arrival_scale_down" {
  count = var.enable_api_arrival_capacity ? 1 : 0

  name               = "${local.name}-api-arrival-scale-down"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  schedule           = var.api_arrival_scale_down_schedule
  timezone           = var.api_arrival_schedule_timezone

  scalable_target_action {
    min_capacity = var.desired_count
  }
}
