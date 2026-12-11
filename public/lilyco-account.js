const server = "/api/lilyco";
const apps = new Map([["moji", "Moji 漫画"], ["music", "Lilyco 音乐"], ["cutout", "Lilyco 作品库"]]);
const query = new URL(location.href).searchParams;
const client = query.get("client_id");
const state = query.get("state") ?? "";
const challenge = query.get("code_challenge") ?? "";
const authorized = apps.has(client) && /^[A-Za-z0-9_-]{32,128}$/.test(state) && /^[A-Za-z0-9_-]{43}$/.test(challenge);
const continuation = authorized
  ? server + "/authorize?" + new URLSearchParams({client_id: client, state, code_challenge: challenge})
  : null;
const status = document.getElementById("status");
const signedIn = document.getElementById("signed-in");
const signIn = document.getElementById("sign-in");
const next = document.getElementById("continue");
const verify = document.getElementById("verify");
let challengeId;

if (continuation) {
  document.getElementById("purpose").textContent = "登录后继续前往 " + apps.get(client) + "。";
  next.hidden = false;
  next.addEventListener("click", () => location.replace(continuation));
}

function updateSession(active, message = "") {
  signIn.hidden = active;
  signedIn.hidden = !active;
  status.textContent = message;
}

async function post(action, payload) {
  const response = await fetch(server + action, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload),
    redirect: "error",
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "账号服务暂不可用，请稍后再试。");
  return data;
}

const controls = [...document.querySelectorAll("button")];
let busy = false;
function perform(action) {
  return async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    controls.forEach(button => { button.disabled = true; });
    status.textContent = "";
    try {
      await action(new FormData(event.currentTarget.closest("form") ?? document.getElementById("password")));
    } catch (error) {
      status.textContent = error instanceof TypeError ? "网络暂不可用，请稍后再试。" : error.message;
    } finally {
      busy = false;
      controls.forEach(button => { button.disabled = false; });
    }
  };
}

function complete() {
  document.getElementById("password").reset();
  verify.reset();
  verify.hidden = true;
  challengeId = undefined;
  if (continuation) return location.replace(continuation);
  updateSession(true, "已登录 Lilyco 账号。");
}

document.getElementById("password").addEventListener("submit", perform(async data => {
  await post("/login", {mode: "password", account: data.get("account"), password: data.get("password")});
  complete();
}));
document.getElementById("email").addEventListener("submit", perform(async data => {
  const result = await post("/email", {email: data.get("email")});
  if (!result.challenge_id) throw new Error("暂时无法发送验证码。");
  challengeId = result.challenge_id;
  verify.hidden = false;
  verify.elements.code.focus();
  status.textContent = "验证码已发送，请查看邮箱。";
}));
verify.addEventListener("submit", perform(async data => {
  if (!challengeId) throw new Error("请先发送验证码。");
  await post("/login", {mode: "email", challenge_id: challengeId, code: data.get("code")});
  complete();
}));
document.getElementById("logout").addEventListener("click", perform(async () => {
  await post("/logout", {});
  updateSession(false, "已退出 Lilyco 账号。");
}));

fetch(server + "/session", {cache: "no-store"}).then(response => {
  if (busy) return;
  if (response.ok) updateSession(true, "已登录 Lilyco 账号。");
  if (response.status === 503) status.textContent = "账号服务暂不可用，请稍后再试。";
}).catch(() => {
  if (!busy) status.textContent = "网络暂不可用，请稍后再试。";
});
