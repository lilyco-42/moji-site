import {discovery} from "./discovery";

interface Env {
  DB: D1Database;
  ROOT_DISCOVERY?: boolean;
  SITES: Record<string, string>;
  ISSUER: string;
  SESSION_SECONDS: number;
  PENDING_SECONDS: number;
  TIMEOUT_MS: number;
}
interface Profile { subject: string; nickname: string; revision: number; legacy: string | null }

const session = "__Host-kit";
const pending = "__Host-kit-flow";
const opaque = /^[a-zA-Z0-9_-]{43}$/;
const subjectId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (x: string) => encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))));
const now = () => Math.floor(Date.now()/1000);
const error = (status: number, code: string) => Response.json({error:code}, {status});

function read(req: Request, key: string) {
  const values = (req.headers.get("Cookie") ?? "").split(";").map(x=>x.trim()).filter(x=>x.startsWith(key+"="));
  return values.length === 1 ? values[0].slice(key.length+1) : "";
}
function cookie(res: Response, key: string, value: string, ttl: number) {
  res.headers.append("Set-Cookie",key+"="+value+"; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age="+ttl);
  return res;
}
function redirect(location: string) {
  return new Response(null,{status:303,headers:{Location:location}});
}

async function start(env: Env, site: string) {
  const state = random(), verifier = random();
  const query = new URLSearchParams({client_id:site,state,code_challenge:await digest(verifier)});
  return cookie(redirect(env.ISSUER+"/authorize?"+query),pending,state+"."+verifier,env.PENDING_SECONDS);
}

async function finish(req: Request, env: Env, site: string, url: URL) {
  const [state,verifier,...extra] = read(req,pending).split(".");
  const code = url.searchParams.get("code") ?? "";
  if (extra.length || !opaque.test(state) || !opaque.test(verifier) || !opaque.test(code) ||
      url.searchParams.get("state") !== state) return error(400,"invalid_flow");
  const response = await fetch(env.ISSUER+"/token",{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(env.TIMEOUT_MS),
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({client_id:site,code,code_verifier:verifier})
  });
  if (!response.ok) return response.status >= 500 ? error(503,"issuer_down") : error(401,"grant_denied");
  const identity: unknown = await response.json();
  if (!identity || typeof identity !== "object" || !("id" in identity) ||
      typeof identity.id !== "string" || !subjectId.test(identity.id)) return error(502,"invalid_identity");
  const token = random(), db = env.DB;
  const results = await db.batch([
    db.prepare("INSERT INTO profiles(subject) VALUES (?) ON CONFLICT(subject) DO NOTHING").bind(identity.id),
    db.prepare("DELETE FROM sessions WHERE digest=? AND site=?").bind(await digest(read(req,session)),site),
    db.prepare("INSERT INTO sessions SELECT ?,?,subject,? FROM profiles WHERE subject=? AND blocked=0")
      .bind(await digest(token),site,now()+env.SESSION_SECONDS,identity.id)
  ]);
  if (!results[2].meta.changes) return error(403,"blocked");
  return cookie(redirect("/"),session,token,env.SESSION_SECONDS);
}

// Use this in server-side handlers. Never accept subject or legacy IDs from request bodies.
export async function profile(req: Request, env: Env): Promise<Profile|null> {
  const origin = new URL(req.url).origin;
  const token = read(req,session);
  if (!Object.hasOwn(env.SITES,origin) || !opaque.test(token)) return null;
  return env.DB.prepare(`SELECT p.subject,p.nickname,p.revision,l.legacy
    FROM sessions s JOIN profiles p ON p.subject=s.subject
    LEFT JOIN links l ON l.subject=p.subject AND l.site=s.site
    WHERE s.digest=? AND s.site=? AND s.expires>? AND p.blocked=0`)
    .bind(await digest(token),env.SITES[origin],now()).first<Profile>();
}

async function rename(req: Request, db: D1Database, user: Profile) {
  if (req.headers.get("Content-Type")?.split(";")[0] !== "application/json") return error(415,"json_required");
  const len = Number(req.headers.get("Content-Length"));
  if (!len || len > 1024) return error(413,"size");
  const body: unknown = await req.json().catch(()=>null);
  if (!body || typeof body !== "object" || !("nickname" in body) || typeof body.nickname !== "string" ||
      !("revision" in body) || !Number.isSafeInteger(body.revision) || Object.keys(body).length !== 2)
    return error(400,"invalid_profile");
  const name = body.nickname.trim().normalize("NFC");
  if (!name || [...name].length > 48 || /[\p{Cc}\p{Cf}]/u.test(name)) return error(400,"invalid_name");
  if (body.revision !== user.revision) return error(409,"reload");
  const result = await db.prepare(`UPDATE profiles SET nickname=?,revision=revision+1
    WHERE subject=? AND revision=? AND blocked=0 AND EXISTS
    (SELECT 1 FROM sessions WHERE digest=? AND subject=profiles.subject AND expires>?)`)
    .bind(name,user.subject,user.revision,await digest(read(req,session)),now()).run();
  return result.meta.changes ? Response.json({nickname:name,revision:user.revision+1}) : error(409,"reload");
}

async function route(req: Request, env: Env) {
  const url = new URL(req.url);
  if (!Object.hasOwn(env.SITES,url.origin)) return error(404,"unknown_site");
  const site = env.SITES[url.origin];
  if (new URL(env.ISSUER).protocol !== "https:" || Object.values(env.SITES).filter(x=>x===site).length !== 1)
    return error(503,"configuration");
  if (req.method !== "GET" && req.headers.get("Origin") !== url.origin) return error(403,"origin");
  const key = req.method+" "+url.pathname;
  if (req.method === "GET") {
    const metadata = discovery(url.pathname,env.ROOT_DISCOVERY === true);
    if (metadata) return metadata;
  }
  if (key === "GET /api/account/start") return start(env,site);
  if (key === "GET /api/account/callback") return cookie(await finish(req,env,site,url),pending,"",0);
  const user = await profile(req,env);
  if (!user) return error(401,"sign_in");
  if (key === "GET /api/account/me") return Response.json(user);
  if (key === "PATCH /api/account/me") return rename(req,env.DB,user);
  if (key === "POST /api/account/logout" || key === "POST /api/account/logout-all") {
    if (key.endsWith("-all")) await env.DB.prepare("DELETE FROM sessions WHERE subject=?").bind(user.subject).run();
    else await env.DB.prepare("DELETE FROM sessions WHERE digest=?").bind(await digest(read(req,session))).run();
    return cookie(cookie(new Response(null,{status:204}),session,"",0),pending,"",0);
  }
  return error(404,"unknown_path");
}
export default {
  async fetch(req: Request, env: Env) {
    const res = await route(req,env).catch(()=>error(503,"unavailable"));
    res.headers.set("Cache-Control","private, no-store");
    res.headers.set("Referrer-Policy","no-referrer");
    return res;
  },
  async scheduled(_: ScheduledController, env: Env) {
    await env.DB.prepare("DELETE FROM sessions WHERE expires<=?").bind(now()).run();
  }
};
