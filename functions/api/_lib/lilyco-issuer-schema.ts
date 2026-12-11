const schema = [
  `CREATE TABLE IF NOT EXISTS lilyco_resource_accounts (
    upstream_id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE IF NOT EXISTS lilyco_resource_sessions (
    digest TEXT PRIMARY KEY NOT NULL,
    subject TEXT NOT NULL REFERENCES lilyco_resource_accounts(subject) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS lilyco_resource_sessions_expiry ON lilyco_resource_sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS lilyco_resource_codes (
    digest TEXT PRIMARY KEY NOT NULL,
    session_digest TEXT NOT NULL REFERENCES lilyco_resource_sessions(digest) ON DELETE CASCADE,
    client TEXT NOT NULL,
    challenge TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS lilyco_resource_codes_expiry ON lilyco_resource_codes(expires_at)`,
  `CREATE INDEX IF NOT EXISTS lilyco_resource_codes_session ON lilyco_resource_codes(session_digest)`,
  `CREATE TABLE IF NOT EXISTS lilyco_resource_limits (
    bucket TEXT PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS lilyco_resource_limits_expiry ON lilyco_resource_limits(expires_at)`,
];

const initialized = new WeakSet<D1Database>();

export async function prepareLilycoIssuer(db: D1Database) {
  if (initialized.has(db)) return;

  // Pages can provision its bound database without sharing a D1 management token.
  const existing = await db.prepare(`
    SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name IN
      ('lilyco_resource_accounts','lilyco_resource_sessions','lilyco_resource_codes','lilyco_resource_limits')
  `).first<{ tables: number }>();
  if (existing?.tables !== 4) await db.batch(schema.map(query => db.prepare(query)));
  initialized.add(db);
}
