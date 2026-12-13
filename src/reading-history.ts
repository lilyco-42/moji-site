import { coverUrl, detail, lookupEntry, type ReadableSeries } from "./data";

export interface ReadingHistoryEntry {
  seriesId: string;
  title: string;
  cover?: string | null;
  chapterId: string;
  chapterTitle?: string;
  page: number;
  totalPages?: number;
  updatedAt: number;
}

const HISTORY_KEY = "moji-reading-history";
const LEGACY_RESUME_KEY = "moji-resume";
const LEGACY_MD_RESUME_KEY = "moji-md-resume";
const HISTORY_EVENT = "moji-reading-history-changed";
const MAX_ENTRIES = 60;

export function loadReadingHistory(readableSeries?: readonly ReadableSeries[]): ReadingHistoryEntry[] {
  const map = new Map<string, ReadingHistoryEntry>();
  try {
    const raw = JSON.parse(window.localStorage.getItem(HISTORY_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Partial<ReadingHistoryEntry>;
        if (typeof entry.seriesId !== "string" || !entry.seriesId) continue;
        map.set(entry.seriesId, {
          seriesId: entry.seriesId,
          title: typeof entry.title === "string" && entry.title.trim() ? entry.title : entry.seriesId,
          cover: typeof entry.cover === "string" ? entry.cover : undefined,
          chapterId: typeof entry.chapterId === "string" ? entry.chapterId : "",
          chapterTitle: typeof entry.chapterTitle === "string" ? entry.chapterTitle : undefined,
          page: Number(entry.page) || 0,
          totalPages: typeof entry.totalPages === "number" ? entry.totalPages : undefined,
          updatedAt: Number(entry.updatedAt) || 0,
        });
      }
    }
  } catch {
    // ignore corrupted storage
  }

  // Backfill from legacy CC readable resume map so existing readers keep history
  if (readableSeries && readableSeries.length > 0) {
    try {
      const legacy = JSON.parse(window.localStorage.getItem(LEGACY_RESUME_KEY) ?? "{}") as Record<
        string,
        unknown
      >;
      const byId = new Map(readableSeries.map((s) => [s.id, s]));
      for (const [seriesId, value] of Object.entries(legacy)) {
        if (map.has(seriesId)) continue;
        const series = byId.get(seriesId);
        if (!series) continue;
        const chapterId =
          typeof value === "string"
            ? value
            : value && typeof value === "object" && typeof (value as { chapter?: unknown }).chapter === "string"
              ? ((value as { chapter: string }).chapter)
              : "";
        if (!chapterId) continue;
        const page =
          value && typeof value === "object" ? Number((value as { page?: unknown }).page) || 0 : 0;
        const chapter = series.chapters.find((c) => c.id === chapterId);
        map.set(seriesId, {
          seriesId,
          title: series.title,
          cover: series.cover,
          chapterId,
          chapterTitle: chapter?.title,
          page,
          totalPages: chapter?.pageCount,
          updatedAt: 1,
        });
      }
    } catch {
      // ignore
    }
  }

  // Backfill from legacy online manga resume map
  try {
    const legacyMd = JSON.parse(window.localStorage.getItem(LEGACY_MD_RESUME_KEY) ?? "{}") as Record<
      string,
      unknown
    >;
    for (const [seriesId, value] of Object.entries(legacyMd)) {
      if (map.has(seriesId)) continue;
      if (!value || typeof value !== "object") continue;
      const entry = value as { chapter?: unknown; page?: unknown };
      if (typeof entry.chapter !== "string") continue;
      map.set(seriesId, {
        seriesId,
        title: seriesId,
        chapterId: entry.chapter,
        page: Number(entry.page) || 0,
        updatedAt: 1,
      });
    }
  } catch {
    // ignore
  }

  return Array.from(map.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_ENTRIES);
}

