import allowed from "../../../shared/archive-allowed.json" with { type: "json" };

type Env = { BOOKS: R2Bucket; WISHES: R2Bucket; MOJI_ARCHIVE_KEY?: string };
const denied = () => new Response(null, {status: 403});
const share = (url: unknown) => typeof url === "string" && /^https:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9_-]{1,64}$/.test(url);

export async function archiveStore(request: Request, env: Env, path: string) {
  if (!env.MOJI_ARCHIVE_KEY || request.headers.get("Authorization") !== "Bearer " + env.MOJI_ARCHIVE_KEY) return denied();
  const page = /^moji-pages\/(pages\/([\w-]+)\/[\w./-]+\.(?:avif|webp|jpg|jpeg|png))$/.exec(path);
  const entry = /^moji-wishes\/(offline\/v1\/([\w-]+)\.json)$/.exec(path);
  const index = path === "moji-wishes/offline/index.json";
  if (path.includes("..") || (!index && !allowed.includes(page?.[2] ?? entry?.[2] ?? ""))) return denied();
  const key = page?.[1] ?? entry?.[1] ?? "offline/index.json";
  const headers = { "Cache-Control": "private, no-store" };
  if (request.method === "GET") {
    const file = await (page ? env.BOOKS : env.WISHES).get(key);
    return new Response(file?.body ?? null, {status: file ? 200 : 404, headers});
  }
  if (page || request.method !== "PUT" || Number(request.headers.get("content-length")) > 120000) return denied();
  const raw = await request.text();
  if (raw.length > 120000) return denied();
  try {
    const value = JSON.parse(raw);
    if (index) {
      if (!Array.isArray(value) || !value.length || !value.every(x => allowed.includes(x.id) && share(x.quarkUrl) && x.readerHref === "#/series/"+x.id && typeof x.title === "string" && Number.isInteger(x.pages))) return denied();
    } else if (!share(value.url) || !Array.isArray(value.chapters) || !/^[a-f0-9]{64}$/.test(value.digest)) return denied();
  } catch { return denied(); }
  await env.WISHES.put(key, raw);
  return new Response(null, {status:204, headers});
}
