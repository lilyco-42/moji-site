#!/usr/bin/env node
// Sync dist/assets to Tencent CloudBase static hosting (moji/assets), then verify
// every referenced hashed chunk returns HTTP 200 AND CORS header for moji.lilyco42.top.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENV_ID = "lilyco-d3gxcay0md44930a2";
const CDN_BASE =
  "https://lilyco-d3gxcay0md44930a2-1542625266.tcloudbaseapp.com/moji/assets/";
const ORIGIN = "https://moji.lilyco42.top";
const CLI =
  "/home/lilyco/cloudbase-mcp/.nge/_cloudbase_cloudbase-mcp_latest/versions/2.39.2/node_modules/@cloudbase/cloudbase-mcp/dist/cli.cjs";
const ASSETS_DIR = fileURLToPath(new URL("../dist/assets/", import.meta.url));

function uploadAssets() {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [CLI], {
      env: { ...process.env, CLOUDBASE_ENV_ID: ENV_ID },
      stdio: ["pipe", "pipe", "inherit"],
    });
    let buf = "";
    proc.stdout.on("data", (d) => {
      buf += d;
      if (buf.includes('"id":2')) {
        proc.kill();
        resolve(buf);
      }
    });
    proc.on("error", reject);
    proc.on("exit", (code) => {
      if (!buf.includes('"id":2'))
        reject(new Error("cli exit " + code + ": " + buf.slice(-500)));
    });
    proc.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "moji-sync", version: "1" },
        },
      }) + "\n",
    );
    proc.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    proc.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "manageHosting",
          arguments: {
            action: "upload",
            cloudPath: "moji/assets",
            localPath: ASSETS_DIR,
            envId: ENV_ID,
          },
        },
      }) + "\n",
    );
  });
}

const html = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8");
const files = [...new Set(html.match(/\/assets\/[\w.-]+/g) ?? [])].map((f) =>
  f.replace("/assets/", ""),
);
if (!files.length) throw new Error("no hashed assets found in dist/index.html");

console.log(`[moji-sync-cloudbase] uploading ${ASSETS_DIR} -> moji/assets (${ENV_ID})`);
await uploadAssets();

let failed = 0;
for (const file of files) {
  const url = CDN_BASE + file;
  const res = await fetch(url, { method: "HEAD", headers: { Origin: ORIGIN } });
  const acao = res.headers.get("access-control-allow-origin") || "";
  const ok = res.status === 200 && acao === ORIGIN;
  if (!ok) failed++;
  console.log(`  ${ok ? "OK " : "FAIL"} ${res.status} acao=${acao || "NONE"} ${url}`);
}
if (failed) {
  console.error(`[moji-sync-cloudbase] ${failed} asset(s) failed 200+CORS check; deploy blocked.`);
  process.exit(1);
}
console.log(`[moji-sync-cloudbase] all ${files.length} chunks verified 200 + CORS for ${ORIGIN}.`);
