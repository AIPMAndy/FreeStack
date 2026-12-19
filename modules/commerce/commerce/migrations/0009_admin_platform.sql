-- Forward migration 0009 (Cloudflare D1 foreign_keys=ON safe, zero changes to 0001..0008):
-- Adds first-touch user attribution, lightweight RBAC, allowlisted business events,
-- encrypted runtime config, in-app support tickets, optional dynamic blog CMS,
-- and idempotent proactive refund claim locking.

-- 1. First-touch user attribution & registration timestamp (1:1 extension without altering starter_users)
CREATE TABLE IF NOT EXISTS starter_user_attributions (
  user_id TEXT PRIMARY KEY REFERENCES starter_users(id) ON DELETE CASCADE,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  referrer TEXT,
  country TEXT,
  locale TEXT,
  initial_ip_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_starter_user_attr_created
  ON starter_user_attributions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_starter_user_attr_utm_source
  ON starter_user_attributions(utm_source);
CREATE INDEX IF NOT EXISTS idx_starter_user_attr_country
  ON starter_user_attributions(country);

-- Backfill existing users idempotently using earliest observed session or order timestamp
INSERT OR IGNORE INTO starter_user_attributions(user_id, created_at)
SELECT
  u.id,
  COALESCE(
    (SELECT MIN(sd.started)
       FROM starter_sessions s
       JOIN starter_session_details sd ON sd.token_hash = s.token_hash
      WHERE s.user_id = u.id AND sd.started IS NOT NULL),
    (SELECT MIN(o.created) FROM starter_orders o WHERE o.buyer_id = u.id),
    unixepoch()
  )
FROM starter_users u;

-- 2. Lightweight RBAC (4 tables)
CREATE TABLE IF NOT EXISTS starter_admin_roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS starter_admin_permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  resource TEXT NOT NULL,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_sensitive INTEGER NOT NULL DEFAULT 0 CHECK (is_sensitive IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_starter_admin_perms_resource
  ON starter_admin_permissions(resource, action);

CREATE TABLE IF NOT EXISTS starter_admin_user_roles (
  user_id TEXT NOT NULL REFERENCES starter_users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES starter_admin_roles(id) ON DELETE CASCADE,
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_starter_admin_user_roles_role
  ON starter_admin_user_roles(role_id);

CREATE TABLE IF NOT EXISTS starter_admin_role_permissions (
  role_id TEXT NOT NULL REFERENCES starter_admin_roles(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES starter_admin_permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

-- Seed system roles (idempotent)
INSERT OR IGNORE INTO starter_admin_roles(id, code, name, description, is_system, status, created_at, updated_at) VALUES
  ('role_super_admin', 'super_admin', 'Super Admin', 'Full site governance including financial, security, and RBAC administration.', 1, 'active', unixepoch(), unixepoch()),
  ('role_admin', 'admin', 'Admin', 'Day-to-day operations without sensitive financial, password reset, export, or RBAC escalation rights.', 1, 'active', unixepoch(), unixepoch()),
  ('role_support', 'support', 'Support', 'Read-only customer & billing context plus support ticket replies.', 1, 'active', unixepoch(), unixepoch()),
  ('role_viewer', 'viewer', 'Viewer', 'Read-only analytics, funnels, and operational dashboards.', 1, 'active', unixepoch(), unixepoch());

-- Seed canonical permission catalog (is_sensitive=1 codes are excluded from admin.* wildcard expansion)
INSERT OR IGNORE INTO starter_admin_permissions(id, code, resource, action, title, description, is_sensitive, created_at) VALUES
  ('perm_star', '*', 'system', 'all', 'Full Super Admin Access', 'Unrestricted human owner platform access (never grantable to Agents).', 1, unixepoch()),
  ('perm_admin_access', 'admin.access', 'admin', 'access', 'Access Admin Console', 'Enter the admin console shell.', 0, unixepoch()),
  ('perm_analytics_read', 'admin.analytics.read', 'analytics', 'read', 'Read Analytics & Funnels', 'View A7s analytics, overview KPIs, funnels, and ops health.', 0, unixepoch()),
  ('perm_users_read', 'admin.users.read', 'users', 'read', 'Read Users & Timelines', 'View user directory, 360 profile, and event timeline.', 0, unixepoch()),
  ('perm_users_ban', 'admin.users.ban', 'users', 'ban', 'Suspend & Unban Users', 'Suspend or restore non-privileged user accounts.', 1, unixepoch()),
  ('perm_passwords_reset', 'admin.passwords.reset', 'passwords', 'reset', 'Reset User Passwords', 'Human-only password reset with full session revocation.', 1, unixepoch()),
  ('perm_credits_read', 'admin.credits.read', 'credits', 'read', 'Read Credit Ledger', 'View credit batches, ledger history, and adjustments.', 0, unixepoch()),
  ('perm_credits_adjust', 'admin.credits.adjust', 'credits', 'adjust', 'Adjust Account Credits', 'Grant or deduct account credit balances.', 1, unixepoch()),
  ('perm_plans_grant', 'admin.plans.grant', 'plans', 'grant', 'Direct Plan Grant', 'Grant subscription plans directly to accounts.', 1, unixepoch()),
  ('perm_rbac_read', 'admin.rbac.read', 'rbac', 'read', 'Read Roles & Permissions', 'Inspect RBAC roles, bindings, and permission catalog.', 0, unixepoch()),
  ('perm_rbac_write', 'admin.rbac.write', 'rbac', 'write', 'Manage Roles & Permissions', 'Human-only RBAC mutations guarded by ceiling & Last-Owner.', 1, unixepoch()),
  ('perm_orders_read', 'admin.orders.read', 'orders', 'read', 'Read Orders', 'View payment orders and charge details.', 0, unixepoch()),
  ('perm_orders_refund', 'admin.orders.refund', 'orders', 'refund', 'Issue Upstream Refunds', 'Trigger full refunds via payment providers.', 1, unixepoch()),
  ('perm_subscriptions_read', 'admin.subscriptions.read', 'subscriptions', 'read', 'Read Subscriptions', 'View subscription lifecycle and active windows.', 0, unixepoch()),
  ('perm_reviews_read', 'admin.reviews.read', 'reviews', 'read', 'Read Billing Reviews', 'View refund reviews and period conflicts.', 0, unixepoch()),
  ('perm_reviews_resolve', 'admin.reviews.resolve', 'reviews', 'resolve', 'Resolve Billing Reviews', 'Resolve CAS period conflicts and billing anomalies.', 1, unixepoch()),
  ('perm_redeem_read', 'admin.redeem.read', 'redeem', 'read', 'Read Redeem Codes', 'View redeem batches, codes, and redemptions.', 0, unixepoch()),
  ('perm_redeem_write', 'admin.redeem.write', 'redeem', 'write', 'Create Redeem Batches', 'Mint new credit or subscription redeem codes.', 1, unixepoch()),
  ('perm_redeem_revoke', 'admin.redeem.revoke', 'redeem', 'revoke', 'Revoke Redeem Records', 'Disable codes or reclaim redeemed entitlements.', 1, unixepoch()),
  ('perm_blog_read', 'admin.blog.read', 'blog', 'read', 'Read Blog Posts & Categories', 'View dynamic and static blog posts and categories.', 0, unixepoch()),
  ('perm_blog_write', 'admin.blog.write', 'blog', 'write', 'Manage Blog Posts & Categories', 'Create, edit, publish, and archive dynamic blog content.', 0, unixepoch()),
  ('perm_waitlist_read', 'admin.waitlist.read', 'waitlist', 'read', 'Read Waitlist Leads', 'Browse and filter waitlist leads and source stats.', 0, unixepoch()),
  ('perm_waitlist_export', 'admin.waitlist.export', 'waitlist', 'export', 'Export Waitlist CSV', 'Export full unmasked waitlist emails as CSV.', 1, unixepoch()),
  ('perm_tickets_read', 'admin.tickets.read', 'tickets', 'read', 'Read Support Tickets', 'Browse customer support threads.', 0, unixepoch()),
  ('perm_tickets_write', 'admin.tickets.write', 'tickets', 'write', 'Manage Ticket Status', 'Close, reopen, or prioritize support tickets.', 0, unixepoch()),
  ('perm_tickets_reply', 'admin.tickets.reply', 'tickets', 'reply', 'Reply to Support Tickets', 'Post admin replies and dispatch email notifications.', 0, unixepoch()),
  ('perm_media_read', 'admin.media.read', 'media', 'read', 'Read AI & Media Jobs', 'Inspect media generation queues and failure diagnostics.', 0, unixepoch()),
  ('perm_media_write', 'admin.media.write', 'media', 'write', 'Retry & Cancel Media Jobs', 'Re-enqueue eligible failed or needs_review media jobs.', 0, unixepoch()),
  ('perm_settings_read', 'admin.settings.read', 'settings', 'read', 'Read Runtime Settings', 'Inspect masked dynamic configuration groups.', 0, unixepoch()),
  ('perm_settings_write', 'admin.settings.write', 'settings', 'write', 'Update Runtime Settings', 'Modify runtime configuration values.', 1, unixepoch()),
  ('perm_settings_test', 'admin.settings.test', 'settings', 'test', 'Run Connectivity Tests', 'Execute live outbound connectivity tests with overrides.', 1, unixepoch()),
  ('perm_notify_test', 'admin.notify.test', 'notify', 'test', 'Test Ops Notify Channels', 'Send test alerts to configured ops notification channels.', 0, unixepoch()),
  ('perm_system_read', 'admin.system.read', 'system', 'read', 'Check Starter Updates', 'Check upstream release status.', 0, unixepoch()),
  ('perm_audit_read', 'admin.audit.read', 'audit', 'read', 'Read Audit Logs', 'Inspect immutable admin audit and execution records.', 0, unixepoch()),
  ('perm_agents_manage', 'admin.agents.manage', 'agents', 'manage', 'Manage Admin Agents', 'Human-only agent account and key control plane.', 1, unixepoch()),
  ('perm_approvals_decide', 'admin.approvals.decide', 'approvals', 'decide', 'Approve High-Risk Actions', 'Human-only approval queue decision control plane.', 1, unixepoch());

-- Bind default role permissions (super_admin gets '*', admin excludes sensitive money/RBAC/password/export codes)
INSERT OR IGNORE INTO starter_admin_role_permissions(role_id, permission_code) VALUES
  ('role_super_admin', '*'),
  ('role_admin', 'admin.access'),
  ('role_admin', 'admin.analytics.read'),
  ('role_admin', 'admin.users.read'),
  ('role_admin', 'admin.credits.read'),
  ('role_admin', 'admin.orders.read'),
  ('role_admin', 'admin.subscriptions.read'),
  ('role_admin', 'admin.reviews.read'),
  ('role_admin', 'admin.redeem.read'),
  ('role_admin', 'admin.rbac.read'),
  ('role_admin', 'admin.blog.read'),
  ('role_admin', 'admin.blog.write'),
  ('role_admin', 'admin.waitlist.read'),
  ('role_admin', 'admin.tickets.read'),
  ('role_admin', 'admin.tickets.write'),
  ('role_admin', 'admin.tickets.reply'),
  ('role_admin', 'admin.media.read'),
  ('role_admin', 'admin.media.write'),
  ('role_admin', 'admin.audit.read'),
  ('role_admin', 'admin.settings.read'),
  ('role_admin', 'admin.notify.test'),
  ('role_admin', 'admin.system.read'),
  ('role_support', 'admin.access'),
  ('role_support', 'admin.users.read'),
  ('role_support', 'admin.orders.read'),
  ('role_support', 'admin.subscriptions.read'),
  ('role_support', 'admin.credits.read'),
  ('role_support', 'admin.waitlist.read'),
  ('role_support', 'admin.tickets.read'),
  ('role_support', 'admin.tickets.write'),
  ('role_support', 'admin.tickets.reply'),
  ('role_viewer', 'admin.access'),
  ('role_viewer', 'admin.analytics.read'),
  ('role_viewer', 'admin.users.read'),
  ('role_viewer', 'admin.orders.read'),
  ('role_viewer', 'admin.subscriptions.read'),
  ('role_viewer', 'admin.credits.read'),
  ('role_viewer', 'admin.reviews.read'),
  ('role_viewer', 'admin.waitlist.read'),
  ('role_viewer', 'admin.media.read');

-- 3. Allowlisted dual-path user business events
CREATE TABLE IF NOT EXISTS starter_user_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES starter_users(id) ON DELETE CASCADE,
  account_id TEXT REFERENCES starter_accounts(id),
  event_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('client', 'server')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_starter_user_events_user_time
  ON starter_user_events(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_starter_user_events_name_time
  ON starter_user_events(event_name, created_at DESC);

-- 4. Encrypted dynamic runtime configuration (aligned with kernel/runtime-config.ts)
CREATE TABLE IF NOT EXISTS starter_runtime_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

-- 5. In-app support tickets (2 tables; all writes via D1 db.batch())
CREATE TABLE IF NOT EXISTS starter_support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES starter_users(id) ON DELETE SET NULL,
  account_id TEXT REFERENCES starter_accounts(id) ON DELETE SET NULL,
  reply_email_hash TEXT,
  reply_email_encrypted TEXT,
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 2 AND 160),
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('general', 'billing', 'technical', 'account', 'other')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved', 'closed')),
  locale TEXT NOT NULL DEFAULT 'en',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_reply_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_starter_support_tickets_status_updated
  ON starter_support_tickets(status, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_starter_support_tickets_user
  ON starter_support_tickets(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS starter_support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES starter_support_tickets(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'admin', 'system')),
  sender_id TEXT,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  email_notified INTEGER NOT NULL DEFAULT 0 CHECK (email_notified IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_starter_support_messages_ticket
  ON starter_support_messages(ticket_id, created_at ASC, id ASC);

-- 6. Optional dynamic blog categories & posts (compatible with static Markdown; zero Tiptap)
CREATE TABLE IF NOT EXISTS starter_blog_categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT 'en',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS starter_blog_posts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'en',
  category_id TEXT REFERENCES starter_blog_categories(id) ON DELETE SET NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  summary TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL DEFAULT '',
  cover_url TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  author_id TEXT NOT NULL,
  published_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (slug, locale)
);
CREATE INDEX IF NOT EXISTS idx_starter_blog_posts_status_pub
  ON starter_blog_posts(status, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_starter_blog_posts_category
  ON starter_blog_posts(category_id);

-- 7. Proactive upstream refund claim lock (5-minute timeout retry + deterministic upstream idempotencyKey)
CREATE TABLE IF NOT EXISTS starter_order_refund_claims (
  charge_id TEXT PRIMARY KEY REFERENCES starter_charges(id),
  order_id TEXT NOT NULL REFERENCES starter_orders(id),
  provider TEXT NOT NULL,
  environment TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'pending', 'succeeded', 'failed')),
  refund_ref TEXT,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_starter_refund_claims_order
  ON starter_order_refund_claims(order_id, updated_at DESC);

-- Atomic Last-Owner guard against concurrent removal of the final active super_admin / '*' role binding.
CREATE TRIGGER IF NOT EXISTS starter_guard_last_owner_unassign
BEFORE DELETE ON starter_admin_user_roles
WHEN EXISTS (
  SELECT 1
    FROM starter_admin_roles r
   WHERE r.id = OLD.role_id
     AND r.status = 'active'
     AND (
       r.code = 'super_admin'
       OR EXISTS (
         SELECT 1 FROM starter_admin_role_permissions rp
          WHERE rp.role_id = r.id AND rp.permission_code = '*'
       )
     )
)
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT ur.user_id)
      FROM starter_admin_user_roles ur
      JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
      LEFT JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
      JOIN starter_users u ON u.id = ur.user_id
      LEFT JOIN starter_user_status st ON st.user_id = u.id
     WHERE NOT (ur.user_id = OLD.user_id AND ur.role_id = OLD.role_id)
       AND (r.code = 'super_admin' OR rp.permission_code = '*')
       AND u.email_verified = 1
       AND u.login_hash NOT LIKE 'deleted:%'
       AND st.deleted_at IS NULL
       AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))
  ) < 1 THEN RAISE(ABORT, 'last_owner_protected') END;
END;
