BEGIN;
SET LOCAL search_path TO moji_social, pg_catalog;
CREATE TABLE IF NOT EXISTS moji_social_user_bans (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  banned_at BIGINT NOT NULL,
  banned_by TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 240)
);
CREATE TABLE IF NOT EXISTS moji_social_admin_audit (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('ban','unban')),
  reason TEXT NOT NULL CHECK(length(reason)<=240),
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS moji_admin_audit_subject ON moji_social_admin_audit(subject_id,created_at DESC);
GRANT SELECT, INSERT, DELETE ON moji_social_user_bans TO moji_social_app;
GRANT INSERT ON moji_social_admin_audit TO moji_social_app;
REVOKE ALL ON moji_social_user_bans, moji_social_admin_audit FROM PUBLIC;
COMMIT;
