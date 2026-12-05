import {createHash} from "node:crypto";
import {access, link, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const safeId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const license = "https://creativecommons.org/licenses/by/4.0/";
const maxImageBytes = 16 * 1024 * 1024;
const maxArchiveInputBytes = 256 * 1024 * 1024;
const httpsUrl = (s) => {
  try {
    const url = new URL(s);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
};
const nonempty = (s) => typeof s === "string" && !!s.trim();
const assetPath = (s) => typeof s === "string" && /^media\/pages\/[a-z0-9/-]+\/[a-z0-9_-]+\.(avif|jpe?g|png|webp)$/i.test(s);

export function validateManifest(manifest) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.editions)) throw new Error("不支持的授权清单");
  const seen = new Set();
  for (const e of manifest.editions) {
    if (!e || typeof e.workId !== "string" || typeof e.editionId !== "string" ||
        !safeId.test(e.workId) || !safeId.test(e.editionId) || seen.has(e.editionId) ||
        !nonempty(e.title) || e.redistribution !== "commercial-permitted" ||
        e.territory !== "worldwide" || e.license !== "CC BY 4.0" || e.licenseUrl !== license ||
        !httpsUrl(e.sourceUrl) || !nonempty(e.changes) || !Array.isArray(e.credits) ||
        e.credits.length === 0 || !e.credits.every(nonempty) || !Array.isArray(e.files) ||
        e.files.length === 0 || e.files.length > 250) throw new Error("不完整或不支持的商业再分发授权");
    const itemPaths = new Set();
    for (const entry of e.files) {
      if (!entry || !assetPath(entry.file) || !entry.file.startsWith("media/pages/" + e.workId + "/") ||
          itemPaths.has(entry.file) || typeof entry.sha256 !== "string" ||
          !/^[0-9a-f]{64}$/.test(entry.sha256)) throw new Error("无效的媒体路径或哈希");
      itemPaths.add(entry.file);
    }
    seen.add(e.editionId);
  }
  return manifest;
}

export function plan(manifest, requested, directory) {
  validateManifest(manifest);
  if (!requested?.length) throw new Error("请提供至少一个已审核的版本 ID");
  const editions = new Map(manifest.editions.map((e) => [e.editionId, e]));
  return [...new Set(requested)].map((id) => {
    const edition = editions.get(id);
    if (!edition) throw new Error("未获准打包的版本：" + id);
    return {edition, output: path.join(directory, id + ".zip")};
  });
}

function attribution(e) {
  return [
    e.title, "", ...e.credits, "", "来源：" + e.sourceUrl,
    "许可证：" + e.license + " " + e.licenseUrl,
    "本包变更：" + e.changes, "本包不是原作者发布，不代表原作者背书。", "",
  ].join("\n");
}

export async function buildPackage({edition, output}, repository = root) {
  validateManifest({version:1, editions:[edition]});
  const realRepository = await realpath(repository);
  const media = await realpath(path.join(realRepository, "media/pages"));
  if (media !== path.join(realRepository, "media/pages")) throw new Error("媒体目录不能为外链");
  output = path.resolve(output);
  if (output.startsWith(realRepository + path.sep)) throw new Error("ZIP 不得放入仓库目录");
  const parent = path.dirname(output);
  await mkdir(parent, {recursive:true, mode:0o700});
  const safeParent = await realpath(parent);
  if (safeParent === realRepository || safeParent.startsWith(realRepository + path.sep)) throw new Error("ZIP 不得放入仓库目录");
  output = path.join(safeParent,path.basename(output));
  try { await access(output); throw Object.assign(new Error("目标 ZIP 已存在，不覆盖"),{code:"EEXIST"}); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const stage = await mkdtemp(path.join(parent, ".moji-package-"));
  try {
    const packageFiles = [];
    let total = 0;
    for (const [n, e] of edition.files.entries()) {
      const source = await realpath(path.join(repository, e.file));
      if (!source.startsWith(media + path.sep)) throw new Error("源文件超出媒体目录");
      if (!(await stat(source)).isFile() || (await stat(source)).size > maxImageBytes) throw new Error("源文件不是标准页图文件，或超过大小限制");
      const bytes = await readFile(source);
      total += bytes.length;
      if (!bytes.length || bytes.length > maxImageBytes || total > maxArchiveInputBytes ||
          hash(bytes) !== e.sha256) throw new Error("页图哈希或大小不符，停止打包：" + e.file);
      const name = String(n + 1).padStart(3,"0") + path.extname(e.file);
      await writeFile(path.join(stage,name), bytes, {mode:0o600,flag:"wx"});
      packageFiles.push(name);
    }
    await writeFile(path.join(stage,"ATTRIBUTION.txt"), attribution(edition), {mode:0o600,flag:"wx"});
    const archive = path.join(stage,"book.zip");
    await exec("zip", ["-q","-X","-0",archive,...packageFiles,"ATTRIBUTION.txt"], {cwd:stage,timeout:120000});
    await exec("unzip", ["-tq",archive], {timeout:120000});
    // Duplicate-safe. A concurrent writer cannot be overwritten.
    await link(archive, output);
    const zipBytes = await readFile(archive);
    return {editionId:edition.editionId, output, size:zipBytes.length, sha256:hash(zipBytes)};
  } finally { await rm(stage, {recursive:true,force:true}); }
}

async function cli() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("--help")) {
    console.log("用法：node scripts/downloads/package.mjs [--build] [--out=目录] <版本ID> [...版本ID]\n默认只打印计划；--build 仅生成本地 ZIP，永不上传。");
    return;
  }
  if (args.some((s) => s.startsWith("-") && s !== "--build" && !s.startsWith("--out="))) throw new Error("不支持的选项");
  const override = args.find((s) => s.startsWith("--out="));
  if (override === "--out=") throw new Error("输出目录不能为空");
  const outputDir = path.resolve(override ? override.slice(6) : path.join(homedir(),".local/share/moji/downloads"));
  const config = JSON.parse(await readFile(new URL("./allowlist.json",import.meta.url),"utf8"));
  const jobs = plan(config,args.filter((s) => !s.startsWith("-")),outputDir);
  const build = args.includes("--build");
  if (!build) return void console.log(JSON.stringify(jobs.map(({edition,output}) => ({
    editionId:edition.editionId, title:edition.title, pages:edition.files.length, license:edition.license, output,
  })),null,2));
  for (const job of jobs) console.log(JSON.stringify(await buildPackage(job)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The ZIP may contain unpublished content in future allowlist entries.
  process.umask(0o077);
  cli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
