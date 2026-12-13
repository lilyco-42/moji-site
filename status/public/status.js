const button=document.querySelector("button"), title=document.querySelector("h1");
const note=document.querySelector("#note"), time=document.querySelector("time");
const qnum=document.querySelector("#qnum"), qfill=document.querySelector("#qfill"), qmeta=document.querySelector("#qmeta");
const labels={ok:"正常",quota:"请求额度已用尽",limited:"请求受限",invalid:"响应异常",failed:"请求失败",unknown:"暂无法确认"};
const ids=["home","catalog","cover","media","auth"];
function renderQuota(q){
  if(!qnum||!qfill||!qmeta) return;
  if(!q||typeof q.used!=="number"||typeof q.limit!=="number"){
    qnum.textContent="暂未取得";
    qfill.style.width="0%";
    qfill.className="qfill";
    return;
  }
  const pct=Math.min(100,Math.max(0,typeof q.pct==="number"?q.pct:Math.round((q.used/q.limit)*1000)/10));
  qnum.textContent=`${q.used.toLocaleString("zh-CN")} / ${q.limit.toLocaleString("zh-CN")} 次（${pct}%）`;
  qfill.style.width=pct+"%";
  qfill.className="qfill"+(pct>=90||q.level==="exhausted"?" crit":pct>=70?" warn":"");
  qmeta.textContent=q.level==="exhausted"
    ? "今日免费边缘配额已达上限，将于北京时间 08:00（UTC 00:00）自动重置。"
    : "免费无广公益站 · 每日配额于北京时间 08:00（UTC 00:00）自动重置。";
}
async function refresh(){
  button.disabled=true;
  try {
    const r=await fetch("/api/status",{signal:AbortSignal.timeout(10000),credentials:"omit"});
    if(!r.ok) throw Error();
    const {checkedAt,services,quota}=await r.json();
    const date=new Date(checkedAt);
    if(!Number.isFinite(+date)||Date.now()-date>600000||services.length!==ids.length||
       !ids.every(id=>services.some(s=>s.id===id&&Object.hasOwn(labels,s.state)))) throw Error();
    for(const {id,state} of services){
      const node=document.getElementById(id);
      node.className=state==="ok"?"ok":state==="unknown"?"":"warn";
      node.textContent=labels[state];
    }
    renderQuota(quota);
    const good=services.filter(s=>s.state==="ok").length;
    const anyQuota=services.some(s=>s.state==="quota");
    title.textContent=good===ids.length?"已检测的服务正常":anyQuota?"今日免费额度已用尽":services.every(s=>s.state==="unknown")?"暂时无法确认服务状态":"部分服务未通过检测";
    note.textContent=good===ids.length?"如果仍然看不了，可能与具体章节、图源或网络有关。":anyQuota?"公益边缘额度已达今日上限，北京时间 08:00 自动恢复。":"请稍后再试。检测失败不一定是你的网络问题。";
    time.textContent="检测于 "+date.toLocaleString("zh-CN",{hour12:false});
  } catch {
    for(const id of ids){const node=document.getElementById(id);node.className="";node.textContent=labels.unknown}
    renderQuota(null);
    title.textContent="暂时无法获取状态";
    note.textContent="检测服务未返回有效结果，请稍后再试。";
    time.textContent="尚无有效检测时间";
  } finally {button.disabled=false}
}
button.addEventListener("click",refresh);
refresh();
