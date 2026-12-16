import assert from "node:assert/strict";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const bundle = await build({
  stdin: { contents: 'import { unifiedWalletRoutes } from "./functions/api/_lib/unified-wallet"; export default unifiedWalletRoutes();', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm",
});
const worker = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-12-01",
  bindings: { LILYCO_CENTRAL_BILLING: "1" },
}));
try {
  const origin = "https://moji.lilyco42.top";
  const wallet = "https://lilyco42.top/#/wallet";
  const info = await (await worker.dispatchFetch(origin + "/catalog")).json();
  assert.deepEqual(info.topupPacks, []);
  assert.equal(info.payments.walletUrl, wallet);
  for (const path of ["/topup/afdian", "/migrate-legacy", "/topup/afdian/check"]) {
    const res = await worker.dispatchFetch(origin + path, { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: "{}" });
    if (path.endsWith("/check")) assert.equal(res.status, 401);
    else {
      assert.equal(res.status, 409);
      assert.equal((await res.json()).walletUrl, wallet);
    }
  }
  console.log("Central billing, legacy migration guard and pending order authentication passed");
} finally {
  await worker.dispose();
}
