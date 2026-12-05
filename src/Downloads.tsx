import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { CommunitySection } from "./Social";

type Archive = { editionId: string; title: string; url: string; license: string; licenseUrl: string; sourceUrl: string; credits: string[] };

function https(value: unknown, host?: string): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      (!host || (url.hostname === host && /^\/s\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)));
  } catch { return false; }
}

export function listedArchives(data: unknown, workId: string): Archive[] {
  if (!data || typeof data !== "object") return [];
  const manifest = data as { version?: number; works?: Record<string, unknown> };
  const items = manifest.version === 1 && manifest.works && Object.hasOwn(manifest.works, workId) ? manifest.works[workId] : null;
  if (!Array.isArray(items)) return [];
  return items.filter((entry): entry is Archive => !!entry && entry.provider === "quark" &&
    typeof entry.editionId === "string" && typeof entry.title === "string" && entry.title.trim() &&
    typeof entry.license === "string" && entry.license.trim() && Array.isArray(entry.credits) && entry.credits.length > 0 && entry.credits.every((x: unknown) => typeof x === "string" && x.trim()) &&
    https(entry.url, "pan.quark.cn") && https(entry.licenseUrl) && https(entry.sourceUrl));
}

let requested: Promise<unknown> | undefined;
function publicLinks() {
  return requested ??= fetch("/downloads/links.json", { credentials: "omit" })
    .then(r => r.ok ? r.json() : null)
    .catch(() => { requested = undefined; return null; });
}

export function Downloads({ id }: { id: string }) {
  const [archives, setArchives] = useState<Archive[]>([]);
  useEffect(() => {
    let live = true;
    void publicLinks().then(data => { if (live) setArchives(listedArchives(data, id)); });
    return () => { live = false; };
  }, [id]);
  if (!archives.length) return null;
  return <CommunitySection title="授权下载">
    <ul className="space-y-3">{archives.map(archive => <li key={archive.editionId} className="rounded-xl border border-white/10 p-3">
      <a className="row inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium text-ink-100"
        href={archive.url} target="_blank" rel="noopener noreferrer">
        <Download size={15} aria-hidden="true" />{archive.title} · 夸克网盘
      </a>
      <p className="mt-1.5 text-xs text-ink-400">{archive.credits.join(" ")} · <a className="underline" href={archive.licenseUrl} target="_blank" rel="noopener noreferrer">{archive.license}</a> · <a className="underline" href={archive.sourceUrl} target="_blank" rel="noopener noreferrer">原始来源</a></p>
    </li>)}</ul>
  </CommunitySection>;
}
