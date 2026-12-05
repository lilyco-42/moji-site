const kinds = ["手机","平板","电脑","未知"] as const;
const systems = ["Android","iOS/iPadOS","Windows","macOS","ChromeOS","Linux","未知"] as const;
const browsers = ["Edge","Firefox","Chrome","Safari","Opera","Samsung Internet","未知"] as const;
type Device = {kind:typeof kinds[number]; system:typeof systems[number]; browser:typeof browsers[number]};
const age=7*86400;

export function coarseLoginDevice(value: string|undefined): Device {
  const ua=(value??"").slice(0,512);
  const system= /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS/iPadOS" :
    /Windows/i.test(ua) ? "Windows" : /CrOS/i.test(ua) ? "ChromeOS" : /Macintosh|Mac OS X/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "未知";
  const kind= /iPad|Tablet/i.test(ua) || (system==="Android" && !/Mobile/i.test(ua)) ? "平板" :
    /Mobile|iPhone|iPod/i.test(ua) ? "手机" : system!=="未知" ? "电脑" : "未知";
  const browser= /(?:Edg|Edge|EdgA|EdgiOS)\//i.test(ua) ? "Edge" : /SamsungBrowser\//i.test(ua) ? "Samsung Internet" :
    /(?:OPR|Opera)\//i.test(ua) ? "Opera" : /(?:Firefox|FxiOS)\//i.test(ua) ? "Firefox" :
    /(?:Chrome|CriOS|Chromium)\//i.test(ua) ? "Chrome" : /Safari\//i.test(ua) ? "Safari" : "未知";
  return {kind,system,browser};
}
export async function readLoginDevice(db:D1Database,id:string,now=Math.floor(Date.now()/1000)) {
  const row=await db.prepare("SELECT device_summary,expires_at FROM social_sessions WHERE user_id=? AND expires_at>? AND device_summary IS NOT NULL ORDER BY expires_at DESC,token_hash LIMIT 1")
    .bind(id,now).first<{device_summary:string;expires_at:number}>();
  if(!row)return null;
  try{
    const d=JSON.parse(row.device_summary) as Device;
    return kinds.includes(d.kind)&&systems.includes(d.system)&&browsers.includes(d.browser)
      ? {kind:d.kind,system:d.system,browser:d.browser,loggedAt:Number(row.expires_at)-age}:null;
  }catch{return null;}
}
