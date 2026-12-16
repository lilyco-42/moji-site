// The continuation stays in a host-only cookie. Studio receives neither the
// downstream verifier nor the app state, and the browser sees no owner ID.
const cookieName = "__Host-lilyco_bridge_";
const statePattern = /^[A-Za-z0-9_-]{43}$/;
export type Continuation = { client: string; state: string; challenge: string };

export function bridgeCookie(key: string, value: string) {
  return cookieName + key + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + (value ? 600 : 0);
}

export function packFlow(flow: Continuation, verifier: string) {
  return [flow.client, flow.state, flow.challenge, verifier, Math.floor(Date.now() / 1000) + 600].join(".");
}

export function readFlow(raw: string, key: string) {
  if (!statePattern.test(key)) return null;
  const prefix = cookieName + key + "=";
  const entries = raw.split(";").map(s => s.trim()).filter(s => s.startsWith(prefix));
  if (entries.length !== 1) return null;
  const fields = entries[0].slice(prefix.length).split(".");
  const [client, state, challenge, verifier, expires] = fields;
  if (fields.length !== 5 || !statePattern.test(verifier) || !/^\d{10}$/.test(expires)
      || Number(expires) <= Date.now() / 1000) return null;
  return { client, state, challenge, verifier };
}
