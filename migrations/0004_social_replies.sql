-- Keep the reply after the parent is deleted; the API displays a tombstone.
ALTER TABLE moji_social_comments ADD COLUMN reply_to TEXT;
