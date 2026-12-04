// 抓漫蛙（manwauu.cc）全站目录，落成 public/manwa.json 供 /api/mw/* 检索。
// 上游是 POST /api/cate?category=comic，body { page:{page,pageSize}, comic:{} }，total 约 1.5 万。
// 只存检索必需的字段，体积压到 ~1.6 MB；不带页图（页图按需走 /api/md/img 代理）。
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "public/manwa.json");
const ORIGIN = process.env.MANWA_ORIGIN ?? "https://manwauu.cc";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const PAGE_SIZE = 100;
const CONCURRENCY = 4;

// 上游标题里混着命名实体（&ldquo; &mdash; &times; &hellip; …），只解数字实体会让
// 149 部作品的标题带着 &ldquo; 原样显示。这里把常见的全列上，未知实体原样保留。
const NAMED = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  middot: "\u00b7",
  bull: "\u2022",
  times: "\u00d7",
  divide: "\u00f7",
  hearts: "\u2665",
  Omega: "\u03a9",
  omega: "\u03c9",
  alpha: "\u03b1",
  beta: "\u03b2",
  deg: "\u00b0",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  larr: "\u2190",
  rarr: "\u2192",
  uarr: "\u2191",
  darr: "\u2193",
  ne: "\u2260",
  le: "\u2264",
  ge: "\u2265",
  plusmn: "\u00b1",
  Oslash: "\u00d8",
  oslash: "\u00f8",
  ouml: "\u00f6",
  auml: "\u00e4",
  Eacute: "\u00c9",
  eacute: "\u00e9",
  egrave: "\u00e8",
  dagger: "\u2020",
  Dagger: "\u2021",
  nabla: "\u2207",
  Aacute: "\u00c1",
  iacute: "\u00ed",
  oacute: "\u00f3",
  uacute: "\u00fa",
  szlig: "\u00df",
  ccedil: "\u00e7",
  ntilde: "\u00f1",
  frac12: "\u00bd",
  frac14: "\u00bc",
  laquo: "\u00ab",
  raquo: "\u00bb",
};

const decode = (value) =>
  String(value ?? "")
    .replace(/&([a-zA-Z]+);/g, (all, name) => NAMED[name] ?? all)
    .replace(/&#x([0-9a-f]+);/gi, (_all, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(Number(code)));

const fetchPage = async (page, attempt = 0) => {
  try {
    const res = await fetch(ORIGIN + "/api/cate?category=comic", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": UA,
        referer: ORIGIN + "/cate?category=comic",
        "accept-language": "zh-CN,zh;q=0.9",
      },
      body: JSON.stringify({ page: { page, pageSize: PAGE_SIZE }, comic: {} }),
    });
    if (!res.ok) throw new Error("http " + res.status);
    const payload = await res.json();
    if (payload?.code !== 200 || !payload.data) throw new Error("bad payload");
    return payload.data;
  } catch (error) {
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      return fetchPage(page, attempt + 1);
    }
    console.error("page", page, "failed:", String(error));
    return null;
  }
};

const main = async () => {
  const first = await fetchPage(1);
  if (!first) throw new Error("首屏就失败了，检查 MANWA_ORIGIN");
  const total = Number(first.total) || 0;
  const pages = Math.ceil(total / PAGE_SIZE);
  console.log(`total ${total}，${pages} 页，每页 ${PAGE_SIZE}`);

  const seen = new Set();
  const items = [];
  const absorb = (list) => {
    for (const row of list ?? []) {
      const id = Number(String(row.url ?? "").replace(/[^\d]/g, ""));
      if (!id || seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        title: decode(row.title).trim(),
        author: decode(row.author ?? "").trim(),
        tags: decode(row.tags ?? "").trim(),
        status: row.status === 1 ? "完结" : "连载",
        // 上游封面给的是 IP:端口 的 CDN（52.128.238.250:5367）。Cloudflare Workers 的
        // fetch 会拒掉这类带端口的裸 IP（报 upstream 403），所以统一换成同源的域名 CDN。
        cover: String(row.pic ?? "").replace(/^https:\/\/(52\.128\.238\.250:5367|38\.246\.114\.12:8067|tu\.mwzu\.cc)/, "https://tu.mhttu.cc"),
      });
    }
  };
  absorb(first.list);

  const queue = Array.from({ length: pages - 1 }, (_, index) => index + 2);
  let cursor = 0;
  let done = 1;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (cursor < queue.length) {
        const page = queue[cursor++];
        const data = await fetchPage(page);
        absorb(data?.list);
        done += 1;
        if (done % 20 === 0 || done === pages) console.log(`  ${done}/${pages} 页，累计 ${items.length} 部`);
      }
    }),
  );

  // 按 id 升序，方便二分与 diff
  items.sort((a, b) => a.id - b.id);
  const payload = {
    generated_at: new Date().toISOString(),
    origin: ORIGIN,
    count: items.length,
    items,
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload), "utf8");
  const bytes = JSON.stringify(payload).length;
  console.log(`写入 ${OUT}：${items.length} 部，${(bytes / 1024 / 1024).toFixed(2)} MB`);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
