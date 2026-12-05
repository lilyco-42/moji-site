import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {buildPackage, plan, validateManifest} from "./package.mjs";

const fixture = () => ({
  version:1,
  editions:[{
    workId:"pepper-carrot", editionId:"pepper-carrot-cn-ep01", title:"飞行魔药",
    redistribution:"commercial-permitted", territory:"worldwide", license:"CC BY 4.0",
    licenseUrl:"https://creativecommons.org/licenses/by/4.0/",
    sourceUrl:"https://www.peppercarrot.com/cn/webcomic-sources/ep01_Potion-of-Flight.html",
    changes:"本测试仅使用模拟字节", credits:["Ran Zhuang"],
    files:[{file:"media/pages/pepper-carrot/ep01/01.avif",sha256:"0".repeat(64)}],
  }],
});

test("rejects unknown IDs and deduplicates approved editions", () => {
  const m = fixture();
  assert.equal(plan(m,[m.editions[0].editionId,m.editions[0].editionId],"/tmp").length,1);
  assert.throws(() => plan(m,["untested-edition"],"/tmp"), /未获准/);
});
test("fails closed on NC, ND, restricted territory, incomplete claims or unstable paths", () => {
  for (const change of [
    {license:"CC BY-NC 4.0"}, {license:"CC BY-ND 4.0"}, {license:"Public Domain"},
    {territory:"US"}, {credits:[]}, {changes:""}, {sourceUrl:"file:///tmp/test"}, {redistribution:null},
    {files:[{file:"media/pages/some-body-else/01.avif",sha256:"0".repeat(64)}]},
    {files:[{file:"media/pages/pepper-carrot/../01.avif",sha256:"0".repeat(64)}]},
  ]) {
    const m = fixture();
    Object.assign(m.editions[0],change);
    assert.throws(() => validateManifest(m));
  }
});
test("a verified ZIP contains the exact page bytes and includes attribution; cannot overwrite", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(),"moji-pack-test-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const m = fixture();
  const edition = m.editions[0];
  const media = path.join(dir,edition.files[0].file);
  const outdir = path.join(dir,"out");
  const repo = path.join(dir,"repo");
  const source = path.join(repo,edition.files[0].file);
  await mkdir(path.dirname(source),{recursive:true});
  const bytes = Buffer.from("test bytes only");
  await writeFile(source,bytes);
  edition.files[0].sha256 = createHash("sha256").update(bytes).digest("hex");
  const [job] = plan(m,[edition.editionId],outdir);
  const result = await buildPackage(job,repo);
  assert.equal(result.size,(await readFile(job.output)).length);
  assert.deepEqual(execFileSync("unzip",["-p",job.output,"001.avif"]),bytes);
  assert.match(execFileSync("unzip",["-p",job.output,"ATTRIBUTION.txt"],{encoding:"utf8"}),/Ran Zhuang/);
  await assert.rejects(() => buildPackage(job,repo),/不覆盖/);
  await assert.rejects(() => buildPackage({...job,output:path.join(repo,"public","bad.zip")},repo),/仓库/);
  const different = {...job, output:path.join(outdir,"different.zip")};
  await writeFile(source,"changed bytes");
  await assert.rejects(() => buildPackage(different,repo),/哈希/);
  await mkdir(path.dirname(media),{recursive:true});
  await writeFile(media,bytes);
  await rm(source);
  await symlink(media,source);
  await assert.rejects(() => buildPackage(different,repo),/超出/);
});
test("every visible download is restricted to an approved edition and official Quark share URL", async () => {
  const manifest = validateManifest(JSON.parse(await readFile(new URL("./allowlist.json",import.meta.url),"utf8")));
  const published = JSON.parse(await readFile(new URL("../../public/downloads/links.json",import.meta.url),"utf8"));
  assert.equal(published.version,1);
  assert.ok(published.works && !Array.isArray(published.works) && typeof published.works === "object");
  for (const [workId, entries] of Object.entries(published.works)) {
    assert.ok(Array.isArray(entries));
    for (const entry of entries) {
      const approved = manifest.editions.find((e) => e.workId === workId && e.editionId === entry.editionId);
      assert.ok(approved, "must publish only a reviewed edition");
      const url = new URL(entry.url);
      assert.equal(entry.provider,"quark");
      assert.equal(url.origin,"https://pan.quark.cn");
      assert.match(url.pathname,/^\/s\/[A-Za-z0-9_-]+$/);
      assert.equal(url.username + url.password + url.search + url.hash,"");
      for (const name of ["title","license","licenseUrl","sourceUrl","credits"]) assert.deepEqual(entry[name],approved[name]);
    }
  }
});
