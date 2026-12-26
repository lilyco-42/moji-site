import { archiveStore } from "./api/_lib/archive-store";
import { getSocialUser } from "./api/_lib/social-auth";
import { openSocialPostgres } from "./api/_lib/social-postgres";
import { safeManwaCover } from "./api/_lib/catalog-cover";
import { ledger, Exhausted } from "./api/_lib/reading";
import { sessionBinding, grant, validGrant } from "./api/_lib/page-grant";
import { recordSampledHit } from "./api/_lib/site-quota";
import rules from "../shared/reading.json" with { type: "json" };

type Env = {
  MOJI_ARCHIVE_KEY?: string;
  LILYCO_STUDIO_SSO?: string;
  DB: D1Database;
  WISHES: R2Bucket;
  BOOKS: R2Bucket;
  ASSETS: Fetcher;
  MOJI_SOCIAL_DATABASE_URL?: string;
  MOJI_SOCIAL_HYPERDRIVE?: Hyperdrive;
  MOJI_SOCIAL_DB_LOCAL_DEV?: string;
  MOJI_MODERATION_ENABLED?: string;
};
type Ctx = EventContext<Env, string, Record<string, unknown>>;
type Book = { id: string; chapters: { id: string; pages: string[] }[] };
const fail = (status: number, error: string) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
const privateResponse = (response: Response, cache = false) => {
  const out = new Response(response.body, response);
  out.headers.set(
    "Cache-Control",
    cache ? "private, max-age=900" : "private, no-store",
  );
  out.headers.append("Vary", "Cookie");
  out.headers.delete("Access-Control-Allow-Origin");
  return out;
};
async function identity({ env, request }: Ctx) {
  const upstream = env.MOJI_SOCIAL_HYPERDRIVE?.connectionString;
  const connection = upstream || env.MOJI_SOCIAL_DATABASE_URL;
  const pg = connection
    ? openSocialPostgres(
        connection,
        env.MOJI_SOCIAL_DB_LOCAL_DEV === "1",
        !!upstream,
      )
    : null;
  try {
    return await getSocialUser({
      env: {
        DB: pg?.db ?? env.DB,
        MOJI_MODERATION_ENABLED: env.MOJI_MODERATION_ENABLED,
      },
      req: { header: (name) => request.headers.get(name) ?? undefined },
    });
  } finally {
    if (pg) await pg.close();
  }
}
async function media(ctx: Ctx, path: string) {
  if (
    !/^\/(covers|pages)\/[a-zA-Z0-9_.\/-]+\.(?:avif|jpg|jpeg|png|webp)$/i.test(
      path,
    ) ||
    path.includes("..")
  )
    return fail(404, "图片不存在");
  const obj = await ctx.env.BOOKS.get(path.slice(1));
  if (!obj) return fail(404, "图片不存在");
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "private, max-age=900");
  headers.set("Vary", "Cookie");
  return new Response(ctx.request.method === "HEAD" ? null : obj.body, {
    headers,
  });
}
function isCover(path: string) {
  if (!/^\/api\/md\/img\/u_[a-zA-Z0-9_-]+={0,2}$/.test(path)) return false;
  try {
    const src = atob(
      path.slice("/api/md/img/u_".length).replace(/-/g, "+").replace(/_/g, "/"),
    );
    return (
      safeManwaCover(src) &&
      /^\/en_images\/\d+\/cover\/[a-z0-9_-]+\.[a-z]+$/i.test(
        new URL(src).pathname,
      )
    );
  } catch {
    return false;
  }
}
// Keep cloud storage off the repeated chapter-open path. Never cache sessions.
const links = new Map<string,{until:number; url?:string; chapters:string[]}>();
async function archiveLink(store:R2Bucket, work:string, chapter:string) {
  let link=links.get(work);
  if (!link || link.until<=Date.now()) {
    try {
      const obj=await store.get("offline/v1/"+work+".json");
      const data=await obj?.json<{url:string;chapters:string[]}>();
      const valid = data && /^https:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+$/.test(data.url) && Array.isArray(data.chapters);
      link={until:Date.now()+300000,url:valid?data.url:undefined,chapters:valid?data.chapters:[]};
      if(links.size>=256) links.clear();
      links.set(work,link);
    } catch { return undefined; }
  }
  return link.chapters.includes(chapter)?link.url:undefined;
}
async function local(ctx: Ctx, id: string, url: URL) {
  const work = url.searchParams.get("work");
  if (!work || !/^[a-zA-Z0-9_-]{1,120}$/.test(work))
    return fail(400, "作品编号无效");
  const catalog = await ctx.env.ASSETS.fetch(
    new Request(new URL("/search/reader/" + work + ".json", url)),
  );
  if (!catalog.ok)
    return fail(catalog.status === 404 ? 404 : 503, rules.ui.retry);
  const book = await catalog.json<Book>();
  if (book.id !== work) return fail(404, "未找到作品");
  const chapter = book?.chapters.find(
    (c) => c.id === url.searchParams.get("chapter"),
  );
  if (!book || !chapter?.pages.length) return fail(404, "未找到章节");
  const paths = chapter.pages.map((src) => {
    const page = new URL(src);
    if (
      page.origin !== "https://media.lilyco42.top" ||
      !page.pathname.startsWith("/pages/")
    )
      throw new Error("bad_manifest");
    return page.pathname;
  });
  const quota = await ledger(ctx.env.WISHES, id, {
    kind: "read",
    work: "local:" + book.id,
  });
  const quark = await archiveLink(ctx.env.WISHES, work, chapter.id);
  return Response.json({
    quota, quark,
    pages: await grant(ctx.env.WISHES, sessionBinding(ctx.request), paths),
  });
}
async function online(ctx: Ctx, id: string) {
  // Reject exhausted readers before contacting the source. Charge only after validation.
  const token = new URL(ctx.request.url).pathname.split("/").pop() ?? "";
  const match = /^(mw|wc)_([a-zA-Z0-9]+)_[a-zA-Z0-9]+$/.exec(token);
  if (match)
    await ledger(ctx.env.WISHES, id, {
      kind: "check",
      work: (match[1] === "mw" ? "manwa:" : "weebcentral:") + match[2],
    });
  const response = await ctx.next();
  if (!response.ok) return response;
  const data = await response.json<{
    mangaId: string;
    source: string;
    pages: string[];
    index: number;
  }>();
  if (
    !data.mangaId ||
    !["manwa", "weebcentral", "mangadex"].includes(data.source) ||
    !Array.isArray(data.pages) ||
    !data.pages.length ||
    !data.pages.every(
      (page) => typeof page === "string" && page.startsWith("/api/md/img/"),
    ) ||
    (data.source !== "mangadex" && !(data.index >= 0))
  )
    return fail(404, "章节不属于该作品");
  const quota = await ledger(ctx.env.WISHES, id, {
    kind: "read",
    work: data.source + ":" + data.mangaId,
  });
  const pages = await grant(
    ctx.env.WISHES,
    sessionBinding(ctx.request),
    data.pages,
  );
  return Response.json({ ...data, pages, quota });
}
async function reader(ctx: Ctx, user: string, url: URL) {
  const path = url.pathname;
  if (path === "/api/reading/status" && ctx.request.method === "GET")
    return Response.json(
      await ledger(ctx.env.WISHES, user, { kind: "status" }),
    );
  if (path === "/covers" || path.startsWith("/covers/"))
    return media(ctx, path);
  const localBook = path === "/api/reading/local";
  const chapter = /^\/api\/(md|mw)\/chapter\//.test(path);
  const checkin = path === "/api/reading/checkin";
  if (!localBook && !chapter && !checkin) return ctx.next();
  const origin = ctx.request.headers.get("Origin");
  if (
    (origin && origin !== url.origin) ||
    ctx.request.headers.get("X-Moji-Reader") !== "1" ||
    ctx.request.method !== (chapter ? "GET" : "POST")
  )
    return fail(403, "请从阅读器打开");
  if (checkin)
    return Response.json(
      await ledger(ctx.env.WISHES, user, { kind: "reward", task: "checkin" }),
    );
  return localBook ? local(ctx, user, url) : online(ctx, user);
}
const CDN_ASSETS =
  "https://lilyco-d3gxcay0md44930a2-1542625266.tcloudbaseapp.com/moji/assets/";
