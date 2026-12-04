# 媒体与部署

## 媒体资产（R2）

7136 个 AVIF（页图 5027 + 封面 2109，约 276 MB）全部在 R2 桶 `moji-pages`，由
`https://media.lilyco42.top` 提供（`media-worker/`：边缘 Cache API + Range + immutable 缓存头）。

- 键布局：`pages/<series>/<file>.avif`、`pages/<series>/ep<NN>/<file>.avif`、`covers/<stem>.avif`、`covers/readable/<id>.avif`
- 站内相对路径（`/pages/**`、`/covers/**`）在构建时由 `scripts/rewrite-media-urls.mjs` 改写成
  `https://media.lilyco42.top/...`，前端 `coverUrl()`（`src/data.ts`）对裸 stem 也补同一域名。
- `public/_redirects` 把旧的 `/pages/*`、`/covers/*` 301 到媒体域，外部老链接不失效。
- 因此 `dist` 只有 ~24 MB / 84 个文件，不再打包媒体；`media/` 目录只在本机预览时用
  `npm run media:local`（硬链进 dist）。

补传新素材（REST 直传，比 wrangler CLI 快）：

```bash
TOK=$(grep -oP 'oauth_token = "\K[^"]+' ~/.config/.wrangler/config/default.toml)
ACC=b34633d3c44c7b0d09ee26336a45ecd4
curl -X PUT -H "Authorization: Bearer $TOK" -H 'content-type: image/avif' \
  -H 'cache-control: public, max-age=31536000, immutable' \
  --data-binary @media/pages/<series>/<file>.avif \
  "https://api.cloudflare.com/client/v4/accounts/$ACC/r2/buckets/moji-pages/objects/pages/<series>/<file>.avif"
```

并发别超过 6，遇到 429 / code 971 退避 2 秒；OAuth token 约 1 小时过期，`wrangler whoami` 会刷新。

## 构建与部署（GitHub Actions）

`.github/workflows/deploy.yml`：

1. `build` job：`npm ci` → `npm run build` → 打印 dist 体积/文件数 → `upload-artifact`（保留 7 天）。
2. `deploy` job：仅当仓库 secrets 里有 `CLOUDFLARE_API_TOKEN` 时运行，用 `cloudflare/wrangler-action@v3`
   执行 `pages deploy dist --project-name=moji --branch=main`。

配 token 的办法（只需一次）：Cloudflare 控制台 → My Profile → API Tokens → Create Token，
权限给 `Account · Cloudflare Pages · Edit` + `Account · Account Settings · Read`，然后

```bash
gh secret set CLOUDFLARE_API_TOKEN -R lilyco-42/moji-site
gh secret set CLOUDFLARE_ACCOUNT_ID -R lilyco-42/moji-site --body b34633d3c44c7b0d09ee26336a45ecd4
```

在 token 配好之前，用本机登录态发布 Actions 产物：

```bash
scripts/deploy-from-actions.sh          # 取最近一次成功的 build run
scripts/deploy-from-actions.sh <run-id> # 指定 run
```

## 在线试读源（Weeb Central）

`functions/api/[[route]].ts` 里 `/md/find`、`/md/series/:id`、`/md/chapter/:id`、`/md/img/:id/:file`
优先走 Weeb Central（搜索 → 全章节表 → 章节页图 → 图片代理），MangaDex 作为兜底。
注意 MangaDex 的语言码必须是 `^[a-z]{2}(-[a-z]{2})?$`，`zh-hans` 之类会 400。
