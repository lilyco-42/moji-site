BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path TO moji_social, pg_catalog;
CREATE TABLE IF NOT EXISTS moji_social_recommendation_preferences (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  genres_json TEXT NOT NULL CHECK(length(genres_json)<=128),
  use_history INTEGER NOT NULL CHECK(use_history IN (0,1)),
  share_aggregate INTEGER NOT NULL CHECK(share_aggregate IN (0,1) AND share_aggregate<=use_history),
  updated_at BIGINT NOT NULL
);
GRANT SELECT, INSERT, UPDATE, DELETE ON moji_social_recommendation_preferences TO moji_social_app;
REVOKE ALL ON moji_social_recommendation_preferences FROM PUBLIC;
COMMIT;
