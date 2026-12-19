-- Forward migration 0012 (purely additive, Cloudflare D1 foreign_keys=ON safe, zero edits to 0001..0011):
-- Payment chargeback/dispute tracking and batch freezes, canonical email alias map,
-- single-claim verified signup bonus ledger, scoped human-only View-As sessions,
-- built-in sensitive permissions, and database-level Last-Owner concurrency guard triggers.

CREATE TABLE IF NOT EXISTS starter_payment_disputes (
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 2 AND 32),
  environment TEXT NOT NULL CHECK (environment IN ('test', 'live')),
  payment_ref TEXT NOT NULL CHECK (length(payment_ref) BETWEEN 1 AND 160),
  dispute_ref TEXT NOT NULL CHECK (length(dispute_ref) BETWEEN 1 AND 160),
  charge_id TEXT REFERENCES starter_charges(id),
  order_id TEXT REFERENCES starter_orders(id),
  account_id TEXT REFERENCES starter_accounts(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
  dispute_amount INTEGER CHECK (dispute_amount IS NULL OR dispute_amount >= 0),
  currency TEXT CHECK (currency IS NULL OR length(currency) = 3),
  stage TEXT NOT NULL DEFAULT '' CHECK (length(stage) <= 32),
  reason TEXT,
  upstream_status TEXT NOT NULL DEFAULT '' CHECK (length(upstream_status) <= 64),
  evidence_due_at INTEGER,
  reclaim_applied INTEGER NOT NULL DEFAULT 0 CHECK (reclaim_applied IN (0, 1)),
  reclaimed_credits INTEGER NOT NULL DEFAULT 0 CHECK (reclaimed_credits >= 0),
  shortfall_credits INTEGER NOT NULL DEFAULT 0 CHECK (shortfall_credits >= 0),
  upstream_at_ms INTEGER NOT NULL CHECK (upstream_at_ms >= 0),
  source_event_ref TEXT NOT NULL,
  admin_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, environment, payment_ref),
  UNIQUE (provider, environment, dispute_ref)
);
CREATE INDEX IF NOT EXISTS starter_payment_disputes_status
  ON starter_payment_disputes(environment, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS starter_payment_disputes_charge
  ON starter_payment_disputes(charge_id, status);

CREATE TABLE IF NOT EXISTS starter_dispute_freezes (
  charge_id TEXT PRIMARY KEY REFERENCES starter_credit_batches(id),
  dispute_provider TEXT NOT NULL,
  dispute_environment TEXT NOT NULL,
  dispute_payment_ref TEXT NOT NULL,
  window_id TEXT,
  created_window INTEGER NOT NULL DEFAULT 0 CHECK (created_window IN (0, 1)),
  previous_window_status TEXT CHECK (previous_window_status IS NULL OR previous_window_status IN ('active', 'disputed', 'refunded')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS starter_dispute_freezes_dispute
  ON starter_dispute_freezes(dispute_provider, dispute_environment, dispute_payment_ref);

CREATE TABLE IF NOT EXISTS starter_email_aliases (
  email_canon_hash TEXT PRIMARY KEY CHECK (length(email_canon_hash) = 64),
  user_id TEXT NOT NULL REFERENCES starter_users(id) ON DELETE CASCADE,
  verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'magic_link',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS starter_email_aliases_user ON starter_email_aliases(user_id);

-- Irreversible signup benefit claims survive account tombstoning / user deletion (no ON DELETE CASCADE on user_id).
-- order_id and charge_id intentionally have NO foreign keys so the claim row can be inserted first inside the
-- same atomic batch without circular FK deadlocks between claims, orders, charges, and credit batches.
CREATE TABLE IF NOT EXISTS starter_benefit_claims (
  benefit_code TEXT NOT NULL CHECK (length(benefit_code) BETWEEN 1 AND 64),
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64),
  user_id TEXT NOT NULL REFERENCES starter_users(id),
  account_id TEXT NOT NULL REFERENCES starter_accounts(id),
  order_id TEXT NOT NULL,
  charge_id TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units > 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (benefit_code, subject_hash),
  UNIQUE (benefit_code, user_id),
  UNIQUE (benefit_code, order_id),
  UNIQUE (benefit_code, charge_id)
);
CREATE INDEX IF NOT EXISTS starter_benefit_claims_account ON starter_benefit_claims(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS starter_admin_view_as_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  admin_actor_id TEXT NOT NULL,
  admin_user_id TEXT,
  admin_session_hash TEXT,
  target_user_id TEXT NOT NULL REFERENCES starter_users(id) ON DELETE CASCADE,
  target_account_id TEXT NOT NULL REFERENCES starter_accounts(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 2 AND 200),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + 900),
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS starter_admin_view_as_admin_active
  ON starter_admin_view_as_sessions(admin_actor_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS starter_admin_view_as_target
  ON starter_admin_view_as_sessions(target_user_id, created_at DESC);

-- Built-in sensitive permissions (explicitly granted to super_admin; '*' wildcard also matches).
INSERT OR IGNORE INTO starter_admin_permissions(
  id, code, resource, action, title, description, is_sensitive, created_at
) VALUES (
  'perm_redeem_export', 'admin.redeem.export', 'redeem', 'export',
  'Export Redeem Codes CSV', 'Export full plaintext redeem codes as CSV with immutable audit.', 1, unixepoch()
);
INSERT OR IGNORE INTO starter_admin_permissions(
  id, code, resource, action, title, description, is_sensitive, created_at
) VALUES (
  'perm_users_view_as', 'admin.users.view_as', 'users', 'view_as',
  'Scoped Read-Only View-As', 'Start human-only 15-minute read-only troubleshooting view of a user account.', 1, unixepoch()
);
INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES
  ('role_super_admin', 'admin.redeem.export'),
  ('role_super_admin', 'admin.users.view_as');

-- Last-Owner concurrent ban / role deactivation / wildcard permission removal guard triggers.
-- Every trigger only fires when current active verified non-banned non-deleted owners >= 1 and the
-- post-statement remaining active verified non-banned non-deleted super_admin/wildcard owners would drop to 0.

CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_status_insert
BEFORE INSERT ON starter_user_status
WHEN ((NEW.banned_at IS NOT NULL AND (NEW.banned_until IS NULL OR NEW.banned_until > unixepoch()))
      OR NEW.deleted_at IS NOT NULL)
 AND EXISTS (
   SELECT 1
     FROM starter_admin_user_roles ur
     JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
     LEFT JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
     JOIN starter_users u ON u.id = ur.user_id
    WHERE u.id = NEW.user_id
      AND (r.code = 'super_admin' OR rp.permission_code = '*')
      AND u.email_verified = 1
      AND u.login_hash NOT LIKE 'deleted:%'
      AND u.login_hash NOT LIKE 'merged:%'
 )
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.id <> NEW.user_id
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) < 1 THEN RAISE(ABORT, 'last_owner_protected') END;
END;

CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_status_update
BEFORE UPDATE OF banned_at, banned_until, deleted_at ON starter_user_status
WHEN OLD.deleted_at IS NULL
 AND (
   (NEW.banned_at IS NOT NULL
    AND (NEW.banned_until IS NULL OR NEW.banned_until > unixepoch())
    AND (OLD.banned_at IS NULL OR (OLD.banned_until IS NOT NULL AND OLD.banned_until <= unixepoch())))
   OR NEW.deleted_at IS NOT NULL
 )
 AND EXISTS (
   SELECT 1
     FROM starter_admin_user_roles ur
     JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
     LEFT JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
     JOIN starter_users u ON u.id = ur.user_id
    WHERE u.id = NEW.user_id
      AND (r.code = 'super_admin' OR rp.permission_code = '*')
      AND u.email_verified = 1
      AND u.login_hash NOT LIKE 'deleted:%'
      AND u.login_hash NOT LIKE 'merged:%'
 )
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.id <> NEW.user_id
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) < 1 THEN RAISE(ABORT, 'last_owner_protected') END;
END;

CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_role_status
BEFORE UPDATE OF status ON starter_admin_roles
WHEN OLD.status = 'active'
 AND NEW.status <> 'active'
 AND (
   OLD.code = 'super_admin'
   OR EXISTS (
     SELECT 1 FROM starter_admin_role_permissions rp
      WHERE rp.role_id = OLD.id AND rp.permission_code = '*'
   )
 )
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) >= 1
  AND (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active' AND orl.id <> OLD.id
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) < 1
  THEN RAISE(ABORT, 'last_owner_protected') END;
END;

CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_perm_delete
BEFORE DELETE ON starter_admin_role_permissions
WHEN OLD.permission_code = '*'
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) >= 1
  AND (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp
        ON orp.role_id = orl.id AND orp.permission_code = '*'
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE orl.id <> OLD.role_id AND (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) < 1
  THEN RAISE(ABORT, 'last_owner_protected') END;
END;

CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_perm_update
BEFORE UPDATE OF permission_code ON starter_admin_role_permissions
WHEN OLD.permission_code = '*' AND NEW.permission_code <> '*'
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp ON orp.role_id = orl.id
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) >= 1
  AND (
    SELECT COUNT(DISTINCT ou.id)
      FROM starter_users ou
      JOIN starter_admin_user_roles our ON our.user_id = ou.id
      JOIN starter_admin_roles orl ON orl.id = our.role_id AND orl.status = 'active'
      LEFT JOIN starter_admin_role_permissions orp
        ON orp.role_id = orl.id AND orp.permission_code = '*'
      LEFT JOIN starter_user_status ost ON ost.user_id = ou.id
     WHERE orl.id <> OLD.role_id AND (orl.code = 'super_admin' OR orp.permission_code = '*')
       AND ou.email_verified = 1
       AND ou.login_hash NOT LIKE 'deleted:%'
       AND ou.login_hash NOT LIKE 'merged:%'
       AND ost.deleted_at IS NULL
       AND (ost.banned_at IS NULL OR (ost.banned_until IS NOT NULL AND ost.banned_until <= unixepoch()))
  ) < 1
  THEN RAISE(ABORT, 'last_owner_protected') END;
END;

-- Canonical email hash and disposable-domain hint for magic-link verification batches.
-- Nullable additive columns (no FK, no default): legacy 4-column rows remain valid and unaffected.
ALTER TABLE starter_login_links ADD COLUMN email_canon_hash TEXT;
ALTER TABLE starter_login_links ADD COLUMN email_disposable INTEGER;

-- Canonical email hash recorded when issuing verification links (nullable, no FK).
ALTER TABLE starter_email_verifications ADD COLUMN email_canon_hash TEXT;
ALTER TABLE starter_email_verifications ADD COLUMN email_disposable INTEGER;
