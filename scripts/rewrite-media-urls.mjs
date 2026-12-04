// 把 catalog / readable 里的站内媒体路径（/pages/**、/covers/**）统一改写成媒体域绝对地址。
//
// 为什么：媒体资产（7136 个 AVIF，约 276 MB）已经全量放进 R2 桶 moji-pages，
// 由 media.lilyco42.top 提供（带边缘缓存与 Range）。Pages 只负责静态壳与 API，
// 这样 dist 从 299 MB 降到 ~25 MB、文件数从 7000+ 降到几十个，
// GitHub Actions 里不需要 media/ 目录也能构建发布，也不会撞 Pages 单次部署 20000 文件的上限。
//
// 脚本幂等：已经是绝对地址的条目原样保留，可重复执行。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const MEDIA_BASE = process.env.MEDIA_BASE ?? "https://media.lilyco42.top";
const root = new URL("..", import.meta.url).pathname;

const absolutize = (value) => {
  if (typeof value !== "string" || value === "") return value;
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  if (value.startsWith("/")) return MEDIA_BASE + value;
  return value;
};

let touched = 0;

const rewriteReadable = () => {
  const file = join(root, "public/readable.json");
  if (!existsSync(file)) return;
  const data = JSON.parse(readFileSync(file, "utf8"));
  let changed = 0;
  for (const series of data.series ?? []) {
    const cover = absolutize(series.cover);
    if (cover !== series.cover) {
      series.cover = cover;
      changed += 1;
    }
    for (const chapter of series.chapters ?? []) {
      chapter.pages = (chapter.pages ?? []).map((page) => {
        const next = absolutize(page);
        if (next !== page) changed += 1;
        return next;
      });
    }
  }
  if (changed > 0) {
    writeFileSync(file, JSON.stringify(data));
    touched += changed;
    console.log(`readable.json: ${changed} 条改为媒体域`);
  } else {
    console.log("readable.json: 无需改动");
  }
};

const rewriteCatalog = (name) => {
  const file = join(root, "public", name);
  if (!existsSync(file)) return;
  const data = JSON.parse(readFileSync(file, "utf8"));
  let changed = 0;
  for (const item of data.items ?? []) {
    // [id, title, year, popularity, cover, source]
    const cover = absolutize(item[4]);
    if (cover !== item[4]) {
      item[4] = cover;
      changed += 1;
    }
  }
  if (changed > 0) {
    writeFileSync(file, JSON.stringify(data));
    touched += changed;
    console.log(`${name}: ${changed} 条封面改为媒体域`);
  } else {
    console.log(`${name}: 无需改动`);
  }
};

rewriteReadable();
rewriteCatalog("catalog.json");
rewriteCatalog("catalog-lite.json");
console.log(`媒体域改写完成，共 ${touched} 条`);
