// 漫蛙全量索引（scripts/sync-manwa-full.mjs 生成 public/manwa-all.txt）。
//
// 为什么要有这个：上游 `POST /api/cate` 的 total 恒为 15,189，它只暴露「目录推荐」那批；
// 真实库存在 `GET /api/comic/<id>` 上按 id 连续可枚举到 173,494，抽样命中率 99%。
// 也就是说站内约 17 万部，目录接口只给了 1/11。
//
// 文件格式每行 `<id>\t<title>\t<coverKey>`：
//   coverKey = a..i      封面在九个已知月份目录之一（20254/20255/202512/202601…）
//            = z<月>     月份不在这九个里，但仍是 `<月>/cover/<id>.jpg`
//            = !<后缀>   其它形态，直接是 `/en_images/` 之后的路径
//
// 解析后 titles 用普通数组（V8 的 sliced string 会保留父串，这是有意的：
// 省一次 17 万次字符串拷贝），ids 用 Int32Array，封面用「每部一个字符」+ 稀疏 Map，
// 整份索引常驻内存约 30 MB，在 Worker 128 MB 限制内。

export type MwFullIndex = {
  ids: Int32Array;
  titles: string[];
  // 与 titles 同序，每部一个字符：a..i 表示已知月份目录，z 表示去 coverExtra 里查。
  coverChars: string;
  coverExtra: Map<number, string>;
  count: number;
};

export const MwFullMonths = ["20254", "20255", "202512", "202601", "202602", "202603", "202604", "202605", "202608"];

export const MwFullCdn = "https://tu.mhttu.cc";

export const parseMwFullIndex = (text: string): MwFullIndex | null => {
  const lines = text.split("\n");
  const ids = new Int32Array(lines.length);
  const titles: string[] = [];
  const chars: string[] = [];
  const extra = new Map<number, string>();
  let count = 0;
  for (const line of lines) {
    if (!line) continue;
    const first = line.indexOf("\t");
    if (first < 0) continue;
    const id = Number(line.slice(0, first));
    if (!Number.isFinite(id) || id <= 0) continue;
    const second = line.indexOf("\t", first + 1);
    const title = second < 0 ? line.slice(first + 1) : line.slice(first + 1, second);
    if (!title) continue;
    const key = second < 0 ? "" : line.slice(second + 1);
    ids[count] = id;
    titles.push(title);
    if (key.length === 1) {
      chars.push(key);
    } else {
      chars.push("z");
      if (key) extra.set(count, key);
    }
    count += 1;
  }
  if (!count) return null;
  return { ids: ids.subarray(0, count), titles, coverChars: chars.join(""), coverExtra: extra, count };
};

// 把 coverKey 还原成上游图片地址；非标准形态直接返回存档路径。
export const mwFullCoverUrl = (index: MwFullIndex, position: number): string => {
  const id = index.ids[position];
  if (!id) return "";
  const char = index.coverChars[position] ?? "z";
  const monthIndex = char.charCodeAt(0) - 97;
  if (monthIndex >= 0 && monthIndex < MwFullMonths.length) {
    return `${MwFullCdn}/en_images/${MwFullMonths[monthIndex]}/cover/${id}.jpg`;
  }
  const stored = index.coverExtra.get(position);
  if (!stored) return "";
  if (stored.startsWith("z")) return `${MwFullCdn}/en_images/${stored.slice(1)}/cover/${id}.jpg`;
  if (stored.startsWith("!")) return `${MwFullCdn}/en_images/${stored.slice(1)}`;
  return "";
};

// 标签倒排（scripts/sync-manwa-full.mjs 同时生成 public/manwa-tags.txt）。
// 一行一个标签：`<标签>\t<id,id,...>`，id 升序。只覆盖 UI 暴露的 13 个标签，
// 约 280 KB —— 目录快照只有 1.5 万部，按它筛标签会漏掉 9 成的长尾作品。
export const parseMwTagIndex = (text: string): Map<string, Int32Array> => {
  const result = new Map<string, Int32Array>();
  for (const line of text.split("\n")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const tag = line.slice(0, tab);
    const body = line.slice(tab + 1);
    if (!tag || !body) continue;
    const parts = body.split(",");
    const list = new Int32Array(parts.length);
    let count = 0;
    for (const part of parts) {
      const id = Number(part);
      if (Number.isFinite(id) && id > 0) list[count++] = id;
    }
    result.set(tag, list.subarray(0, count));
  }
  return result;
};

// ids 是升序的，所以按 id 定位用二分，不需要再建一份 17 万条的 Map。
export const mwFullPosition = (index: MwFullIndex, id: number): number => {
  let low = 0;
  let high = index.count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const value = index.ids[mid]!;
    if (value === id) return mid;
    if (value < id) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
};
