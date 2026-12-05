BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE moji_social.moji_social_user_bans ADD COLUMN IF NOT EXISTS expires_at BIGINT;
ALTER TABLE moji_social.moji_social_admin_audit ADD COLUMN IF NOT EXISTS expires_at BIGINT;
COMMIT;
