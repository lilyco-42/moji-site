const button=document.querySelector("button"), title=document.querySelector("h1");
const note=document.querySelector("#note"), time=document.querySelector("time");
const labels={ok:"正常",quota:"请求额度已用尽",limited:"请求受限",invalid:"响应异常",failed:"请求失败",unknown:"暂无法确认"};
const ids=["home","catalog","cover","media","auth"];
async function refresh(){
  button.disabled=true;
  try {
    const r=await fetch("/api/status",{signal:AbortSignal.timeout(10000),credentials:"omit"});
    if(!r.ok) throw Error();
    const {checkedAt,services}=await r.json();
    const date=new Date(checkedAt);
    if(!Number.isFinite(+date)||Date.now()-date>600000||services.length!==ids.length||
       !ids.every(id=>services.some(s=>s.id===id&&Object.hasOwn(labels,s.state)))) throw Error();
    for(const {id,state} of services){
      const node=document.getElementById(id);
      node.className=state==="ok"?"ok":state==="unknown"?"":"warn";
      node.textContent=labels[state];
    }
    const good=services.filter(s=>s.state==="ok").length;
    title.textContent=good===ids.length?"已检测的服务正常":services.every(s=>s.state==="unknown")?"暂时无法确认服务状态":"部分服务未通过检测";
    note.textContent=good===ids.length?"如果仍然看不了，可能与具体章节、图源或网络有关。":"请稍后再试。检测失败不一定是你的网络问题。";
    time.textContent="检测于 "+date.toLocaleString("zh-CN",{hour12:false});
  } catch {
    for(const id of ids){const node=document.getElementById(id);node.className="";node.textContent=labels.unknown}
    title.textContent="暂时无法获取状态";
    note.textContent="检测服务未返回有效结果，请稍后再试。";
    time.textContent="尚无有效检测时间";
  } finally {button.disabled=false}
}
button.addEventListener("click",refresh);
refresh();
