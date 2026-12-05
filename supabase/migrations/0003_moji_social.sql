BEGIN;
CREATE SCHEMA IF NOT EXISTS moji_social;
REVOKE ALL ON SCHEMA moji_social FROM PUBLIC;
SET LOCAL search_path TO moji_social, pg_catalog;
CREATE TABLE IF NOT EXISTS social_users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL CHECK(length(password_hash)=64),
  salt TEXT NOT NULL CHECK(length(salt)=32),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS social_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK(length(token_hash)=64),
  user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS social_sessions_expiry ON social_sessions(expires_at);
CREATE INDEX IF NOT EXISTS social_sessions_user ON social_sessions(user_id);

CREATE TABLE IF NOT EXISTS social_auth_limits (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  expires_at BIGINT NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts>0)
);

CREATE INDEX IF NOT EXISTS social_auth_limits_expiry ON social_auth_limits(expires_at);

CREATE TABLE IF NOT EXISTS moji_social_works (
  work_id TEXT PRIMARY KEY, title TEXT NOT NULL, href TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_reactions (
  user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES moji_social_works(work_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('favorite','like')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY(user_id,work_id,kind)
);
CREATE INDEX IF NOT EXISTS moji_reaction_work ON moji_social_reactions(work_id,kind);
CREATE INDEX IF NOT EXISTS moji_reaction_time ON moji_social_reactions(created_at,work_id,kind);
CREATE TABLE IF NOT EXISTS moji_social_comments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES moji_social_works(work_id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500), created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS moji_comment_work ON moji_social_comments(work_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS moji_comment_user ON moji_social_comments(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS moji_comment_time ON moji_social_comments(created_at,work_id);


DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='moji_social_app') THEN
    CREATE ROLE moji_social_app LOGIN NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA moji_social TO moji_social_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA moji_social TO moji_social_app;
REVOKE ALL ON ALL TABLES IN SCHEMA moji_social FROM PUBLIC;
COMMIT;
