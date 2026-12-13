-- Unified Serverless Points Wallet & Independent Product Entitlements
-- Shared across all Lilyco products (moji, cutout, proxy) via Supabase Postgres + Hyperdrive.
-- One unified points wallet; independent per-product SKUs & entitlements.

BEGIN;

CREATE TABLE IF NOT EXISTS moji_social.lilyco_wallets (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES moji_social.social_users(id) ON DELETE CASCADE,
  paid_balance BIGINT NOT NULL DEFAULT 0 CHECK (paid_balance >= 0),
  bonus_balance BIGINT NOT NULL DEFAULT 0 CHECK (bonus_balance >= 0),
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS moji_social.lilyco_wallet_ledger (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES moji_social.social_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('topup', 'redeem', 'adjust', 'migrate', 'refund')),
  paid_delta BIGINT NOT NULL DEFAULT 0,
  bonus_delta BIGINT NOT NULL DEFAULT 0,
  balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS lilyco_wallet_ledger_user_time
  ON moji_social.lilyco_wallet_ledger (user_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS moji_social.lilyco_entitlements (
  user_id TEXT NOT NULL REFERENCES moji_social.social_users(id) ON DELETE CASCADE,
  product_code TEXT NOT NULL CHECK (product_code IN ('moji', 'cutout', 'proxy')),
  tier TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, product_code)
);

CREATE INDEX IF NOT EXISTS lilyco_entitlements_product_expiry
  ON moji_social.lilyco_entitlements (product_code, expires_at);

CREATE TABLE IF NOT EXISTS moji_social.lilyco_orders (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES moji_social.social_users(id) ON DELETE CASCADE,
  product_code TEXT NOT NULL CHECK (product_code IN ('moji', 'cutout', 'proxy')),
  sku_code TEXT NOT NULL,
  tier TEXT NOT NULL,
  points_spent BIGINT NOT NULL CHECK (points_spent >= 0),
  duration_days INTEGER NOT NULL CHECK (duration_days > 0),
  status TEXT NOT NULL CHECK (status IN ('paid', 'fulfilled', 'refunded')),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS lilyco_orders_user_time
  ON moji_social.lilyco_orders (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS moji_social.lilyco_payment_intents (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES moji_social.social_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('afdian', 'alipay', 'stripe', 'admin')),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  points_credit BIGINT NOT NULL CHECK (points_credit > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
  external_order_no TEXT UNIQUE,
  checkout_url TEXT,
  created_at BIGINT NOT NULL,
  paid_at BIGINT
);

CREATE INDEX IF NOT EXISTS lilyco_payment_intents_user_time
  ON moji_social.lilyco_payment_intents (user_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  moji_social.lilyco_wallets,
  moji_social.lilyco_wallet_ledger,
  moji_social.lilyco_entitlements,
  moji_social.lilyco_orders,
  moji_social.lilyco_payment_intents
TO moji_social_app;

REVOKE ALL ON
  moji_social.lilyco_wallets,
  moji_social.lilyco_wallet_ledger,
  moji_social.lilyco_entitlements,
  moji_social.lilyco_orders,
  moji_social.lilyco_payment_intents
FROM PUBLIC;

-- Allow server-side moji_social_app role (via Cloudflare Hyperdrive) to read/write when Supabase auto-enables RLS.
ALTER TABLE moji_social.lilyco_wallets DISABLE ROW LEVEL SECURITY;
ALTER TABLE moji_social.lilyco_wallet_ledger DISABLE ROW LEVEL SECURITY;
ALTER TABLE moji_social.lilyco_entitlements DISABLE ROW LEVEL SECURITY;
ALTER TABLE moji_social.lilyco_orders DISABLE ROW LEVEL SECURITY;
ALTER TABLE moji_social.lilyco_payment_intents DISABLE ROW LEVEL SECURITY;

COMMIT;
