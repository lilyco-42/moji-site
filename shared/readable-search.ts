import index from "./readable-search.json" with { type: "json" };

export type ReadableSearchRow = [string, string, number, number, string, string];

export function normalizeReadableAlias(raw: string): string {
  const text = raw.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase();
  if (!/^[a-z0-9 &+.'’:_-]{2,100}$/.test(text)) return "";
  return text.replace(/&|\+/g," and ").replace(/['’]/g,"")
    .replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
}

export function readableAliasRows(raw: string): ReadableSearchRow[] {
  const key = normalizeReadableAlias(raw);
  const keys: Record<string,string> = index.aliases;
  if (!key || !Object.hasOwn(keys, key)) return [];
  const rows = index.rows as unknown as Record<string, ReadableSearchRow>;
  const id = keys[key]!;
  return Object.hasOwn(rows,id) ? [rows[id]!] : [];
}
