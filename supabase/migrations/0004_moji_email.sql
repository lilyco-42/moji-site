BEGIN;
SET LOCAL search_path TO moji_social, pg_catalog;
CREATE TABLE IF NOT EXISTS moji_social_user_emails (
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL UNIQUE, verified_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_email_codes (
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL, code_hash TEXT NOT NULL, created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL, attempts BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_email_limits (
 bucket_key TEXT PRIMARY KEY NOT NULL, attempts BIGINT NOT NULL, expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS moji_social_email_limit_expiry ON moji_social_email_limits(expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON moji_social_user_emails, moji_social_email_codes, moji_social_email_limits TO moji_social_app;
REVOKE ALL ON moji_social_user_emails, moji_social_email_codes, moji_social_email_limits FROM PUBLIC;
COMMIT;
