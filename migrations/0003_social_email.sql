CREATE TABLE IF NOT EXISTS moji_social_user_emails (
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL UNIQUE, verified_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_email_codes (
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL, code_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_email_limits (
 bucket_key TEXT PRIMARY KEY NOT NULL, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS moji_social_email_limit_expiry ON moji_social_email_limits(expires_at);
