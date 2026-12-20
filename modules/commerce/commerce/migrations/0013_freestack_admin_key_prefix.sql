-- Forward migration 0013 (FreeStack v1.4.0, additive and D1 foreign_keys=ON safe):
-- Relax the starter_admin_agent_keys.key_prefix CHECK to accept both the legacy
-- a7s_adm_ prefix and the FreeStack fs_adm_ prefix. Published migration 0010 is
-- intentionally left untouched; this migration rebuilds the two dependent tables
-- child-first so foreign keys stay valid while DROP/RENAME run with FK enforcement ON.

CREATE TABLE starter_admin_agent_keys_new (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES starter_admin_agents(id),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  key_hash TEXT NOT NULL UNIQUE CHECK (length(key_hash) = 64),
  key_prefix TEXT NOT NULL CHECK ((key_prefix LIKE 'fs_adm_%' OR key_prefix LIKE 'a7s_adm_%') AND length(key_prefix) BETWEEN 12 AND 18),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT
);
INSERT INTO starter_admin_agent_keys_new (
  id, agent_id, label, key_hash, key_prefix, created_by, created_at,
  expires_at, last_used_at, revoked_at, revoked_by
)
SELECT
  id, agent_id, label, key_hash, key_prefix, created_by, created_at,
  expires_at, last_used_at, revoked_at, revoked_by
FROM starter_admin_agent_keys;

CREATE TABLE starter_admin_approvals_new (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL UNIQUE REFERENCES starter_admin_executions(id),
  agent_id TEXT NOT NULL REFERENCES starter_admin_agents(id),
  key_id TEXT NOT NULL REFERENCES starter_admin_agent_keys_new(id),
  operation_id TEXT NOT NULL,
  target_id TEXT,
  risk TEXT NOT NULL CHECK (risk IN ('medium', 'high')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 2 AND 200),
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  input_hash TEXT NOT NULL CHECK (length(input_hash) = 64),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed', 'unknown', 'expired')),
  expires_at INTEGER NOT NULL,
  decided_by TEXT,
  decision_note TEXT,
  decided_at INTEGER,
  executed_at INTEGER,
  result_json TEXT,
  audit_id TEXT,
  created_at INTEGER NOT NULL
);
INSERT INTO starter_admin_approvals_new (
  id, execution_id, agent_id, key_id, operation_id, target_id, risk, reason,
  input_json, input_hash, status, expires_at, decided_by, decision_note,
  decided_at, executed_at, result_json, audit_id, created_at
)
SELECT
  id, execution_id, agent_id, key_id, operation_id, target_id, risk, reason,
  input_json, input_hash, status, expires_at, decided_by, decision_note,
  decided_at, executed_at, result_json, audit_id, created_at
FROM starter_admin_approvals;

-- Drop children before their parent, then rename so SQLite rewrites the FK in approvals_new.
DROP TABLE starter_admin_approvals;
DROP TABLE starter_admin_agent_keys;
ALTER TABLE starter_admin_agent_keys_new RENAME TO starter_admin_agent_keys;
ALTER TABLE starter_admin_approvals_new RENAME TO starter_admin_approvals;

CREATE INDEX starter_admin_agent_keys_agent
  ON starter_admin_agent_keys(agent_id, revoked_at, created_at DESC);
CREATE INDEX starter_admin_approvals_status_created
  ON starter_admin_approvals(status, created_at DESC);
CREATE INDEX starter_admin_approvals_agent_status
  ON starter_admin_approvals(agent_id, status, created_at DESC);

CREATE TRIGGER starter_guard_admin_agent_keys_no_delete
BEFORE DELETE ON starter_admin_agent_keys
BEGIN
  SELECT RAISE(ABORT, 'admin_agent_key_delete_forbidden');
END;

CREATE TRIGGER starter_guard_admin_approvals_no_delete
BEFORE DELETE ON starter_admin_approvals
BEGIN
  SELECT RAISE(ABORT, 'admin_approval_delete_forbidden');
END;
