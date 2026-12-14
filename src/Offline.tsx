import { useEffect, useRef, useState } from "react";
import type { ReadableChapter, ReadableSeries } from "./data";
import rules from "../shared/reading.json";

async function pageBlob(path: string, signal: AbortSignal) {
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
  return image;
}
function asData(image:Blob) {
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
    !((rules.downloads.includes(series.id) && series.license === "CC BY 4.0") ||
      rules.downloadLicenses.includes(series.license ?? "")) ||
    !(chapter.source_url || series.source_url) ||
    !series.license_url
  )
    return null;
  async function save(cbz=false) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const signal = controller.signal;
      if (cbz) {
        const {archive,credits}=await import("../offline/archive.mjs");
        const wasm=await fetch("/moji-archive.wasm",{signal,redirect:"error"});
        if(!wasm.ok) throw Error("archive unavailable");
        const pack=await archive(await wasm.arrayBuffer());
        for(const [i,path] of chapter.pages.entries()){
          setProgress("正在打包 "+(i+1)+" / "+chapter.pages.length);
          const image=await pageBlob(path,signal);
          pack.page(new Uint8Array(await image.arrayBuffer()));
        }
        signal.throwIfAborted();
        const link=document.createElement("a");
        link.href=URL.createObjectURL(pack.finish(credits(series,[chapter])));
        link.download="Moji-"+series.id+"-"+chapter.id+".cbz";
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),60000);
        setProgress("已生成 CBZ，打开阅读器导入即可。");
        return;
      }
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
        chapter.source_url || series.source_url,
        series.license,
        series.license_url,
        "墨页离线版 · 图片已转码并按章节排版",
      ].join("\n");
      doc.body.append(info);
      for (const [i, path] of chapter.pages.entries()) {
        setProgress("正在保存 " + (i + 1) + " / " + chapter.pages.length);
        const img = doc.createElement("img");
        img.src = await asData(await pageBlob(path, controller.signal));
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
  const button = "inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 px-4 text-sm text-ink-100";
  return (
    <section aria-label="离线阅读" className="mx-auto mt-6 max-w-xl rounded-2xl border border-white/15 bg-white/5 p-4 text-left">
      <h3 className="font-bold">离线阅读</h3>
      <p className="my-2 text-sm text-ink-200">本章 {chapter.pages.length} 页 · CBZ 保留原图，HTML 可用浏览器打开。</p>
      <div className="flex flex-wrap gap-2">
        {busy ? <button className={button} onClick={()=>pending.current?.abort()}>取消下载</button> : <>
          <button className={button+" bg-white/10"} onClick={()=>void save(true)}>下载本章 CBZ</button>
          <button className={button} onClick={()=>void save()}>保存 HTML</button>
        </>}
        {chapter.quark && /^https:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+$/.test(chapter.quark) &&
          <a href={chapter.quark} className={button} target="_blank" rel="noreferrer">转存到夸克网盘 ↗</a>}
      </div>
      <a className="inline-flex min-h-11 items-center underline" href="#/offline" target="_blank" rel="noreferrer">网盘合集与阅读器导入教程 ↗</a>
      <div role="status" className="mt-2 text-sm">{progress}</div>
      <a className="inline-flex min-h-11 items-center underline" target="_blank" rel="noreferrer"
         href="https://github.com/lilyco-42/moji/releases">获取墨页阅读器 ↗</a>
      <span className="mx-3">·</span>
      <a className="inline-flex min-h-11 items-center underline" target="_blank" rel="noreferrer"
         href="https://readest.com/">Readest ↗</a>
    </section>
  );
}
