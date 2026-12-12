# Lilyco Account Kit

一个可独立复制的 Cloudflare Worker 模板。一个运营方、一个可信签发方、一份 D1、多个可信网站。复制此目录即可独立安装和运行测试。示例域名没有注册，运行测试不需要生产密钥。

## 接入一个新站

1. Node 24 运行 `npm ci`、`npm run check`、`npm test`、`npm run preview`。测试用 Miniflare 和临时 D1 模拟两站及授权服务，preview 只做打包预检。
2. 选择签发方。现有 [Lilyco 统一登录](../docs/lilyco-resource-account.md) 验证邮箱或密码，返回稳定 UUID。管理员在 `functions/api/_lib/lilyco-issuer.ts` 的 callbacks 注册每个 client 的固定 HTTPS 回调，在 `public/lilyco-account.js` 的 apps 加入显示名。新站回调固定为该站的 `/api/account/callback`。只接纳同一运营方控制的网站。
3. 独立开发者应设置自己的 ISSUER 与独立数据库。模板依赖兼容的授权服务，未包含邮件、注册和密码后端。GET `{ISSUER}/authorize` 接收 client_id、state、code_challenge（S256），只能跳到已登记回调并带回原 state 和短期一次性 code。POST `{ISSUER}/token` 接收 JSON 的 client_id、code、code_verifier，校验归属、有效期和证明并原子消费授权码，返回 `{"id":"小写 UUID"}`。code、state 均为 32 字节随机数的无填充 base64url。禁止在已有数据库直接更换签发方。
4. `npx wrangler d1 create account-kit` 后填写 wrangler.toml 的 database_id、SITES 和 ISSUER。每个精确 HTTPS origin 对应唯一 client。用 `npx wrangler d1 execute account-kit --local --file schema.sql` 初始化本地库，预发布用单独的数据库和 `--remote`。在自己的 Cloudflare zone 为每个站点配置 `/api/account/*` Worker Route 后部署。已有同名路径的音乐和漫画站须先在预发布环境整合路由，勿直接覆盖旧处理器。
5. 前端访问 `/api/account/start`，成功后回到本站根目录。各站分别建立 host-only 会话。第二站也需发起授权，已有统一登录会话可复用。业务服务在同一 Worker 调用 `profile(request, env)`，或经私有 Service Binding 转发原始本站请求到 /me。校验来源站点，禁止信任浏览器提交的 subject、旧 ID 或角色。对输出昵称做文本转义。
6. 生产前为授权入口、邮箱验证码、资料写入配置限流和挑战，监控 401、403、409、503 和 D1 配额。不要记录 Cookie、授权参数、完整回调 URL 或个人资料。D1 不可用时返回 503，敏感操作停止。模板没有替换生产 R2 映射。

## 调试和会话边界

[OpenAPI 3.1](openapi.json) 可导入 API 调试器，在线路径为 `/api/account/openapi.json`。与 lilyco-serve 的契约入口分开挂载。浏览器带 HttpOnly 会话调试时，在已登录的测试站控制台运行以下代码。首次只读取，调用 rename 才会写入。

```js
const me = async () => {
  const r = await fetch('/api/account/me', {cache:'no-store'})
  if (!r.ok) throw Error(String(r.status))
  return r.json()
}
const rename = async nickname => {
  const {revision} = await me()
  return fetch('/api/account/me', {
    method:'PATCH', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({nickname,revision})
  })
}
console.log((await me()).nickname)
```

在 A 调用 `await rename('测试昵称')`，B 再次调用 me 即可看到新昵称。409 表示资料已变化，应重新读取后让用户确认。没有后台轮询和实时推送。POST /api/account/logout 清除本站当前会话，POST /api/account/logout-all 删除模板内该用户全部会话。两者均不注销上游签发方，仍可重新授权。管理员在受控数据库将 profiles.blocked 置 1 会触发撤销并拒绝新登录。解封后需重新授权。站点自己的付费权限、设备风控和封禁规则仍需在对应业务端执行。

## 旧数据接入与回滚

- 先备份各站账号映射、订单和业务数据，在隔离副本演练。保留旧主键。音乐会员名、随机听众名、漫画昵称都不能证明归属。只采用已验证的双端登录、会员凭证核验或可信的历史绑定。访客歌单先预览再由本人确认导入。多个旧账号冲突转人工。
- 用户首次授权才生成 profiles 行。运营侧从可信记录导出 JSON 数组，例如 `[{"site":"books","legacy":"42","subject":"11111111-1111-4111-8111-111111111111"}]`。确认站点已登记。文件放在仓库外。运行 `node links.mjs /private/verified.json` 只检查文件内冲突和格式，追加 `--write /private/links.sql` 仅创建 SQL。工具不验证身份、不连接生产库。
- 先对预发布副本导入，数据库外键拒绝未知用户，双唯一约束拒绝错误覆盖，完全重复的绑定可重复执行。按小批次核对输入行数、已有映射、实际增量、各站歌单数量与会员到期日。中断可能留下部分成功行，以实际库为准。留存本批新增键，出现异常立即切回原读取逻辑，只撤销本批新增映射。
- 每站仅能读取本人的本站 legacy。业务查询先解析该 ID，再读取原歌单、阅读记录或订单。共享昵称默认空，展示优先级建议为用户选择的共享昵称、原站昵称、本站默认名。复制业务数据和合并付费权益均不属于此模板。

## Lilyco AI 原生 Web 接入

与 [Lilyco GUI 的发现入口](https://github.com/Lyco-team/lilyco/blob/7a9043f/crates/lilyco-gui/src/ai_web.rs) 对齐。默认使用站点内独立路径。已有网站可以在自己的 llms.txt 加入下表的链接。独立账号站可以设置 `ROOT_DISCOVERY = true` 并将三个根路径单独路由到此 Worker。请保留 `/api/account/*` 路由，根路径返回的链接也使用此前缀。

| 默认 GET 路径 | 独立站可选别名 | 用途 |
|---|---|---|
| /api/account/llms.txt | /llms.txt | 供 AI 阅读的操作范围和说明 |
| /api/account/.well-known/agent.json | /.well-known/agent.json | Lilyco Agent Card，仅声明读取能力列表 |
| /api/account/openapi.json | /openapi.json | 完整开发契约，含需要会话的端点 |
| /api/account/capabilities | 无 | 从契约列出服务支持的操作，不代表当前用户的权限 |

发现接口只读静态契约，无需查询用户库。Agent Card 只列出一个公开技能。完整 OpenAPI 供开发调试，切勿将整份契约自动授权给模型。代理工具仅允许 GET capabilities，禁止转发用户 Cookie 或让模型代用户提交登录、改名或注销请求。此模块不启动 MCP、模型推理或通用命令执行服务。
