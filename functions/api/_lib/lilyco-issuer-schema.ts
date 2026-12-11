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

  // This index is created last, after all issuer tables and other indexes exist.
  try {
    await db.prepare(
      "SELECT 1 FROM lilyco_resource_limits INDEXED BY lilyco_resource_limits_expiry WHERE expires_at>0 LIMIT 1",
    ).first();
  } catch (error) {
    if (!(error instanceof Error) || !/no such (table|index)/i.test(error.message)) {
      console.error("Lilyco issuer schema check failed", String(error).slice(0, 220));
      throw error;
    }
    try {
      for (const query of schema) await db.prepare(query).run();
    } catch (failure) {
      console.error("Lilyco issuer schema initialization failed", String(failure).slice(0, 220));
      throw failure;
    }
  }
  initialized.add(db);
}
