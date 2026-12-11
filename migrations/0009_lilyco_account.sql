CREATE TABLE IF NOT EXISTS moji_social_lilyco_accounts (
  subject TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES social_users(id) ON DELETE CASCADE
);
