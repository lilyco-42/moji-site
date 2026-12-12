import rules from "../../../shared/reading.json" with { type: "json" };
const encoder = new TextEncoder();
const keyPath = "reader-signing/v1";
let cached: CryptoKey | undefined;
async function signingKey(store: R2Bucket) {
  if (cached) return cached;
  let item = await store.get(keyPath);
  if (!item) {
    await store.put(keyPath, crypto.getRandomValues(new Uint8Array(32)), {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    item = await store.get(keyPath);
  }
  if (!item || item.size !== 32) throw new Error("reader_key");
  cached = await crypto.subtle.importKey(
    "raw",
    await item.arrayBuffer(),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return cached;
}
export function sessionBinding(req: Request) {
  return (req.headers.get("Cookie") ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter((s) =>
      /^(?:__Host-moji_session|__Host-moji_lilyco|lilyco_session)=[a-f0-9]{64}$/.test(
        s,
      ),
    )
    .sort()
    .join(";");
}
function message(path: string, expires: number, session: string) {
  return encoder.encode(JSON.stringify([path, expires, session]));
}
export async function grant(store: R2Bucket, session: string, paths: string[]) {
  if (!session) throw new Error("no_session");
  const expires =
      Math.floor(Date.now() / 60000) * 60000 + rules.grantMinutes * 60000,
    key = await signingKey(store);
  return Promise.all(
    paths.map(async (path) => {
      const bytes = await crypto.subtle.sign(
        "HMAC",
        key,
        message(path, expires, session),
      );
      const code = Array.from(new Uint8Array(bytes), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      return path + "?until=" + expires + "&proof=" + code;
    }),
  );
}
export async function validGrant(store: R2Bucket, session: string, url: URL) {
  const expires = Number(url.searchParams.get("until")),
    proof = url.searchParams.get("proof") ?? "";
  if (
    !session ||
    !Number.isSafeInteger(expires) ||
    expires <= Date.now() ||
    !/^([a-f0-9]{64})$/.test(proof)
  )
    return false;
  const code = Uint8Array.from(proof.match(/../g) ?? [], (s) =>
    parseInt(s, 16),
  );
  return crypto.subtle.verify(
    "HMAC",
    await signingKey(store),
    code,
    message(url.pathname, expires, session),
  );
}
