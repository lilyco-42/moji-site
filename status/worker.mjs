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
      return {id,state:/error code:\s*1027/i.test(text)?"quota":r.status===429?"limited":"failed",http:r.status};
    }
    return {id,state:await validate(r)?"ok":"invalid",http:r.status};
  } catch {return {id,state:"unknown"}}
}
let running;
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if(url.pathname!=="/api/status" || request.method!=="GET") return new Response(null,{status:404});
    const key=new Request(url.origin+"/api/status");
    const cached=await caches.default.match(key);
    if(cached) return cached;
    running??=Promise.all(checks.map(check=>probe(check,env.TIMEOUT_MS)))
      .then(services=>({checkedAt:new Date().toISOString(),services}))
      .finally(()=>{running=undefined});
    const response=Response.json(await running,{headers:{"Cache-Control":"public, max-age="+env.CACHE_SECONDS}});
    ctx.waitUntil(caches.default.put(key,response.clone()));
    return response;
  }
};
