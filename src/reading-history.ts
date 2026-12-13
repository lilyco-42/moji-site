import type { ReadableSeries } from "./data";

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
