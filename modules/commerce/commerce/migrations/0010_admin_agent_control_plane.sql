-- Forward migration 0010 (Cloudflare D1 foreign_keys=ON safe, zero changes to 0001..0009):
-- Dedicated Site Admin Agent service principals, hash-only API keys,
-- reserve-before-run write idempotency ledger, and high-risk human approval queue.
-- Strictly independent from starter_users; soft-disable only (no hard delete / no ON DELETE CASCADE).

-- 1. Independent Admin Agent service principals (never stored in starter_users).
CREATE TABLE IF NOT EXISTS starter_admin_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json) AND json_type(capabilities_json) = 'array'),
  policy_json TEXT NOT NULL CHECK (json_valid(policy_json) AND json_type(policy_json) = 'object'),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  disabled_at INTEGER,
  disabled_by TEXT,
  disable_reason TEXT
);
CREATE INDEX IF NOT EXISTS starter_admin_agents_active
  ON starter_admin_agents(disabled_at, created_at DESC);

-- DB-enforced soft-disable invariant: hard deletion of any Admin Agent is permanently forbidden.
CREATE TRIGGER IF NOT EXISTS starter_guard_admin_agents_no_delete
BEFORE DELETE ON starter_admin_agents
BEGIN
  SELECT RAISE(ABORT, 'admin_agent_delete_forbidden');
END;

-- 2. Hash-only Admin Agent API keys (a7s_adm_<43-char base64url>; only SHA-256 hex stored).
CREATE TABLE IF NOT EXISTS starter_admin_agent_keys (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES starter_admin_agents(id),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  key_hash TEXT NOT NULL UNIQUE CHECK (length(key_hash) = 64),
  key_prefix TEXT NOT NULL CHECK (key_prefix LIKE 'a7s_adm_%' AND length(key_prefix) BETWEEN 12 AND 18),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS starter_admin_agent_keys_agent
  ON starter_admin_agent_keys(agent_id, revoked_at, created_at DESC);

-- Preserve issued key metadata permanently for immutable audit attribution.
CREATE TRIGGER IF NOT EXISTS starter_guard_admin_agent_keys_no_delete
BEFORE DELETE ON starter_admin_agent_keys
BEGIN
  SELECT RAISE(ABORT, 'admin_agent_key_delete_forbidden');
END;

-- 3. Reserve-before-run idempotent execution ledger for write operations.
-- key_id is strictly NOT NULL (defaults to 'session' for human browser calls) so UNIQUE enforces idempotency reliably.
-- quota_units tracks in-flight quota weight (e.g. ABS(delta) credits or 1 ban) to prevent concurrent quota bypass.
CREATE TABLE IF NOT EXISTS starter_admin_executions (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  agent_id TEXT,
  key_id TEXT NOT NULL DEFAULT 'session',
  channel TEXT NOT NULL CHECK (channel IN ('web', 'rest', 'mcp', 'cli', 'approval')),
  operation_id TEXT NOT NULL,
  target_id TEXT,
  idempotency_key TEXT NOT NULL,
  input_hash TEXT NOT NULL CHECK (length(input_hash) = 64),
  quota_units INTEGER NOT NULL DEFAULT 0 CHECK (quota_units >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'unknown', 'awaiting_approval')),
  http_status INTEGER,
  response_json TEXT,
  approval_id TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE (actor_id, key_id, operation_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS starter_admin_executions_created
  ON starter_admin_executions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS starter_admin_executions_agent_op
  ON starter_admin_executions(agent_id, operation_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS starter_admin_executions_status
  ON starter_admin_executions(status, created_at DESC);

-- Prevent hard deletion of execution ledger rows.
CREATE TRIGGER IF NOT EXISTS starter_guard_admin_executions_no_delete
BEFORE DELETE ON starter_admin_executions
BEGIN
  SELECT RAISE(ABORT, 'admin_execution_delete_forbidden');
END;

-- 4. High-risk / over-quota write operation human approval queue.
-- Plaintext secrets are strictly forbidden from entering input_json (enforced before enqueue).
CREATE TABLE IF NOT EXISTS starter_admin_approvals (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL UNIQUE REFERENCES starter_admin_executions(id),
  agent_id TEXT NOT NULL REFERENCES starter_admin_agents(id),
  key_id TEXT NOT NULL REFERENCES starter_admin_agent_keys(id),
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
CREATE INDEX IF NOT EXISTS starter_admin_approvals_status_created
  ON starter_admin_approvals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS starter_admin_approvals_agent_status
  ON starter_admin_approvals(agent_id, status, created_at DESC);

-- Prevent hard deletion of approval records to preserve governance audit evidence.
CREATE TRIGGER IF NOT EXISTS starter_guard_admin_approvals_no_delete
BEFORE DELETE ON starter_admin_approvals
BEGIN
  SELECT RAISE(ABORT, 'admin_approval_delete_forbidden');
END;
