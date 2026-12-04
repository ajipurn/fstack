-- Workspace-wide preferences from Configure → Layout: one row per setting, the value as JSON.
-- A setting without a row reads as its default (routes.rs), so a new one needs no migration.
CREATE TABLE fstack_rs_settings (
  name VARCHAR(80) NOT NULL PRIMARY KEY,
  value JSON NOT NULL,
  updated_at DATETIME(3) NOT NULL
);
