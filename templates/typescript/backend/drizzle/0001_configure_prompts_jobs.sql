CREATE TABLE `fstack_ts_audit_events` (
	`id` char(36) NOT NULL,
	`actor` varchar(16),
	`entity_id` varchar(160) NOT NULL,
	`action` varchar(80) NOT NULL,
	`detail` json NOT NULL,
	`created_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_audit_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_jobs` (
	`id` char(36) NOT NULL,
	`kind` varchar(80) NOT NULL,
	`payload` json NOT NULL,
	`status` enum('queued','running','succeeded','failed','interrupted','cancelled') NOT NULL,
	`result` json,
	`error` varchar(1000),
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`lease_token` char(36),
	`lease_until` double,
	`created_by` varchar(16),
	`created_at` char(24) NOT NULL,
	`started_at` char(24),
	`finished_at` char(24),
	CONSTRAINT `fstack_ts_jobs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_model_prices` (
	`catalog_id` varchar(80) NOT NULL,
	`model_id` varchar(200) NOT NULL,
	`name` varchar(200) NOT NULL DEFAULT '',
	`input` double,
	`output` double,
	`cache_read` double,
	`cache_write` double,
	`tiers` json,
	`context_limit` int unsigned,
	`output_limit` int unsigned,
	`reasoning` boolean NOT NULL DEFAULT false,
	`source` enum('models.dev','manual') NOT NULL DEFAULT 'models.dev',
	`updated_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_model_prices_pk` PRIMARY KEY(`catalog_id`,`model_id`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_prompt_versions` (
	`id` char(36) NOT NULL,
	`prompt_key` varchar(80) NOT NULL,
	`version` int unsigned NOT NULL,
	`status` enum('draft','published','retired') NOT NULL,
	`system` longtext NOT NULL,
	`user_template` longtext NOT NULL,
	`variables` json NOT NULL,
	`note` varchar(500) NOT NULL DEFAULT '',
	`source` enum('ui','file') NOT NULL DEFAULT 'ui',
	`digest` char(64) NOT NULL,
	`revision` int unsigned NOT NULL DEFAULT 1,
	`created_by` varchar(16),
	`created_at` char(24) NOT NULL,
	`published_at` char(24),
	`draft_key` varchar(80) GENERATED ALWAYS AS ((case when `status` = 'draft' then `prompt_key` else null end)) STORED,
	CONSTRAINT `fstack_ts_prompt_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `fstack_ts_prompt_versions_number` UNIQUE(`prompt_key`,`version`),
	CONSTRAINT `fstack_ts_prompt_versions_draft` UNIQUE(`draft_key`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_prompts` (
	`key` varchar(80) NOT NULL,
	`name` varchar(160) NOT NULL,
	`description` varchar(500) NOT NULL DEFAULT '',
	`active_version_id` char(36),
	`revision` int unsigned NOT NULL DEFAULT 1,
	`created_at` char(24) NOT NULL,
	`updated_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_prompts_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_providers` (
	`id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`kind` enum('openai','anthropic','bedrock','google') NOT NULL,
	`protocol` enum('chat','responses') NOT NULL DEFAULT 'chat',
	`base_url` varchar(500) NOT NULL DEFAULT '',
	`region` varchar(60) NOT NULL DEFAULT '',
	`catalog_id` varchar(80) NOT NULL DEFAULT '',
	`models` json NOT NULL,
	`encrypted_secret` text NOT NULL,
	`secret_hint` varchar(40) NOT NULL DEFAULT '',
	`enabled` boolean NOT NULL DEFAULT true,
	`revision` int unsigned NOT NULL DEFAULT 1,
	`last_tested_at` char(24),
	`last_test_ok` boolean,
	`last_test_ms` int unsigned,
	`last_test_message` varchar(500),
	`created_at` char(24) NOT NULL,
	`updated_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_providers_id` PRIMARY KEY(`id`),
	CONSTRAINT `fstack_ts_providers_name` UNIQUE(`name`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_settings` (
	`key` varchar(80) NOT NULL,
	`value` json NOT NULL,
	`updated_at` char(24) NOT NULL,
	`updated_by` varchar(16),
	CONSTRAINT `fstack_ts_settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_worker_heartbeats` (
	`id` char(36) NOT NULL,
	`host` varchar(255) NOT NULL,
	`last_seen` double NOT NULL,
	`started_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_worker_heartbeats_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `provider_name` varchar(160) NOT NULL;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `provider_kind` varchar(40) NOT NULL;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `model` varchar(200) NOT NULL;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `prompt_key` varchar(80) NOT NULL;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `prompt_version` int unsigned;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `prompt_digest` char(64);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `error` varchar(1000);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` MODIFY COLUMN `source` enum('dashboard','api','job') NOT NULL;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `provider_id` char(36);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `prompt_version_id` char(36);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `job_id` char(36);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `user_id` varchar(16);--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `request` json;--> statement-breakpoint
ALTER TABLE `fstack_ts_llm_calls` ADD `response` longtext;--> statement-breakpoint
ALTER TABLE `fstack_ts_prompt_versions` ADD CONSTRAINT `fstack_ts_prompt_versions_prompt` FOREIGN KEY (`prompt_key`) REFERENCES `fstack_ts_prompts`(`key`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `fstack_ts_audit_entity` ON `fstack_ts_audit_events` (`entity_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `fstack_ts_jobs_status` ON `fstack_ts_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `fstack_ts_jobs_lease` ON `fstack_ts_jobs` (`status`,`lease_until`);--> statement-breakpoint
CREATE INDEX `fstack_ts_model_prices_model` ON `fstack_ts_model_prices` (`model_id`);--> statement-breakpoint
CREATE INDEX `fstack_ts_calls_model` ON `fstack_ts_llm_calls` (`model`,`created_at`);