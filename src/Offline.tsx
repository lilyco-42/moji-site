import { useEffect, useRef, useState } from "react";
import type { ReadableChapter, ReadableSeries } from "./data";
import rules from "../shared/reading.json";

async function imageData(path: string, signal: AbortSignal) {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith("/pages/"))
    throw Error("invalid page");
  const res = await fetch(url, {
    signal,
    redirect: "error",
    cache: "force-cache",
  });
  if (!res.ok) throw Error("image unavailable");
  const image = await res.blob();
  if (!/^image\/(avif|png|webp|jpeg)$/.test(image.type))
    throw Error("invalid image");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
}
export function Offline({
  series,
  chapter,
}: {
  series: ReadableSeries;
  chapter: ReadableChapter;
}) {
  const pending = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  if (
    !rules.downloads.includes(series.id) ||
    series.license !== "CC BY 4.0" ||
    !chapter.source_url ||
    !series.license_url
  )
    return null;
  async function save() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const doc = document.implementation.createHTMLDocument(
        series.title + " · " + chapter.title,
      );
      doc.documentElement.lang = "zh-CN";
      doc.head.insertAdjacentHTML(
        "afterbegin",
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; img-src data:; style-src &apos;unsafe-inline&apos;"><style>body{margin:auto;max-width:900px;background:#171717;color:#eee;font:16px/1.6 sans-serif}img{width:100%;display:block}p{margin:16px;overflow-wrap:anywhere;white-space:pre-wrap}</style>',
      );
      const info = doc.createElement("p");
      info.textContent = [
        doc.title,
        "原作 " + series.author,
        "翻译 " + chapter.translation,
        chapter.source_url,
        series.license,
        series.license_url,
        "墨页离线版 · 图片已转码并按章节排版",
      ].join("\n");
      doc.body.append(info);
      for (const [i, path] of chapter.pages.entries()) {
        setProgress("正在保存 " + (i + 1) + " / " + chapter.pages.length);
        const img = doc.createElement("img");
        img.src = await imageData(path, controller.signal);
        img.alt = chapter.title + " · " + (i + 1);
        doc.body.append(img);
      }
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob(["<!doctype html>", doc.documentElement.outerHTML], {
          type: "text/html;charset=utf-8",
        }),
      );
      link.download = series.id + "-" + chapter.id + ".html";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      setProgress("已生成离线文件，可用浏览器打开。");
    } catch {
      setProgress(
        controller.signal.aborted
          ? "已取消"
          : "下载失败，请重新打开章节后重试。",
      );
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }
  return (
    <div className="mt-3">
      <button
        className="min-h-11 rounded-full border border-white/20 px-4 text-sm text-ink-100"
        onClick={() => (busy ? pending.current?.abort() : void save())}
      >
        {busy ? "取消下载" : "下载本章 · 离线阅读"}
      </button>{" "}
      <span role="status">{progress}</span>
    </div>
  );
}
