const QUARTER = 15 * 60;
const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const utf8 = new TextEncoder();

// Use only the Cloudflare-provided header, never a client-controlled forwarding chain.
// Cloudflare substitutes this fixed address for cross-zone Worker calls; that is not a visitor's network.
function sourceNetwork(value?: string) {
  if (!value || value.length>45) return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    const octets=value.split(".").map(Number);
    return octets.every(n=>n<=255) ? octets.join(".") : null;
  }
  if (!/^[a-f0-9:]+$/i.test(value) || !value.includes(":")) return null;
  try {
    const canonical=new URL("http://["+value+"]/").hostname.slice(1,-1);
    if (canonical==="2a06:98c0:3600::103") return null;
    const [left,right] = canonical.split("::");
    const l=left?left.split(":"):[], r=right?right.split(":"):[];
    const expanded=canonical.includes("::") ? [...l,...Array<string>(8-l.length-r.length).fill("0"),...r] : l;
    return expanded.slice(0,4).join(":") + "/64";
  } catch { return null; }
}

function recipientKey(email: string) {
  // Google documents that dots do not change a consumer Gmail address. Other hosts are not normalized.
  const [local, domain] = email.split("@");
  if (domain==="gmail.com" || domain==="googlemail.com") return local.split("+")[0]!.replaceAll(".","")+"@gmail.com";
  return email;
}

type SignupDecision = { ok: true } | { ok: false; status: 429; retryAfter: number };
export async function reserveSignup(db:D1Database, request:{ip?:string; email?:string|null; pepper?:string}, now=Math.floor(Date.now()/1000)):Promise<SignupDecision> {
  const signing=request.pepper && request.pepper.length>=32
    ? await crypto.subtle.importKey("raw",utf8.encode(request.pepper),{name:"HMAC",hash:"SHA-256"},false,["sign"]) : null;

  async function bucket(kind:string, duration:number, allowance:number, identifier="") {
    const number=Math.floor(now/duration);
    const expiry=(number+1)*duration;
    const payload=utf8.encode(["moji-signup-v2",kind,number,identifier].join(":"));
    const hash=signing ? await crypto.subtle.sign("HMAC",signing,payload) : await crypto.subtle.digest("SHA-256",payload);
    const key=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
    const row=await db.prepare(
      "INSERT INTO social_auth_limits(bucket_key,expires_at,attempts) VALUES(?,?,1) "+
      "ON CONFLICT(bucket_key) DO UPDATE SET attempts=social_auth_limits.attempts+1 "+
      "WHERE social_auth_limits.attempts<? RETURNING attempts",
    ).bind(key,expiry,allowance).first();
    return row ? 0 : expiry-now;
  }

  const fail=(retryAfter:number) => ({ok:false as const,status:429 as const,retryAfter});
  // When the secret is unavailable, enforce shared limits but do not store guessable identifier hashes.
  const network=signing ? sourceNetwork(request.ip) : null;
  let retry=0;
  if(network && (retry=await bucket("network",QUARTER,5,network))) return fail(retry);
  if((retry=await bucket("attempts",QUARTER,120))) return fail(retry);
  if (request.email && signing) {
    const mailbox=recipientKey(request.email);
    const bound=await db.prepare("SELECT 1 FROM moji_social_user_emails WHERE email=?").bind(request.email).first();
    retry=await bucket("recipient",HOUR,1,mailbox);
    if (bound || retry) return fail((Math.floor(now/HOUR)+1)*HOUR-now);
  }
  if ((retry=await bucket("burst",QUARTER,30))) return fail(retry);
  if ((retry=await bucket("daily",DAY,70))) return fail(retry);
  if (crypto.getRandomValues(new Uint8Array(1))[0] < 8) {
    await db.prepare("DELETE FROM social_auth_limits WHERE bucket_key IN (SELECT bucket_key FROM social_auth_limits WHERE expires_at<=? LIMIT 128)").bind(now).run().catch(()=>{});
  }
  return {ok:true};
}