export function recordReadingHistory(entry: Omit<ReadingHistoryEntry, "updatedAt">): void {
  try {
    const current = loadReadingHistory();
    const next: ReadingHistoryEntry = { ...entry, updatedAt: Date.now() };
    const filtered = current.filter((item) => item.seriesId !== entry.seriesId);
    const merged = [next, ...filtered].slice(0, MAX_ENTRIES);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(merged));
    window.dispatchEvent(new Event(HISTORY_EVENT));
  } catch {
    // ignore storage errors in private mode
  }
}

export function removeReadingHistory(seriesId: string): void {
  try {
    const current = loadReadingHistory().filter((item) => item.seriesId !== seriesId);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(current));
    for (const key of [LEGACY_RESUME_KEY, LEGACY_MD_RESUME_KEY]) {
      const raw = JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      if (seriesId in raw) {
        delete raw[seriesId];
        window.localStorage.setItem(key, JSON.stringify(raw));
      }
    }
    window.dispatchEvent(new Event(HISTORY_EVENT));
  } catch {
    // ignore
  }
}

export function clearReadingHistory(): void {
  try {
    window.localStorage.removeItem(HISTORY_KEY);
    window.localStorage.removeItem(LEGACY_RESUME_KEY);
    window.localStorage.removeItem(LEGACY_MD_RESUME_KEY);
    window.dispatchEvent(new Event(HISTORY_EVENT));
  } catch {
    // ignore
  }
}

export function subscribeReadingHistory(listener: () => void): () => void {
  window.addEventListener(HISTORY_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(HISTORY_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function patchReadingHistoryMeta(
  seriesId: string,
  title?: string | null,
  cover?: string | null,
): void {
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanCover = typeof cover === "string" && cover.trim() ? cover.trim() : undefined;
  if (!cleanTitle && !cleanCover) return;
  try {
    const list = loadReadingHistory();
    let changed = false;
    const updated = list.map((item) => {
      if (item.seriesId !== seriesId) return item;
      const nextTitle = cleanTitle && cleanTitle !== seriesId ? cleanTitle : item.title;
      const nextCover = cleanCover ?? item.cover;
      if (nextTitle === item.title && nextCover === item.cover) return item;
      changed = true;
      return { ...item, title: nextTitle, cover: nextCover };
    });
    if (changed) {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
      window.dispatchEvent(new Event(HISTORY_EVENT));
    }
  } catch {
    // ignore storage errors
  }
}

const attemptedHydrate = new Set<string>();

function needsHydration(entry: ReadingHistoryEntry): boolean {
  return !entry.title || entry.title === entry.seriesId || !entry.cover;
}

/**
 * Resolves real manga titles & covers for legacy/online reading history IDs
 * (e.g. `mw-153647`, `kitsu-14916`) via `lookupEntry` and `/api/series/:id`,
 * persisting them to `localStorage` so subsequent loads are instant.
 */
export async function hydrateMissingHistoryMeta(
  entries: readonly ReadingHistoryEntry[],
): Promise<void> {
  const targets = entries.filter(
    (entry) => needsHydration(entry) && !attemptedHydrate.has(entry.seriesId),
  );
  if (targets.length === 0) return;

  for (const entry of targets) {
    attemptedHydrate.add(entry.seriesId);
  }

  // Resolve in small concurrent batches to avoid bursting /api/series/*
  const batchSize = 4;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (entry) => {
        const cached = lookupEntry(entry.seriesId);
        if (cached && cached[1]) {
          patchReadingHistoryMeta(
            entry.seriesId,
            cached[1],
            cached[4] ? coverUrl(cached[4]) : undefined,
          );
          if (cached[4]) return;
        }
        const record = await detail(entry.seriesId);
        if (!record) return;
        const resolvedTitle = typeof record.title === "string" ? record.title.trim() : "";
        const resolvedCover =
          typeof record.cover === "string" && record.cover.trim()
            ? coverUrl(record.cover.trim())
            : undefined;
        if (resolvedTitle || resolvedCover) {
          patchReadingHistoryMeta(entry.seriesId, resolvedTitle, resolvedCover);
        }
      }),
    );
  }
}
