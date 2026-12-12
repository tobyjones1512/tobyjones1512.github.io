-- Caffeine Media store. Run once: npm run db:init
CREATE TABLE IF NOT EXISTS licences (
  id TEXT PRIMARY KEY,
  product TEXT NOT NULL,
  email TEXT NOT NULL,
  download_code TEXT NOT NULL UNIQUE,
  cardholder_name TEXT NOT NULL,
  card_brand TEXT,
  card_last4 TEXT,
  vault_id TEXT,
  paypal_customer_id TEXT,
  network_txn_id TEXT,
  network TEXT,
  status TEXT NOT NULL DEFAULT 'active',      -- active | past_due | expired | revoked
  current_period_end INTEGER NOT NULL,        -- ms since epoch
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  renewal_attempts INTEGER NOT NULL DEFAULT 0,
  next_renewal_try INTEGER,
  reminder_sent_for INTEGER,                  -- period end the reminder email was sent for
  initial_order_id TEXT UNIQUE,               -- legacy, unused
  subscription_id TEXT,                       -- PayPal subscription (I-...)
  plan TEXT,                                  -- plan key within the product (NULL = the product's default plan)
  last_synced INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS licences_subscription ON licences(subscription_id);
CREATE INDEX IF NOT EXISTS licences_email ON licences(email, product);
CREATE INDEX IF NOT EXISTS licences_renew ON licences(status, current_period_end);

CREATE TABLE IF NOT EXISTS pending_orders (
  order_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                         -- purchase | verify
  product TEXT NOT NULL,
  email TEXT,
  licence_id TEXT,
  purpose TEXT,                               -- download | activate | manage
  session_id TEXT,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  licence_id TEXT NOT NULL,
  kind TEXT NOT NULL,                         -- initial | renewal
  order_id TEXT,
  capture_id TEXT,
  amount TEXT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  licence_id TEXT,
  ip TEXT,
  outcome TEXT NOT NULL,                      -- start | ok | fail
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS verifications_ip ON verifications(ip, created_at);
CREATE INDEX IF NOT EXISTS verifications_lic ON verifications(licence_id, created_at);

CREATE TABLE IF NOT EXISTS activation_sessions (
  session_id TEXT PRIMARY KEY,
  licence_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS activations (
  token_hash TEXT PRIMARY KEY,
  licence_id TEXT NOT NULL,
  device TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activations_lic ON activations(licence_id, created_at);

CREATE TABLE IF NOT EXISTS grants (
  token_hash TEXT PRIMARY KEY,
  licence_id TEXT NOT NULL,
  kind TEXT NOT NULL,                         -- download (single use) | manage
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
