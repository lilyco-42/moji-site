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

## 源解析：标题变体与近似命中

`/api/md/find` 的顺序是 **Weeb Central 优先，MangaDex 兜底**，两者都拿不到才返回 `total: 0`。

1. `canonicalQuery()` 先查 `QUERY_ALIASES`（中文译名、以及英文版名与上游写法完全无关的作品，例如
   `I sold my life for ten thousand yen per year.` → `Three Days of Happiness`）。
2. `wcQueries()` 生成最多 8 个变体：原写法 → 冒号换空格 → 冒号前主标题 → 去括号 → 首词 →
   最长的词（含去连字符、去后缀）→ 逐词砍尾。上游只认它自己的标题写法，这一步是命中率的关键。
3. 每个变体取前 2 个候选，全局最多 9 次 `wcChapters`，第一个有章节的结果就返回。
4. `titleScore()` 给候选打分，**分数 3 一律丢弃**（宁可显示"暂无"，也不拿别的作品冒充）：
   - `0` 归一化后全等
   - `1` 互为前缀（`Fairy Tail Plus` → `Fairy Tail`）
   - `2` 首词相同或差一个字母，且剩余词短边全部包含于长边（`Bungou` → `Bungo`）；
     或查询本身是单个专名且与候选共有长度 ≥ 6 的非通用词（`Nagatoro` → `Don't Toy With Me, Miss Nagatoro`）
   - `3` 丢弃

分数 > 0 时接口返回 `approx: true`，前端在"在线试读"那行标注「按近似标题「…」命中」。
top 120 商业作品实测：110 部可读，3 部明确无源（`Something About Us`、`Love is an Illusion!`、
`The Last: Naruto the Movie` —— 上游确实没有收录）。

## 中文源：漫蛙（manwauu.cc）

英文/日文走 Weeb Central，中文走漫蛙，两条链路的形态完全一致（搜索 → 章节表 → 页图代理），
只是漫蛙多一层解密。

### 协议

| 用途 | 请求 |
| --- | --- |
| 搜索 | `GET https://manwauu.cc/api/search?type=mh&page=1&pageSize=20&keyword=<urlencoded>` |
| 全站目录 | `POST https://manwauu.cc/api/cate?category=comic`，body `{"page":{"page":N,"pageSize":100},"comic":{}}`，`total` 恒 15,188 |
| 详情 | `GET https://manwauu.cc/api/comic/<comicId>` |
| 章节表 | `GET https://manwauu.cc/api/comic/<comicId>/chapters`（正序，`picCount` 即页数） |
| 页图 | `GET https://manwauu.cc/api/comic/image/<chapterId>?page=N&page_size=100` |
| 上一话/下一话 | `GET https://manwauu.cc/api/comic/chapter/info/<chapterId>` |

UA 用桌面 Chrome；`/static/gg.js` 是反爬探针（跳 `qiq15od.com:8005`），不要执行它。

### 页图是 AES-256-CBC 加密的 WebP

`https://tu.mhttu.cc/en_images/.../*.jpg` 直接下载得到的是密文（无图片魔数、字节均匀分布）。
解密规则来自 `https://manwauu.cc/static/mh/js/chapter.js`：

```
iv         = buffer[0..16]
ciphertext = buffer[16..]
key        = TextEncoder().encode(BaseUtil.AES_KEY).slice(0, 32)   // AES-256-CBC
plaintext  = AES-CBC-Decrypt(key, iv, ciphertext)                  // 得到 RIFF/WEBP
```

`AES_KEY` 在 `https://manwauu.cc/static/assets/js/base.js`：`0B6666A0-BB59-1381-B746-a0E4C9AC`。
站点在 `/api/md/img/u_<base64url>` 代理里用 WebCrypto 解密后再返回，客户端只看到明文 WebP。

三套 CDN 等价可互为备份（证书都有效，无 Referer 校验）：
`tu.mhttu.cc`、`tu.mwzu.cc`、`52.128.238.250:5367`、`38.246.114.12:8067`。

### 目录快照

```bash
node scripts/sync-manwa.mjs      # 152 页 × 100 条 → public/manwa.json（15,188 部，约 3 MB）
node scripts/build-search-shards.mjs   # 注入分片 + 生成 cjk.json
```

`/api/mw/catalog` 读快照并在边缘缓存一天，所以标签浏览不依赖上游可用性。
