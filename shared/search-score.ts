// 漫蛙标题相似度打分。召回阶段允许同字异序，这里必须用同一套口径重排，
// 否则「妻妻复妻妻」这类用户打错/漏字的查询会在召回后被重排阶段当成 9 分丢掉。

export const cjkChars = (value: string): string[] => value.replace(/[^\u4e00-\u9fff]/g, "").split("");

// 字符多重集重合度：真名《欺妻复妻欺》与查询《欺妻复欺妻》字完全相同只是顺序不同。
export const charOverlap = (query: string, title: string): number => {
  const a = cjkChars(query);
  if (!a.length) return 0;
  const pool = new Map<string, number>();
  for (const char of cjkChars(title)) pool.set(char, (pool.get(char) ?? 0) + 1);
  let hit = 0;
  for (const char of a) {
    const left = pool.get(char) ?? 0;
    if (left > 0) {
      hit += 1;
      pool.set(char, left - 1);
    }
  }
  return hit / a.length;
};

// 宽松的「同字异序/错字」重合度：查询里的每个汉字只要在标题中出现过就算命中
// （重复查询字重复计），且查询的每个不同字也必须都在标题里出现（防止靠重复
// 的「妻」凑满比例，例如『妻妻复妻妻』不能命中『巨乳人妻』），标题与查询汉字
// 数差不超过 2。与全量索引的 anagramScan 同一套判定：『妻妻复妻妻』里有 4 个
// 「妻」但标题只有 2 个「妻」+2 个「欺」，多重集只能算 0.6，偏「存在」口径才是 1.0。
const isCjkCode = (code: number): boolean =>
  (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff);

export const cjkAnagramOverlap = (query: string, title: string): number => {
  const codes: number[] = [];
  for (const char of query) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjkCode(code)) codes.push(code);
  }
  const length = codes.length;
  if (length < 3) return 0;
  const seen = new Set<number>();
  let titleCjk = 0;
  for (const char of title) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjkCode(code)) {
      seen.add(code);
      titleCjk += 1;
    }
  }
  if (!titleCjk || Math.abs(titleCjk - length) > 2) return 0;
  const distinct = new Set(codes);
  // 标题里的不同字数量也要接近查询，否则短查询会靠两个常见字混进长标题。
  if (Math.abs(seen.size - distinct.size) > 2) return 0;
  let hit = 0;
  for (const code of codes) if (seen.has(code)) hit += 1;
  let covered = 0;
  for (const code of distinct) if (seen.has(code)) covered += 1;
  return Math.min(hit / length, covered / distinct.size);
};

// 0 完全同名 / 1 前缀或同字异序 / 2 包含 / 3 字符重合 ≥ 0.75 / 9 丢掉
export const mwScore = (query: string, title: string): number => {
  const q = query.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  if (!q || !t) return 9;
  if (q === t) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;
  // 模糊匹配只在汉字数接近时启用，避免长标题靠常见字凑重合度混进来。
  const overlap = charOverlap(query, title);
  if (overlap >= 0.999 && similarCjkLength(query, title)) return 1;
  if (overlap >= 0.75 && similarCjkLength(query, title)) return 3;
  const anagram = cjkAnagramOverlap(query, title);
  if (anagram >= 0.999) return 1;
  if (anagram >= 0.75) return 3;
  return 9;
};

const similarCjkLength = (query: string, title: string): boolean => {
  let q = 0;
  let t = 0;
  for (const char of query) if (isCjkCode(char.codePointAt(0) ?? 0)) q += 1;
  for (const char of title) if (isCjkCode(char.codePointAt(0) ?? 0)) t += 1;
  return Math.abs(q - t) <= 2;
};
