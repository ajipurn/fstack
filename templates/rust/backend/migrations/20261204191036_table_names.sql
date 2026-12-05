-- Table names say what a table holds: master_ for reference data people maintain, trans_ for
-- what the app records as work happens, sys_ for the framework's own machinery. Before this,
-- every table started with fstack_rs_ (0001). Rows, keys and foreign keys move with the tables.
RENAME TABLE
  fstack_rs_sessions TO sys_sessions,
  fstack_rs_login_attempts TO sys_login_attempts,
  fstack_rs_agent_runs TO trans_agent_runs,
  fstack_rs_agent_steps TO trans_agent_steps,
  fstack_rs_llm_calls TO trans_llm_calls,
  fstack_rs_notes TO trans_notes;

-- Keys named after the old prefix take their table's.
ALTER TABLE sys_sessions RENAME INDEX fstack_rs_sessions_expiry TO sys_sessions_expiry;
ALTER TABLE trans_agent_runs
  RENAME INDEX fstack_rs_runs_claim TO trans_runs_claim,
  RENAME INDEX fstack_rs_runs_created TO trans_runs_created;
ALTER TABLE trans_llm_calls
  RENAME INDEX fstack_rs_calls_created TO trans_calls_created,
  RENAME INDEX fstack_rs_calls_run TO trans_calls_run;
ALTER TABLE trans_notes RENAME INDEX fstack_rs_notes_step TO trans_notes_step;
-- MySQL can't rename a foreign key, so it is dropped and added back under the new name, in
-- the same statement: if adding it fails, the old one stays.
ALTER TABLE trans_agent_steps
  RENAME INDEX fstack_rs_steps_name TO trans_steps_name,
  DROP FOREIGN KEY fstack_rs_steps_run,
  ADD CONSTRAINT trans_steps_run FOREIGN KEY (run_id) REFERENCES trans_agent_runs (id) ON DELETE CASCADE;
