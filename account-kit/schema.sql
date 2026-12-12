CREATE TABLE IF NOT EXISTS profiles (
  subject TEXT PRIMARY KEY NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0,1))
);
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  site TEXT NOT NULL,
  subject TEXT NOT NULL REFERENCES profiles(subject),
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS by_subject ON sessions(subject);
CREATE INDEX IF NOT EXISTS by_expiry ON sessions(expires);
CREATE TRIGGER IF NOT EXISTS revoke_on_block AFTER UPDATE OF blocked ON profiles
WHEN NEW.blocked = 1 BEGIN
  DELETE FROM sessions WHERE subject = NEW.subject;
END;
CREATE TABLE IF NOT EXISTS links (
  site TEXT NOT NULL,
  legacy TEXT NOT NULL,
  subject TEXT NOT NULL REFERENCES profiles(subject),
  PRIMARY KEY (site,legacy),
  UNIQUE (site,subject)
);
