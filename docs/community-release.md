# 墨页社区预览

- 侧栏「我的收藏 / 登录」可注册、登录、退出和查看自己的收藏。用户名会显示在评论区，收藏列表只对自己可见。
- 作品详情支持点赞、收藏、发表评论，以及删除自己的评论。不强制登录才能阅读。
- 侧栏「热度榜」按最近 24 小时、7 天或 365 天的站内互动计算。总分 = 点赞 × 1 + 收藏 × 2 + 有评论的独立账号 × 3。同一人多条评论只算一次；榜单初始可为空。
- 本地预览使用独立 D1；用户和互动不是正式站数据。注册预览账号时请用测试专用密码，数据不会迁移到线上。

## 正式站发布

先运行前后端类型检查和构建；用隔离的本地 Cloudflare Pages/D1 验证账号和互动：
```sh
npx --no-install tsc -p tsconfig.functions.json
npm run build
npx --no-install wrangler d1 migrations apply DB --local
npx --no-install wrangler pages dev dist
```
如果沿用 D1，正式站必须先用 Wrangler 对 `moji-catalog` 应用这两条新增迁移，再合入触发 Pages 发布。免费 D1 账户如果触发 code 7500，先等额度恢复，不要把这版部署到未迁移的库。无论本地还是线上都不通过新接口读取其他用户的收藏；公开评论有发帖频率限制。

## Supabase 免费库：只切社区数据

账号、会话、互动和榜单可用独立 PostgreSQL；Cloudflare Pages、漫画目录和媒体配置不变。作品标题优先读取构建生成的静态 ID 分片，所以目录的 D1 免费额度用完也能对已收录作品互动。配置了 PostgreSQL 后，断连会对社区返回错误，不会偷偷回落到另一个账户库。未配置时仍保留 D1 本机预览。

1. 在目标 Supabase 免费项目的 SQL Editor 应用 `supabase/migrations/0003_moji_social.sql`，它只创建私有 `moji_social` schema 和专用 `moji_social_app` 角色，不改现有目录表。为此角色设独立密码，不复用管理员账号。不要把 schema 加进 Data API 暴露列表。
2. 从项目的 **Connect → Transaction pooler** 取连接参数，用专用角色登录（共享池常见用户名形如 `moji_social_app.PROJECT_REF`）。Postgres.js 已禁用 prepared statements，要求有效 TLS 证书。只在服务端通过 Wrangler 把连接串保存为 Pages 密钥 `MOJI_SOCIAL_DATABASE_URL`，不要提交 git 或放前端。不要在生产设置 `MOJI_SOCIAL_DB_LOCAL_DEV`。
3. 先发布到预览分支，检查 `/api/social/health` 返回 `{"ok":true,"backend":"postgres"}`，用测试账号试注册、收藏和榜单，再切正式。现有本机预览数据不迁移。

已用本机真实 PostgreSQL 16 + Wrangler Pages/workerd 实测：注册、会话、重复点赞去重、收藏、评论与日/周/年排行、退出均通过。测试的目录 D1 未灌数据；作品通过自动生成的静态索引找到。托管 Supabase 的连通性须在目标项目配置后单独验收。

如果本机 Wrangler 已登录、目标 Supabase 项目尚未创建专用角色，可在 CachyOS 运行 `bash scripts/connect-community-supabase.sh`，在终端隐藏输入连接串。脚本应用私有 schema、生成单独密码、验证专用角色并把连接串直接写入部署密钥；不发布正式站，不把密码发到聊天。已有角色或密钥默认不覆盖。

托管版优先使用 `MOJI_SOCIAL_HYPERDRIVE`，由 Cloudflare 用 Supabase CA 执行 `verify-full`，并关闭 SQL 缓存，避免账号、权限和评论读取过时。专用角色仅能访问墨页社区 schema。新环境应把 `wrangler.toml` 的绑定改为自己的配置 ID。

## 邮箱验证

未配置发信时，旧登录与注册仍可用，页面不会显示已验证邮箱。启用后，新账号须填写邮箱，现有账号在「我的收藏 / 登录」内可绑定。绑定需要回填邮件里的 8 位一次性验证码，15 分钟过期；邮箱不出现在公共评论 API。

1. 在墨页当前 Supabase 项目应用 `supabase/migrations/0004_moji_email.sql`（本机 D1 对应 `migrations/0003_social_email.sql`）。
2. 在 Resend 验证专用发信子域名（例如 `notify.lilyco42.top`），不要改根域名的现有收信 MX。生成仅限发信、绑定该域的密钥。
3. 在 **Pages 预览**环境先配置三个服务端变量：`MOJI_RESEND_API_KEY`（密钥）、`MOJI_EMAIL_FROM`（已验证发件地址）和至少 32 字符的随机密钥 `MOJI_EMAIL_PEPPER`。不要提交源码或粘贴到聊天。发送真实验证码验收后再给正式环境配置并发布。未启用邮件时不强制填邮箱。
4. 应用限制每账号 75 秒一次、每个地址每小时最多三次、全站每天最多 90 封，不开超额付费。发信供应商不可用时可重试，不会把邮箱标成已验证。