const cdnReady = new Map<string, { ok: boolean; until: number }>();

async function isCdnAssetReady(assetName: string, origin: string) {
  const key = `${origin}|${assetName}`;
  const cached = cdnReady.get(key);
  const now = Date.now();
  if (cached && cached.until > now) return cached.ok;
  let ok = false;
  try {
    const res = await fetch(`${CDN_ASSETS}${assetName}`, {
      method: "HEAD",
      headers: { Origin: origin },
      signal: AbortSignal.timeout(1500),
    });
    const acao = res.headers.get("access-control-allow-origin") || "";
    ok = res.ok && (acao === origin || acao === "*");
  } catch {
    ok = false;
  }
  if (cdnReady.size >= 32) cdnReady.clear();
  cdnReady.set(key, { ok, until: now + (ok ? 300_000 : 60_000) });
  return ok;
}

async function serveShell(ctx: Ctx, url: URL) {
  const res =
    url.pathname === "/index.html"
      ? await ctx.env.ASSETS.fetch(new Request(new URL("/", url), ctx.request))
      : await ctx.next();
  if (!res.ok) return res;
  const rawCountry = String(
    (ctx.request as Request & { cf?: { country?: string } }).cf?.country ||
      ctx.request.headers.get("CF-IPCountry") ||
      "",
  ).toUpperCase();
  const isCN = rawCountry === "CN";
  const html = await res.text();
  const entry = html.match(/src="\/assets\/(index-[^"]+\.js)"/)?.[1];
  const useCdn = isCN && !!entry && (await isCdnAssetReady(entry, url.origin));
  const body = useCdn ? html.replaceAll('"/assets/', `"${CDN_ASSETS}`) : html;
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, max-age=60, stale-while-revalidate=600");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Moji-Assets", useCdn ? "cloudbase-cn" : isCN ? "origin-fallback" : "origin");
  headers.delete("Content-Length");
  return new Response(ctx.request.method === "HEAD" ? null : body, {
    status: res.status,
    headers,
  });
}

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const url = new URL(ctx.request.url),
    path = url.pathname;
  if (
    (path === "/baidu_verify_codeva-pUVK9QZWV0.html" || path === "/baidu_verify_codeva-pUVK9QZWV0") &&
    (ctx.request.method === "GET" || ctx.request.method === "HEAD")
  )
    return new Response(ctx.request.method === "HEAD" ? null : "486a5beba91fc666350904de9dd696bc", {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  if (
    (path === "/" || path === "/index.html") &&
    (ctx.request.method === "GET" || ctx.request.method === "HEAD")
  )
    return serveShell(ctx, url);
  if (path.startsWith("/api/archive-store/")) return archiveStore(ctx.request, ctx.env, path.slice("/api/archive-store/".length));
  if (path === "/api/offline-index" && ctx.request.method === "GET") {
    const index = await ctx.env.WISHES.get("offline/index.json");
    if (!index) return fail(503, "离线清单暂不可用");
    return new Response(index.body, {headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*", // Public share metadata only, no credentialed requests.
      "Cache-Control": "public, max-age=300",
    }});
  }
  if (path === "/lilyco-account" || path === "/lilyco-account.html") {
    if (ctx.env.LILYCO_STUDIO_SSO !== "1") return ctx.next();
    const target = url.searchParams.has("client_id")
      ? new URL("/api/lilyco/authorize" + url.search, "https://moji.lilyco42.top")
      : new URL("https://lilyco42.top/#/resources");
    return new Response(null, {status: 303, headers: {
      Location: target.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    }});
  }
  if (path !== "/api/status/quota" && path.startsWith("/api/")) {
    recordSampledHit(ctx.env.WISHES, ctx);
  }
  if (
    /^\/api\/(account|lilyco|admin|v1\/manga|wallet)\//.test(path) ||
    (ctx.request.method === "POST" && path === "/api/studio/account") ||
    path === "/api/membership/plans" ||
    path === "/api/status/quota" ||
    (ctx.request.method === "GET" && path === "/api/social/archive-week") ||
    /^\/api\/membership\/share\/sh_[a-z0-9]{20,40}$/.test(path) ||
    ["/api/health", "/api/social/health"].includes(path)
  )
    return ctx.next();
  if (path.startsWith("/search/reader/") || path === "/readable.json")
    return fail(401, rules.ui.signin);
  if (path.startsWith("/pages/")) {
    const shareToken = url.searchParams.get("share");
    if (shareToken && /^sh_[a-z0-9]{20,40}$/.test(shareToken)) {
      if (await validGrant(ctx.env.WISHES, "share:" + shareToken, url)) {
        return media(ctx, path);
      }
      return fail(403, "试读链接已失效，请重新打开");
    }
  }
  const session = sessionBinding(ctx.request);
  if (!session) return fail(401, rules.ui.signin);
  try {
    if (
      path.startsWith("/pages/") ||
      (path.startsWith("/api/md/img/") && !isCover(path))
    ) {
      if (!(await validGrant(ctx.env.WISHES, session, url)))
        return fail(403, "请重新打开章节");
      return path.startsWith("/pages/")
        ? media(ctx, path)
        : privateResponse(await ctx.next(), true);
    }
    const user = await identity(ctx);
    if (!user) return fail(401, rules.ui.signin);
    return privateResponse(await reader(ctx, user.id, url));
  } catch (e) {
    return e instanceof Exhausted
      ? Response.json(
          { error: rules.ui.limit },
          {
            status: 429,
            headers: {
              "X-Moji-Quota": "exhausted",
              "Cache-Control": "no-store",
            },
          },
        )
      : fail(503, rules.ui.retry);
  }
};
