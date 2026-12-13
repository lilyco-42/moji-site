const site="https://moji.lilyco42.top";
const checks=[
  ["home",site+"/",async r=>(await r.text()).includes('id="root"')],
  ["catalog",site+"/api/trending?limit=1",async r=>Array.isArray((await r.json()).items?.[0])],
  ["cover",site+"/api/catalog-cover-image/mangadex-c1c408f6-3dec-4d62-b6b3-b57e615d933c",
    async r=>r.headers.get("Content-Type")?.startsWith("image/") && (await r.arrayBuffer()).byteLength>100],
  ["media","https://media.lilyco42.top/pages/pepper-carrot/ep01/01.avif",
    async r=>r.headers.get("Content-Type")?.startsWith("image/") && (await r.arrayBuffer()).byteLength>100],
  ["auth",site+"/api/lilyco/health",async r=>(await r.json()).ok===true],
];

async function probe([id,url,validate],timeout) {
  try {
    const r=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(timeout)});
    if(r.status!==200) {
      const text=await r.text();
      return {id,state:/error code:\s*1027|Error\s*1046/i.test(text)?"quota":r.status===429?"limited":"failed",http:r.status};
    }
    return {id,state:await validate(r)?"ok":"invalid",http:r.status};
  } catch {return {id,state:"unknown"}}
}

async function fetchQuota(timeout) {
  try {
    const r=await fetch(site+"/api/status/quota",{redirect:"manual",signal:AbortSignal.timeout(timeout)});
    if(r.status===200) {
      const q=await r.json();
      if(q && typeof q.used==="number" && typeof q.limit==="number") return q;
    }
    if(r.status===429) {
      const text=await r.text();
      if(/error code:\s*1027|Error\s*1046/i.test(text)) {
        return {used:100000,limit:100000,pct:100,level:"exhausted",source:"cloudflare"};
      }
    }
  } catch {
    // ignore optional quota fetch failure
  }
  return null;
}

let running;
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if(url.pathname!=="/api/status" || request.method!=="GET") return new Response(null,{status:404});
    const key=new Request(url.origin+"/api/status");
    const cached=await caches.default.match(key);
    if(cached) return cached;
    running??=Promise.all([
      Promise.all(checks.map(check=>probe(check,env.TIMEOUT_MS))),
      fetchQuota(env.TIMEOUT_MS),
    ])
      .then(([services,quota])=>{
        const exhausted=services.some(s=>s.state==="quota");
        const resolvedQuota=quota ?? (exhausted ? {used:100000,limit:100000,pct:100,level:"exhausted",source:"cloudflare"} : null);
        return {checkedAt:new Date().toISOString(),services,quota:resolvedQuota};
      })
      .finally(()=>{running=undefined});
    const response=Response.json(await running,{headers:{"Cache-Control":"public, max-age="+env.CACHE_SECONDS,"Access-Control-Allow-Origin":"*"}});
    ctx.waitUntil(caches.default.put(key,response.clone()));
    return response;
  }
};
