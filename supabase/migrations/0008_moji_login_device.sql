BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE moji_social.social_sessions ADD COLUMN IF NOT EXISTS device_summary TEXT;
COMMIT;
