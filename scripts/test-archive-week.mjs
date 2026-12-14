import assert from "node:assert/strict";
import { getArchiveWeek } from "../functions/api/_lib/social-rank.ts";

let reads = 0;
const DB = {
  prepare() { return this },
  bind(start, end) {
    assert.equal(end - start, 7 * 86400);
    return this;
  },
  async all() {
    reads++;
    if (reads === 1) return { success: false };
    return { success: true, results: [
      { id: "local:pepper-carrot", user_id: "private", comments: 21 },
      { id: "pepper-carrot" }, { id: "toString" }, { id: "../secret" },
    ] };
  },
};
const ctx = { env: { DB }, header() {}, json: (data, status = 200) => ({ data, status }) };
assert.equal((await getArchiveWeek(ctx)).status, 503);
for (let i = 0; i < 2; i++) {
  assert.deepEqual(await getArchiveWeek(ctx), { data: { ids: ["pepper-carrot"] }, status: 200 });
}
assert.equal(reads, 2);
