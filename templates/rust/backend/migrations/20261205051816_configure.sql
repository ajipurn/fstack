-- Configure → Providers, Models & pricing and Prompts: the model connections, prices and
-- versioned prompts people maintain in the dashboard (master_), and what each run and model
-- call records about them. The same tables as the default and TypeScript templates.

-- A connection to a model API. `openai` also covers every OpenAI-compatible URL (Workers AI,
-- Microsoft Foundry, Bedrock Mantle, Ollama…). The key is encrypted (AES-256-GCM under
-- APP_ENCRYPTION_KEY, the row's id as associated data) and never sent back.
CREATE TABLE master_providers (
  id CHAR(36) NOT NULL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  -- openai | anthropic | bedrock | google
  kind VARCHAR(16) NOT NULL,
  -- chat | responses (openai only)
  protocol VARCHAR(16) NOT NULL DEFAULT 'chat',
  base_url VARCHAR(500) NOT NULL DEFAULT '',
  region VARCHAR(60) NOT NULL DEFAULT '',
  -- The models.dev provider id its prices come from; '' derives it from kind and base URL.
  catalog_id VARCHAR(80) NOT NULL DEFAULT '',
  -- The model ids it serves, as its last connection test listed them.
  models JSON NOT NULL,
  encrypted_secret TEXT NOT NULL,
  secret_hint VARCHAR(40) NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  -- Optimistic lock: a save names the revision it loaded.
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  last_tested_at DATETIME(3) NULL,
  last_test_ok BOOLEAN NULL,
  last_test_ms INT UNSIGNED NULL,
  last_test_message VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY master_providers_name (name)
);

-- USD per million tokens, as models.dev publishes them, or set by hand (`manual`), which a
-- sync never overwrites.
CREATE TABLE master_model_prices (
  catalog_id VARCHAR(80) NOT NULL,
  model_id VARCHAR(200) NOT NULL,
  name VARCHAR(200) NOT NULL DEFAULT '',
  input DOUBLE NULL,
  output DOUBLE NULL,
  cache_read DOUBLE NULL,
  cache_write DOUBLE NULL,
  -- Context tiers: other rates past a number of input tokens.
  tiers JSON NULL,
  context_limit INT UNSIGNED NULL,
  output_limit INT UNSIGNED NULL,
  reasoning BOOLEAN NOT NULL DEFAULT FALSE,
  -- models.dev | manual
  source VARCHAR(16) NOT NULL DEFAULT 'models.dev',
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (catalog_id, model_id),
  INDEX master_model_prices_model (model_id)
);

-- A prompt and the version runs use. Rolling back is pointing it at an older version.
CREATE TABLE master_prompts (
  `key` VARCHAR(80) NOT NULL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  active_version_id CHAR(36) NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL
);

-- At most one draft per prompt (autosaved), and published versions that never change: their
-- SHA-256 digest is what each call records.
CREATE TABLE master_prompt_versions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  prompt_key VARCHAR(80) NOT NULL,
  version INT UNSIGNED NOT NULL,
  -- draft | published | retired
  status VARCHAR(16) NOT NULL,
  `system` LONGTEXT NOT NULL,
  user_template LONGTEXT NOT NULL,
  -- The {{placeholders}} of both texts, in first-seen order.
  variables JSON NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  -- ui | file (backend/prompts/*.md)
  source VARCHAR(8) NOT NULL DEFAULT 'ui',
  digest CHAR(64) NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  -- dashboard | api, or NULL for `migrate`
  created_by VARCHAR(16) NULL,
  created_at DATETIME(3) NOT NULL,
  published_at DATETIME(3) NULL,
  -- MySQL has no partial unique index: a column set only on drafts makes "one draft per
  -- prompt" a unique key.
  draft_key VARCHAR(80) GENERATED ALWAYS AS (CASE WHEN status = 'draft' THEN prompt_key ELSE NULL END) STORED,
  UNIQUE KEY master_prompt_versions_number (prompt_key, version),
  UNIQUE KEY master_prompt_versions_draft (draft_key),
  CONSTRAINT master_prompt_versions_prompt FOREIGN KEY (prompt_key) REFERENCES master_prompts (`key`)
);

-- What a run asks: the provider, model and prompt version are fixed when it is queued, so a
-- run that waits days for an approval carries on as it started. Runs from before keep NULL
-- and use the agent's current settings.
ALTER TABLE trans_agent_runs
  ADD COLUMN provider_id CHAR(36) NULL AFTER turns,
  ADD COLUMN model VARCHAR(200) NULL AFTER provider_id,
  ADD COLUMN prompt_version_id CHAR(36) NULL AFTER model;

-- Each call keeps the provider's name (it may be renamed or removed later), the prompt
-- version and its digest, and the rates it was priced at: history is never re-priced.
ALTER TABLE trans_llm_calls
  MODIFY COLUMN provider VARCHAR(160) NOT NULL,
  MODIFY COLUMN model VARCHAR(200) NOT NULL,
  ADD COLUMN provider_id CHAR(36) NULL AFTER run_id,
  ADD COLUMN prompt_key VARCHAR(80) NULL AFTER model,
  ADD COLUMN prompt_version_id CHAR(36) NULL AFTER prompt_key,
  ADD COLUMN prompt_version INT UNSIGNED NULL AFTER prompt_version_id,
  ADD COLUMN prompt_digest CHAR(64) NULL AFTER prompt_version,
  ADD COLUMN cache_write_tokens INT UNSIGNED NOT NULL DEFAULT 0 AFTER cache_read_tokens,
  ADD COLUMN pricing JSON NULL AFTER cost_usd,
  ADD INDEX trans_calls_prompt (prompt_key, created_at),
  ADD INDEX trans_calls_version (prompt_version_id);
