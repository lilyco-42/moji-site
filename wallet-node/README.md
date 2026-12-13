# Lilyco Unified Wallet — 自托管 Worker 备用节点（华为云 / `dev.lain42.top`）

100% 复用 `functions/api/_lib/unified-wallet.ts`（与 Cloudflare Pages Worker 行为完全一致），直连同一个 **Supabase Postgres**，彻底绕开 Cloudflare 免费版每日 10 万次 Worker 额度（Error 1046）。

## 1. 一键启动（推荐 Bun，零构建直接跑 `.ts`）

```bash
export MOJI_SOCIAL_DATABASE_URL="postgresql://moji_social_app:<PASSWORD>@db.arlhypwbbhepwwvjrrua.supabase.co:5432/postgres"
export AFDIAN_USER_ID="<你的爱发电 user_id>"
export AFDIAN_TOKEN="<你的爱发电 token>"
export AFDIAN_CREATOR_SLUG="<你的爱发电主页 slug>"
export PORT=14830

bun run wallet-node/server.ts
```

（如果没有 Bun，也可在 Node 22+ 下执行 `npm i -g tsx @hono/node-server && tsx wallet-node/server.ts`。）

## 2. Caddy 反代到 `dev.lain42.top` 或 `lain42.top`

```caddyfile
dev.lain42.top {
  handle /api/wallet/* {
    reverse_proxy 127.0.0.1:14830
  }
}
```

## 3. 健康检查与前端自动容灾

- 健康检查：`curl https://dev.lain42.top/api/wallet/catalog`
- 墨页前端（`src/MembershipShop.tsx`）默认优先请求 `/api/wallet/*`；一旦遇到 Cloudflare `429`（Error 1046）或 `5xx`，会**自动静默切到 `https://dev.lain42.top/api/wallet/*`**（可通过构建变量 `VITE_WALLET_BACKUP_BASE` 覆盖）。
- 爱发电 Webhook 回调地址建议直接填 `https://dev.lain42.top/api/wallet/webhooks/afdian`（永不触发 CF 限流）。
