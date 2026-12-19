-- Forward migration 0011 (Cloudflare D1 foreign_keys=ON safe, purely additive):
-- 1) Redeem code batches, codes, and per-(batch_no, account_id) unique redemption records.
-- 2) Safe https:// receipt/invoice URL cache decoupled from starter_charges.
-- 3) Private R2 user avatar metadata decoupled from starter_preferences.

CREATE TABLE IF NOT EXISTS starter_redeem_batches (
  batch_no TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  kind TEXT NOT NULL CHECK (kind IN ('credits', 'subscription')),
  credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
  credit_expire_days INTEGER CHECK (credit_expire_days IS NULL OR (credit_expire_days >= 1 AND credit_expire_days <= 3650)),
  plan_sku TEXT,
  plan_feature TEXT,
  duration_days INTEGER CHECK (duration_days IS NULL OR (duration_days >= 1 AND duration_days <= 1825)),
  total_codes INTEGER NOT NULL CHECK (total_codes BETWEEN 1 AND 10000),
  prefix TEXT NOT NULL DEFAULT '' CHECK (length(prefix) <= 16),
  code_expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  environment TEXT NOT NULL CHECK (environment IN ('test', 'live')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (kind = 'credits' AND credits > 0 AND plan_sku IS NULL AND duration_days IS NULL)
    OR
    (kind = 'subscription' AND plan_sku IS NOT NULL AND length(plan_sku) BETWEEN 1 AND 160 AND duration_days IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS starter_redeem_batches_env_created
  ON starter_redeem_batches(environment, created_at DESC);

CREATE TABLE IF NOT EXISTS starter_redeem_codes (
  code TEXT PRIMARY KEY,
  batch_no TEXT NOT NULL REFERENCES starter_redeem_batches(batch_no),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'redeemed', 'disabled', 'revoked')),
  redeemed_by_user_id TEXT REFERENCES starter_users(id),
  redeemed_account_id TEXT REFERENCES starter_accounts(id),
  redeemed_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS starter_redeem_codes_batch_status
  ON starter_redeem_codes(batch_no, status, code);
CREATE INDEX IF NOT EXISTS starter_redeem_codes_account
  ON starter_redeem_codes(redeemed_account_id, redeemed_at DESC)
  WHERE redeemed_account_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS starter_redeem_records (
  id TEXT PRIMARY KEY,
  batch_no TEXT NOT NULL REFERENCES starter_redeem_batches(batch_no),
  code TEXT NOT NULL UNIQUE REFERENCES starter_redeem_codes(code),
  user_id TEXT NOT NULL REFERENCES starter_users(id),
  account_id TEXT NOT NULL REFERENCES starter_accounts(id),
  account_kind TEXT NOT NULL CHECK (account_kind IN ('personal', 'team')),
  kind TEXT NOT NULL CHECK (kind IN ('credits', 'subscription')),
  order_id TEXT NOT NULL REFERENCES starter_orders(id),
  charge_id TEXT NOT NULL UNIQUE REFERENCES starter_charges(id),
  credits_granted INTEGER NOT NULL DEFAULT 0 CHECK (credits_granted >= 0),
  plan_sku TEXT,
  period_starts INTEGER,
  period_expires INTEGER,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'revoked')),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT,
  reclaimed_credits INTEGER NOT NULL DEFAULT 0 CHECK (reclaimed_credits >= 0),
  UNIQUE (batch_no, account_id)
);
CREATE INDEX IF NOT EXISTS starter_redeem_records_account_created
  ON starter_redeem_records(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS starter_redeem_records_user_created
  ON starter_redeem_records(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS starter_charge_invoices (
  charge_id TEXT PRIMARY KEY REFERENCES starter_charges(id),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 2 AND 32),
  environment TEXT NOT NULL CHECK (environment IN ('test', 'live')),
  receipt_url TEXT NOT NULL CHECK (receipt_url LIKE 'https://%'),
  document_kind TEXT NOT NULL DEFAULT 'receipt' CHECK (document_kind IN ('receipt', 'invoice')),
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS starter_charge_invoices_env_fetched
  ON starter_charge_invoices(environment, fetched_at DESC);

CREATE TABLE IF NOT EXISTS starter_user_avatars (
  user_id TEXT PRIMARY KEY REFERENCES starter_users(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 2097152),
  sha256 TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Atomic DB-level guard: prevents committing any redemption ledger/order/batch rows
-- when the conditional UPDATE on starter_redeem_codes matched 0 rows (disabled, expired,
-- wrong environment, or already redeemed), rolling back the entire D1 db.batch() atomically.
CREATE TRIGGER IF NOT EXISTS starter_guard_redeem_record_insert
BEFORE INSERT ON starter_redeem_records
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM starter_redeem_codes c
      JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
     WHERE c.code = NEW.code
       AND c.batch_no = NEW.batch_no
       AND c.status = 'redeemed'
       AND c.redeemed_by_user_id = NEW.user_id
       AND c.redeemed_account_id = NEW.account_id
       AND b.status = 'active'
       AND (b.code_expires_at IS NULL OR b.code_expires_at > unixepoch())
  ) THEN RAISE(ABORT, 'redeem_code_unavailable') END;
END;
