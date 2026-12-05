import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const project = "moji";
const secret = "MOJI_SOCIAL_DATABASE_URL";
const executable = "./node_modules/.bin/wrangler";
const rotate = process.argv.slice(2).join(" ") === "--rotate-app-role";
let input = "";
process.stdin.setEncoding("utf8");
for await (const part of process.stdin) {
  input += part;
  if (input.length > 4096) break;
}
const raw = input.trim();
input = "";
let url;
try {
  url = new URL(raw);
  const name = decodeURIComponent(url.username);
  if (!["postgres:","postgresql:"].includes(url.protocol)
      || !/^[a-z0-9-]+\.pooler\.supabase\.com$/i.test(url.hostname)
      || url.port !== "6543" || url.pathname !== "/postgres"
      || !/^postgres\.[a-z0-9]{15,32}$/.test(name) || !url.password) throw new Error();
} catch {
  console.error("请用 Supabase Transaction pooler 的 PostgreSQL URI（端口 6543），并将占位密码换成新密码。");
  process.exit(1);
}
url.search = "";
const phase = {value:"检查 Cloudflare Pages 密钥状态"};
const listed = spawnSync(executable, ["pages","secret","list","--project-name",project], {encoding:"utf8",timeout:25_000});
if (listed.status !== 0) {
  console.error("无法读取墨页 Pages 配置；请确认本机 Wrangler 已登录。没有改动数据库。");
  process.exit(1);
}
if (new RegExp("\\b"+secret+"\\b").test(listed.stdout) && !rotate) {
  console.error("墨页已有社区数据库密钥，不自动覆盖。没有改动数据库。");
  process.exit(1);
}
const ca = await readFile(new URL("../supabase/certs/prod-ca-2021.crt", import.meta.url), "utf8");
const connect = u => postgres(u.toString(),{max:1,prepare:false,connect_timeout:5,ssl:{ca,rejectUnauthorized:true},onnotice:()=>{}});
const role = "moji_social_app";
const admin = connect(url);
let app;
try {
  phase.value="核对 Supabase 项目和角色";
  const [existing] = await admin`select rolname from pg_roles where rolname = ${role}`;
  if(existing && !rotate) throw new Error("role-exists");
  phase.value="应用独立社区 schema";
  const migration=await readFile(new URL("../supabase/migrations/0003_moji_social.sql",import.meta.url),"utf8");
  await admin.unsafe(migration).simple();
  const password=randomBytes(32).toString("hex");
  // Password is generated locally as hex and never interpolates user-controlled text.
  await admin.unsafe("ALTER ROLE moji_social_app PASSWORD '"+password+"'");
  const appUrl = new URL(url);
  appUrl.username = role + "." + decodeURIComponent(url.username).split(".")[1];
  appUrl.password = password;
  phase.value="验证专用角色和私有 schema";
  app=connect(appUrl);
  const [check]=await app`select current_user as service_role, to_regclass('moji_social.social_users') as users`;
  if(check.service_role!==role || !check.users) throw new Error("role-check");
  phase.value="写入 Pages 部署密钥";
  const upload=spawn(executable,["pages","secret","put",secret,"--project-name",project],{stdio:["pipe","ignore","ignore"]});
  upload.stdin.on("error",()=>{});
  upload.stdin.end(appUrl.toString()+"\n");
  const result=await new Promise(resolve=>{
    const timer=setTimeout(()=>{upload.kill();resolve(null);},30_000);
    upload.once("close",code=>{clearTimeout(timer);resolve(code);});
    upload.once("error",()=>{clearTimeout(timer);resolve(null);});
  });
  if(result!==0) throw new Error("secret-write");
  console.log("专用角色已验证、Pages 密钥已保存。未发布或重启正式站。");
} catch (e) {
  if(e?.message==="role-exists") console.error("项目已有专用角色，不自动重置或覆盖。确认允许重置这一角色时，才用 --rotate-app-role 重试。");
  else { const code=String(e?.code ?? e?.cause?.code ?? ""); console.error(phase.value+"失败"+(/^[A-Z0-9_]{3,55}$/.test(code)?"（"+code+"）":"")+"。未发布正式站。"); }
  process.exitCode=1;
} finally {
  if(app) await app.end({timeout:1}).catch(()=>{});
  await admin.end({timeout:1}).catch(()=>{});
}
