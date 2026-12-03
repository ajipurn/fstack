CREATE TABLE `fstack_ts_llm_calls` (
	`id` char(36) NOT NULL,
	`provider_name` varchar(100) NOT NULL,
	`provider_kind` varchar(32) NOT NULL,
	`model` varchar(191) NOT NULL,
	`prompt_key` varchar(64) NOT NULL,
	`prompt_version` int unsigned NOT NULL,
	`prompt_digest` char(64) NOT NULL,
	`status` enum('ok','error') NOT NULL,
	`error` varchar(255),
	`input_tokens` int unsigned NOT NULL,
	`output_tokens` int unsigned NOT NULL,
	`cache_read_tokens` int unsigned NOT NULL,
	`cache_write_tokens` int unsigned NOT NULL,
	`cost_usd` decimal(20,10),
	`pricing` json,
	`latency_ms` int unsigned NOT NULL,
	`source` enum('dashboard','api') NOT NULL,
	`created_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_llm_calls_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_login_attempts` (
	`window` char(24) NOT NULL,
	`failures` int unsigned NOT NULL,
	CONSTRAINT `fstack_ts_login_attempts_window` PRIMARY KEY(`window`)
);
--> statement-breakpoint
CREATE TABLE `fstack_ts_sessions` (
	`id` char(64) NOT NULL,
	`expires_at` char(24) NOT NULL,
	CONSTRAINT `fstack_ts_sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `fstack_ts_calls_created` ON `fstack_ts_llm_calls` (`created_at`);--> statement-breakpoint
CREATE INDEX `fstack_ts_calls_prompt` ON `fstack_ts_llm_calls` (`prompt_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `fstack_ts_sessions_expiry` ON `fstack_ts_sessions` (`expires_at`);