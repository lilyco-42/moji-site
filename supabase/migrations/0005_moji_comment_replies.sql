BEGIN;
-- Keep the reply after the parent is deleted; the API displays a tombstone.
ALTER TABLE moji_social.moji_social_comments ADD COLUMN IF NOT EXISTS reply_to TEXT;
COMMIT;
