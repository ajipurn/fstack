-- Every table starts with fstack_rs_, so the project can share a database with other apps.
-- Times are UTC.

CREATE TABLE fstack_rs_sessions (
  id CHAR(64) NOT NULL PRIMARY KEY,
  expires_at DATETIME(3) NOT NULL,
  INDEX fstack_rs_sessions_expiry (expires_at)
);

CREATE TABLE fstack_rs_login_attempts (
  window_start DATETIME(3) NOT NULL PRIMARY KEY,
  failures INT UNSIGNED NOT NULL
);

CREATE TABLE fstack_rs_agent_runs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  question TEXT NOT NULL,
  -- queued | running | waiting | completed | failed
  status VARCHAR(16) NOT NULL,
  answer MEDIUMTEXT NULL,
  error VARCHAR(500) NULL,
  -- While waiting: the tool call a person has to approve ("1.2") and what it would do.
  approval_label VARCHAR(32) NULL,
  awaiting VARCHAR(500) NULL,
  turns INT UNSIGNED NOT NULL DEFAULT 0,
  lease_token CHAR(36) NULL,
  leased_until DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  INDEX fstack_rs_runs_claim (status, leased_until),
  INDEX fstack_rs_runs_created (created_at)
);

-- The journal: one row per finished step, so a run that stops for any reason
-- replays these and continues from the first step without a row.
CREATE TABLE fstack_rs_agent_steps (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id CHAR(36) NOT NULL,
  name VARCHAR(191) NOT NULL,
  -- model | tool | approval
  kind VARCHAR(16) NOT NULL,
  output MEDIUMTEXT NOT NULL,
  tries INT UNSIGNED NOT NULL,
  started_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NOT NULL,
  UNIQUE KEY fstack_rs_steps_name (run_id, name),
  CONSTRAINT fstack_rs_steps_run FOREIGN KEY (run_id) REFERENCES fstack_rs_agent_runs (id) ON DELETE CASCADE
);

-- One row per provider request, successful or not. No prompts or outputs.
CREATE TABLE fstack_rs_llm_calls (
  id CHAR(36) NOT NULL PRIMARY KEY,
  run_id CHAR(36) NULL,
  provider VARCHAR(64) NOT NULL,
  model VARCHAR(191) NOT NULL,
  -- ok | error
  status VARCHAR(8) NOT NULL,
  error VARCHAR(255) NULL,
  input_tokens INT UNSIGNED NOT NULL,
  output_tokens INT UNSIGNED NOT NULL,
  cache_read_tokens INT UNSIGNED NOT NULL,
  cost_usd DOUBLE NULL,
  latency_ms INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX fstack_rs_calls_created (created_at),
  INDEX fstack_rs_calls_run (run_id)
);

CREATE TABLE fstack_rs_notes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id CHAR(36) NOT NULL,
  -- The step that saved it: a retried step finds its note instead of adding another.
  step VARCHAR(191) NOT NULL,
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY fstack_rs_notes_step (run_id, step)
);
