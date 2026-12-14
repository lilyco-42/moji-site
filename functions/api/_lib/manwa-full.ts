// 漫蛙全量索引（scripts/sync-manwa-full.mjs 生成 public/manwa-all.txt）。
//
// 为什么要有这个：上游 `POST /api/cate` 的 total 恒为 15,189，它只暴露「目录推荐」那批；
// 真实库存在 `GET /api/comic/<id>` 上按 id 连续可枚举到 173,494，抽样命中率 99%。
// 也就是说站内约 17 万部，目录接口只给了一成。
//
// 文件格式每行 `<id>\t<title>\t<coverKey>`：
//   coverKey = a..i      封面在九个已知月份目录之一（20254/20255/202512/202601…）
//            = z<月>     月份不在这九个里，但仍是 `<月>/cover/<id>.jpg`
//            = !<后缀>   其它形态，直接是 `/en_images/` 之后的路径
//
// 解析策略（这一版是重写过的，前两版都踩过坑）：
//   · 不 split、不建 17 万个字符串 —— `text.split("\n")` 会在解析瞬间造出 17 万个
//     字符串对象，加上每行再 slice 出标题，峰值内存直接撞 128 MB 上限，
//     线上表现为随机的 `Error 1102 Worker exceeded resource limits`。
//   · 只建四个 Int32Array（行首、标题起、标题止、id），共约 2.8 MB；
//     标题按需 `text.slice()` 取，返回值数量级只有几十条。
//   · 封面键也在取的时候从行里现算，不再建 17 万字符的字符串 + 3.3 万条的 Map。
//   · 全文检索用「正则扫原串 + 二分定位行」，实测 1.7–2.5 ms；
//     旧版是全表 `toLowerCase()` 再 `includes`，17 万次小写转换要 280 ms。

export type MwFullIndex = {
  text: string;
  // 行首偏移，长度 count + 1（最后一项是全文长度，方便算行尾）。
  starts: Int32Array;
  titleStarts: Int32Array;
  titleEnds: Int32Array;
  ids: Int32Array;
  count: number;
};

export const MwFullMonths = ["20254", "20255", "202512", "202601", "202602", "202603", "202604", "202605", "202608"];

export const MwFullCdn = "https://tu.mhttu.cc";

const TAB = 9;
const LF = 10;

export const parseMwFullIndex = (text: string): MwFullIndex | null => {
  const size = text.length;
  if (!size) return null;
  let lines = 0;
  for (let index = 0; index < size; index += 1) if (text.charCodeAt(index) === LF) lines += 1;
  if (text.charCodeAt(size - 1) !== LF) lines += 1;

  const starts = new Int32Array(lines + 1);
  const titleStarts = new Int32Array(lines);
  const titleEnds = new Int32Array(lines);
  const ids = new Int32Array(lines);

  let count = 0;
  let lineStart = 0;
  for (let index = 0; index <= size; index += 1) {
    if (index !== size && text.charCodeAt(index) !== LF) continue;
    if (index > lineStart) {
      // 行格式固定三段，第一段 id、第二段标题、第三段封面键。
      let first = lineStart;
      while (first < index && text.charCodeAt(first) !== TAB) first += 1;
      const id = Number(text.slice(lineStart, first));
      if (id > 0) {
        let titleEnd = first + 1;
        while (titleEnd < index && text.charCodeAt(titleEnd) !== TAB) titleEnd += 1;
        if (titleEnd > first + 1) {
          starts[count] = lineStart;
          ids[count] = id;
          titleStarts[count] = first + 1;
          titleEnds[count] = titleEnd;
          count += 1;
        }
      }
    }
    lineStart = index + 1;
  }
  if (!count) return null;
  starts[count] = size;
  return { text, starts, titleStarts, titleEnds, ids, count };
};

// 标题按需切片：sliced string 会保留父串，这里是有意的（父串本来就常驻）。
export const mwFullTitle = (index: MwFullIndex, position: number): string =>
  position < 0 || position >= index.count ? "" : index.text.slice(index.titleStarts[position], index.titleEnds[position]);

const coverKeyAt = (index: MwFullIndex, position: number): string => {
  const from = index.titleEnds[position] + 1;
  const to = index.starts[position + 1] ?? index.text.length;
  return from >= to ? "" : index.text.slice(from, to);
};

