// 漫蛙全量同步。
//
// 背景：`POST /api/cate?category=comic` 的 total 恒为 15,189，它只暴露「目录推荐」那一批，
// 站内真实库存远大于此 —— `GET /api/comic/<id>` 从 1 连续枚举到 MAX_ID 都有 200，
// 随机抽样命中率 99%。所以全量只能按 id 探测，不能靠目录接口。
//
// 输出 public/manwa-all.txt，每行一条：
//
//   <id>\t<title>\t<coverKey>
//
// coverKey 是封面路径的压缩编码（封面 95% 形如
// `https://<cdn>/en_images/<月>/cover/<id>.jpg`，月份只有九个取值）：
//
//   a..i   月份目录 20254 / 20255 / 202512 / 202601 / 202602 / 202603 / 202604 / 202605 / 202608
//   z<月>  非上述月份但仍是 `<月>/cover/<id>.jpg` 形态
//   !<后缀> 其它形态，直接存 `/en_images/` 之后的路径
//
// 之所以用「一行一条的纯文本」而不是 JSON：17 万条 JSON 要 20 MB 以上，
// Worker 里 JSON.parse 一次就是几百毫秒；纯文本按行切分是 O(n) 且每行都是
// 原串的切片（sliced string），内存开销比对象数组小一个量级。
//
// 用法：
//   node scripts/sync-manwa-full.mjs                    # 全量探测（默认 40 并发）
//   node scripts/sync-manwa-full.mjs --from a.jsonl     # 用已有的探测结果离线生成
//   MAX_ID=173494 CONCURRENCY=40 node scripts/sync-manwa-full.mjs
import { createWriteStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEntities } from "./lib/entities.mjs";

const root = new URL("..", import.meta.url).pathname;
const ORIGIN = process.env.MW_ORIGIN ?? "https://manwauu.cc";
const MAX_ID = Number.parseInt(process.env.MAX_ID ?? "173494", 10);
const CONCURRENCY = Number.parseInt(process.env.CONCURRENCY ?? "40", 10);
const CACHE = process.env.CACHE ?? "/tmp/mwfull/all.jsonl";
const OUT = process.env.OUT ?? join(root, "public/manwa-all.txt");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// 九个已知的封面月份目录，顺序即 coverKey 的 a..i。
const MONTHS = ["20254", "20255", "202512", "202601", "202602", "202603", "202604", "202605", "202608"];
const CDN = "https://tu.mhttu.cc";
// 与 src/main.tsx 的 MANWA_TAGS 一致。UI 只暴露这几个标签，所以只给它们建
// 「标签 → id 列表」倒排（13 个标签覆盖 5.4 万条归属，约 0.3 MB）；
// 其余标签仍走 public/manwa.json 快照，不为了长尾多背几 MB。
const TAG_KEYS = ["恋爱", "冒险", "奇幻", "搞笑", "热血", "都市", "古风", "校园", "纯爱", "悬疑", "治愈", "国漫", "日漫"];
const TAG_OUT = process.env.TAG_OUT ?? join(root, "public/manwa-tags.txt");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const coverKey = (cover, id) => {
  const text = String(cover ?? "");
  const marker = "/en_images/";
  const at = text.indexOf(marker);
  if (at < 0) return "!";
  const suffix = text.slice(at + marker.length);
  const match = /^(\d+)\/cover\/(\d+)\.jpg$/.exec(suffix);
  if (match && Number(match[2]) === id) {
    const month = match[1];
    const index = MONTHS.indexOf(month);
    if (index >= 0) return String.fromCharCode(97 + index);
    return "z" + month;
  }
  return "!" + suffix;
};

const probe = async (id) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${ORIGIN}/api/comic/${id}`, {
        headers: { "user-agent": UA, accept: "application/json" },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("status " + response.status);
      const payload = await response.json();
      const data = payload?.data;
      if (!data?.title) return null;
      return { id, title: String(data.title), cover: String(data.cover ?? ""), tags: String(data.tags ?? "") };
    } catch {
      await sleep(1500 * (attempt + 1));
    }
  }
  return undefined; // 明确区分「不存在」与「抓取失败」
};

const crawl = async () => {
  const done = new Set();
  if (existsSync(CACHE)) {
    for (const line of readFileSync(CACHE, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        done.add(JSON.parse(line).id);
      } catch {
        /* 半行，忽略 */
      }
    }
  }
  console.log(`resume: ${done.size} cached, target ${MAX_ID}`);
  const stream = createWriteStream(CACHE, { flags: "a" });
  const todo = [];
  for (let id = 1; id <= MAX_ID; id += 1) if (!done.has(id)) todo.push(id);
  let cursor = 0;
  let doneCount = 0;
  const started = Date.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (cursor < todo.length) {
        const id = todo[cursor++];
        const record = await probe(id);
        if (record === undefined) continue;
        stream.write(JSON.stringify(record) + "\n");
        doneCount += 1;
        if (doneCount % 2000 === 0) {
          const rate = doneCount / ((Date.now() - started) / 1000);
          console.log(`  ${doneCount}/${todo.length}  ${rate.toFixed(0)} req/s  eta ${Math.round((todo.length - doneCount) / rate / 60)} min`);
        }
      }
    }),
  );
  await new Promise((resolve) => stream.end(resolve));
};

const build = () => {
  const best = new Map();
  if (!existsSync(CACHE)) {
    console.error(`no cache at ${CACHE}; run without --from first`);
    process.exit(1);
  }
  for (const line of readFileSync(CACHE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record.title) continue;
    const previous = best.get(record.id);
    // 同一 id 抓到多次时保留字段更全的那条（早期记录可能缺 cover）。
    if (!previous || (!previous.cover && record.cover)) best.set(record.id, record);
  }
  const ids = [...best.keys()].sort((left, right) => left - right);
  const lines = ids.map((id) => {
    const record = best.get(id);
    const title = decodeEntities(record.title).replace(/[\t\n\r]/g, " ").trim();
    return `${id}\t${title}\t${coverKey(record.cover, id)}`;
  });
  const body = lines.join("\n") + "\n";
  writeFileSync(OUT, body);
  const stats = { entries: lines.length, bytes: Buffer.byteLength(body) };
  console.log(`wrote ${OUT}: ${stats.entries} works, ${(stats.bytes / 1048576).toFixed(2)} MB`);

  // 标签倒排：一行一个标签，`<标签>\t<id,id,...>`。id 升序，客户端按 id 倒序展示。
  const buckets = new Map(TAG_KEYS.map((tag) => [tag, []]));
  for (const id of ids) {
    const tags = String(best.get(id).tags ?? "");
    if (!tags) continue;
    for (const tag of TAG_KEYS) {
      if (tags.includes(tag)) buckets.get(tag).push(id);
    }
  }
  const tagBody = TAG_KEYS.map((tag) => `${tag}\t${buckets.get(tag).join(",")}`).join("\n") + "\n";
  writeFileSync(TAG_OUT, tagBody);
  const tagStats = { tags: TAG_KEYS.length, bytes: Buffer.byteLength(tagBody) };
  console.log(`wrote ${TAG_OUT}: ${tagStats.tags} tags, ${(tagStats.bytes / 1024).toFixed(0)} KB`);
  stats.tagBytes = tagStats.bytes;
  return stats;
};

const fromIndex = process.argv.indexOf("--from");
if (fromIndex > 0) process.env.CACHE = process.argv[fromIndex + 1] ?? CACHE;
const cachePath = process.env.CACHE;
if (fromIndex < 0) await crawl();
process.env.CACHE = cachePath;
build();
export { coverKey, CDN, MONTHS };
