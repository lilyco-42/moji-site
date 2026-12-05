CREATE TABLE IF NOT EXISTS moji_social_works (
  work_id TEXT PRIMARY KEY, title TEXT NOT NULL, href TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS moji_social_reactions (
  user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES moji_social_works(work_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('favorite','like')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,work_id,kind)
);
CREATE INDEX IF NOT EXISTS moji_reaction_work ON moji_social_reactions(work_id,kind);
CREATE INDEX IF NOT EXISTS moji_reaction_time ON moji_social_reactions(created_at,work_id,kind);
CREATE TABLE IF NOT EXISTS moji_social_comments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES moji_social_works(work_id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500), created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS moji_comment_work ON moji_social_comments(work_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS moji_comment_user ON moji_social_comments(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS moji_comment_time ON moji_social_comments(created_at,work_id);
