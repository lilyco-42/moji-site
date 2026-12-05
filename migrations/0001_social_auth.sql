CREATE TABLE IF NOT EXISTS social_users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL CHECK(length(password_hash)=64),
  salt TEXT NOT NULL CHECK(length(salt)=32),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK(length(token_hash)=64),
  user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS social_sessions_expiry ON social_sessions(expires_at);
CREATE INDEX IF NOT EXISTS social_sessions_user ON social_sessions(user_id);

CREATE TABLE IF NOT EXISTS social_auth_limits (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts>0)
);

CREATE INDEX IF NOT EXISTS social_auth_limits_expiry ON social_auth_limits(expires_at);