// 把 coverKey 还原成上游图片地址；非标准形态直接返回存档路径。
export const mwFullCoverUrl = (index: MwFullIndex, position: number): string => {
  const id = index.ids[position];
  if (!id || position < 0 || position >= index.count) return "";
  const key = coverKeyAt(index, position);
  if (!key) return "";
  if (key.length === 1) {
    const month = MwFullMonths[key.charCodeAt(0) - 97];
    return month ? `${MwFullCdn}/en_images/${month}/cover/${id}.jpg` : "";
  }
  if (key.startsWith("z")) return `${MwFullCdn}/en_images/${key.slice(1)}/cover/${id}.jpg`;
  if (key.startsWith("!")) return `${MwFullCdn}/en_images/${key.slice(1)}`;
  return "";
};

// 标签倒排（scripts/sync-manwa-full.mjs 同时生成 public/manwa-tags.txt）。
// 一行一个标签：`<标签>\t<id,id,...>`，id 升序。只覆盖 UI 暴露的 13 个标签，
// 约 280 KB —— 目录快照只有 1.5 万部，按它筛标签会漏掉九成的长尾作品。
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

// 字符偏移 → 行号。starts 是升序的行首表，二分即可。
export const mwFullLineAt = (index: MwFullIndex, offset: number): number => {
  let low = 0;
  let high = index.count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (offset < index.starts[mid]!) high = mid - 1;
    else if (offset >= index.starts[mid + 1]!) low = mid + 1;
    else return mid;
  }
  return -1;
};

export const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 汉字判定：只认 BMP 里的 CJK 段，够用（漫蛙标题没有扩展区生僻字）。
export const isCjkCode = (code: number): boolean => (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff);

// 同字异序扫描。`charOverlap` 的朴素写法要建 Map 或做数组 filter，
// 17 万条 × 每条几十字下来是几百毫秒；这里用一个 65536 槽的时间戳表：
// 每扫一条标题就把出现过的汉字打上当前代数，再回看查询字是否都被打上。
// 不去重（重复字会重复计），但作为「排序参考」足够，实测整轮 4–7 ms。
export const anagramScan = (
  index: MwFullIndex,
  query: string,
  threshold: number,
  visit: (position: number, overlap: number) => void,
): void => {
  const codes: number[] = [];
  for (const char of query) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjkCode(code)) codes.push(code);
  }
  const length = codes.length;
  // 少于 3 个汉字时这个信号毫无区分度：搜「龙珠」会把所有带「龙」「珠」的标题都算成
  // 100% 重合（`龙珠超`、`水龙珠的传说`），反而把正传挤下去。
  if (length < 3) return;
  const stamps = new Int32Array(0x10000);
  const distinct = [...new Set(codes)];
  let generation = 0;
  const { text, titleStarts, titleEnds, count } = index;
  for (let position = 0; position < count; position += 1) {
    const from = titleStarts[position]!;
    const to = titleEnds[position]!;
    // 同字异序必然等长，差两个字以上不可能是同一个书名。
    if (Math.abs(to - from - length) > 2) continue;
    generation += 1;
    let titleCjk = 0;
    let titleDistinct = 0;
    for (let index2 = from; index2 < to; index2 += 1) {
      const code = text.charCodeAt(index2);
      if (isCjkCode(code)) {
        if (stamps[code] !== generation) {
          stamps[code] = generation;
          titleDistinct += 1;
        }
        titleCjk += 1;
      }
    }
    if (!titleCjk || Math.abs(titleCjk - length) > 2) continue;
    if (Math.abs(titleDistinct - distinct.length) > 2) continue;
    // 与 shared/search-score.ts 的 cjkAnagramOverlap 同一套口径：
    // 既看查询字在标题里的出现比例，也看查询的不同字被覆盖的比例。
    // 后者防止『妻妻复妻妻』靠重复的「妻」命中『巨乳人妻』（出现比例 4/5，
    // 但不同字「妻/复」只覆盖一半）。
    let hit = 0;
    for (let index2 = 0; index2 < length; index2 += 1) if (stamps[codes[index2]!] === generation) hit += 1;
    let covered = 0;
    for (let index2 = 0; index2 < distinct.length; index2 += 1) if (stamps[distinct[index2]!] === generation) covered += 1;
    const overlap = Math.min(hit / length, covered / distinct.length);
    if (overlap >= threshold) visit(position, overlap);
  }
};
