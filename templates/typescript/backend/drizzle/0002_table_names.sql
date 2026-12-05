-- Table names say what a table holds: master_ for reference and configuration data people
-- maintain, trans_ for records the app produces as work happens, sys_ for the framework's own
-- machinery. Until this migration every table started with fstack_ts_ (0000, 0001), and the
-- migration history was fstack_ts_migrations. Rows, keys and the foreign key's target move
-- with the tables; the history moves in the same atomic RENAME, so a database is never left
-- with its tables under one set of names and its history under the other.
-- MySQL can't roll DDL back and has no IF EXISTS for renames, so the work is a procedure that
-- checks each step is still to do: running the migration again after a failure finishes the
-- job (a run that stops leaves the procedure behind; the next one replaces it). Each key is
-- checked and renamed on its own, so one a project dropped or renamed doesn't hold back the
-- others; the foreign key is dropped and added back in one ALTER TABLE, so its table is never
-- without it. Creating the procedure needs the CREATE ROUTINE and ALTER ROUTINE privileges.
DROP PROCEDURE IF EXISTS `sys_rename_tables_0002`;--> statement-breakpoint
CREATE PROCEDURE `sys_rename_tables_0002`()
BEGIN
  DECLARE message VARCHAR(1000);
  -- 1. The tables, while they still have their old names.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (
    'fstack_ts_providers', 'fstack_ts_prompts', 'fstack_ts_prompt_versions', 'fstack_ts_model_prices',
    'fstack_ts_llm_calls', 'fstack_ts_jobs',
    'fstack_ts_sessions', 'fstack_ts_login_attempts', 'fstack_ts_settings', 'fstack_ts_audit_events',
    'fstack_ts_worker_heartbeats'
  )) THEN
    -- A new name another app already uses: stop before anything changes.
    SELECT GROUP_CONCAT(table_name ORDER BY table_name SEPARATOR ', ') INTO message
    FROM information_schema.tables WHERE table_schema = DATABASE() AND (table_name IN (
      'master_providers', 'master_prompts', 'master_prompt_versions', 'master_model_prices',
      'trans_llm_calls', 'trans_jobs',
      'sys_sessions', 'sys_login_attempts', 'sys_settings', 'sys_audit_events', 'sys_worker_heartbeats'
    ) OR (table_name = 'sys_migrations' AND EXISTS (SELECT 1 FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_name = 'fstack_ts_migrations')));
    IF message IS NOT NULL THEN -- MySQL keeps 128 characters of it
      SET message = LEFT(CONCAT('No table was renamed: give this project a database of its own. Already taken: ', message), 128);
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = message;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'fstack_ts_migrations') THEN
      RENAME TABLE
        `fstack_ts_providers` TO `master_providers`,
        `fstack_ts_prompts` TO `master_prompts`,
        `fstack_ts_prompt_versions` TO `master_prompt_versions`,
        `fstack_ts_model_prices` TO `master_model_prices`,
        `fstack_ts_llm_calls` TO `trans_llm_calls`,
        `fstack_ts_jobs` TO `trans_jobs`,
        `fstack_ts_sessions` TO `sys_sessions`,
        `fstack_ts_login_attempts` TO `sys_login_attempts`,
        `fstack_ts_settings` TO `sys_settings`,
        `fstack_ts_audit_events` TO `sys_audit_events`,
        `fstack_ts_worker_heartbeats` TO `sys_worker_heartbeats`,
        `fstack_ts_migrations` TO `sys_migrations`;
    ELSE -- a new database: src/migrate.ts keeps its history in sys_migrations from the start
      RENAME TABLE
        `fstack_ts_providers` TO `master_providers`,
        `fstack_ts_prompts` TO `master_prompts`,
        `fstack_ts_prompt_versions` TO `master_prompt_versions`,
        `fstack_ts_model_prices` TO `master_model_prices`,
        `fstack_ts_llm_calls` TO `trans_llm_calls`,
        `fstack_ts_jobs` TO `trans_jobs`,
        `fstack_ts_sessions` TO `sys_sessions`,
        `fstack_ts_login_attempts` TO `sys_login_attempts`,
        `fstack_ts_settings` TO `sys_settings`,
        `fstack_ts_audit_events` TO `sys_audit_events`,
        `fstack_ts_worker_heartbeats` TO `sys_worker_heartbeats`;
    END IF;
  END IF;
  -- 2. Keys named after the old prefix take their table's (primary keys are always PRIMARY).
  -- RENAME INDEX changes only metadata, so each key that still has its old name is renamed on
  -- its own: one a project dropped or renamed is skipped, the others still move.
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'master_providers' AND index_name = 'fstack_ts_providers_name') THEN
    ALTER TABLE `master_providers` RENAME INDEX `fstack_ts_providers_name` TO `master_providers_name`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'master_model_prices' AND index_name = 'fstack_ts_model_prices_model') THEN
    ALTER TABLE `master_model_prices` RENAME INDEX `fstack_ts_model_prices_model` TO `master_model_prices_model`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'master_prompt_versions' AND index_name = 'fstack_ts_prompt_versions_number') THEN
    ALTER TABLE `master_prompt_versions` RENAME INDEX `fstack_ts_prompt_versions_number` TO `master_prompt_versions_number`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'master_prompt_versions' AND index_name = 'fstack_ts_prompt_versions_draft') THEN
    ALTER TABLE `master_prompt_versions` RENAME INDEX `fstack_ts_prompt_versions_draft` TO `master_prompt_versions_draft`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'trans_llm_calls' AND index_name = 'fstack_ts_calls_created') THEN
    ALTER TABLE `trans_llm_calls` RENAME INDEX `fstack_ts_calls_created` TO `trans_calls_created`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'trans_llm_calls' AND index_name = 'fstack_ts_calls_prompt') THEN
    ALTER TABLE `trans_llm_calls` RENAME INDEX `fstack_ts_calls_prompt` TO `trans_calls_prompt`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'trans_llm_calls' AND index_name = 'fstack_ts_calls_model') THEN
    ALTER TABLE `trans_llm_calls` RENAME INDEX `fstack_ts_calls_model` TO `trans_calls_model`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'trans_jobs' AND index_name = 'fstack_ts_jobs_status') THEN
    ALTER TABLE `trans_jobs` RENAME INDEX `fstack_ts_jobs_status` TO `trans_jobs_status`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'trans_jobs' AND index_name = 'fstack_ts_jobs_lease') THEN
    ALTER TABLE `trans_jobs` RENAME INDEX `fstack_ts_jobs_lease` TO `trans_jobs_lease`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'sys_sessions' AND index_name = 'fstack_ts_sessions_expiry') THEN
    ALTER TABLE `sys_sessions` RENAME INDEX `fstack_ts_sessions_expiry` TO `sys_sessions_expiry`;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
    AND table_name = 'sys_audit_events' AND index_name = 'fstack_ts_audit_entity') THEN
    ALTER TABLE `sys_audit_events` RENAME INDEX `fstack_ts_audit_entity` TO `sys_audit_entity`;
  END IF;
  -- MySQL can't rename a foreign key: it is dropped and added back under the new name in the
  -- same statement, so if adding it fails, the old one stays.
  IF EXISTS (SELECT 1 FROM information_schema.table_constraints WHERE constraint_schema = DATABASE()
    AND table_name = 'master_prompt_versions' AND constraint_name = 'fstack_ts_prompt_versions_prompt') THEN
    ALTER TABLE `master_prompt_versions`
      DROP FOREIGN KEY `fstack_ts_prompt_versions_prompt`,
      ADD CONSTRAINT `master_prompt_versions_prompt` FOREIGN KEY (`prompt_key`)
        REFERENCES `master_prompts`(`key`) ON DELETE no action ON UPDATE no action;
  END IF;
END;--> statement-breakpoint
CALL `sys_rename_tables_0002`();--> statement-breakpoint
DROP PROCEDURE `sys_rename_tables_0002`;
