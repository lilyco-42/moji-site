CREATE TABLE IF NOT EXISTS moji_social.moji_social_lilyco_accounts (
  subject TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES moji_social.social_users(id) ON DELETE CASCADE
);

GRANT SELECT, INSERT ON moji_social.moji_social_lilyco_accounts TO moji_social_app;
