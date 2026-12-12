import {linkProfile, type ResourceStore} from "./resource-store";
type Link = {user_id: string};

export async function communityUserId(db: ResourceStore, subject: string, currentId?: string) {
  const generatedId = "lilyco:" + subject;
  if (currentId?.startsWith("lilyco:") && currentId !== generatedId) return null;

  if (!("prepare" in db)) return linkProfile(db, subject, currentId);
  const proposed = currentId ?? generatedId;
  const find = async () => db.prepare("SELECT user_id FROM lilyco_resource_community_links WHERE subject=?")
    .bind(subject).first<Link>();
  let linked = await find().catch(async () => {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS lilyco_resource_community_links (
        subject TEXT PRIMARY KEY NOT NULL REFERENCES lilyco_resource_accounts(subject) ON DELETE CASCADE,
        user_id TEXT NOT NULL UNIQUE
      )
    `).run();
    return find();
  });
  if (!linked) {
    await db.prepare("INSERT INTO lilyco_resource_community_links(subject,user_id) VALUES(?,?) ON CONFLICT DO NOTHING")
      .bind(subject, proposed).run();
    linked = await find();
  }
  return linked && (!currentId || linked.user_id === currentId) ? linked.user_id : null;
}
