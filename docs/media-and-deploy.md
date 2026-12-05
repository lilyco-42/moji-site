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
2. `deploy` job：仅当仓库 secrets 里有 `CLOUDFLARE_API_TOKEN` 时运行，**用仓库自带的 wrangler 4**
   执行 `npx --no-install wrangler pages deploy dist --project-name=moji --branch=main`。

> 为什么不用 `cloudflare/wrangler-action@v3`：它会在 runner 上 `npm i wrangler@3.90.0`，
> 而 wrangler 3 的 `peerOptional @cloudflare/workers-types@^4` 与本项目的 `^5.20261202.1` 冲突，
> 直接 `ERESOLVE` 失败。改成 `npm ci` + `npx --no-install` 就没有这层临时安装。

token 已在 2026-12-05 配好（`gh secret list -R lilyco-42/moji-site` 可见两个 secret），当前用的是 `moji-gh-actions-v2`（Pages Write + Pages Metadata Read + Account Settings Read，作用域仅 account `b34633d3c44c7b0d09ee26336a45ecd4`，无过期时间）。
重新创建的话：Cloudflare 控制台 → My Profile → API Tokens → Create Token，权限给
`Account · Cloudflare Pages · Edit` + `Account · Account Metadata · Read`，然后

```bash
gh secret set CLOUDFLARE_API_TOKEN -R lilyco-42/moji-site
gh secret set CLOUDFLARE_ACCOUNT_ID -R lilyco-42/moji-site --body b34633d3c44c7b0d09ee26336a45ecd4
```

也可以不经 Actions，用本机登录态直接发布 Actions 产物：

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

### 全量索引（真实库存约 17 万部）

`/api/cate` 的 `total` 恒为 15,189，它只暴露「目录推荐」那一批。真实库存在
`GET /api/comic/<id>` 上**按 id 连续可枚举**：id 从 1 到 173,494 都存在 200，
随机抽样命中率 99%。也就是说站内约 17 万部，目录接口只给了 1/11。
上游搜索能按标题精确召回这些非目录作品（随机抽 40 部，`exact_first` 39、`top20` 1、miss 0），
所以本地只需要「id + 标题 + 封面键」就能定位，详情仍回源。

```bash
node scripts/sync-manwa-full.mjs               # 全量探测（40 并发，约 30 req/s，60–80 分钟）
node scripts/sync-manwa-full.mjs --from /tmp/mwfull/all.jsonl   # 用已有探测结果离线生成
```

产出 `public/manwa-all.txt`，每行 `<id>\t<title>\t<coverKey>`：

- `coverKey = a..i` — 封面在九个已知月份目录之一（`20254`/`20255`/`202512`/`202601`…/`202608`）
- `coverKey = z<月>` — 月份不在这九个里，但仍是 `<月>/cover/<id>.jpg`
- `coverKey = !<后缀>` — 其它形态，直接存 `/en_images/` 之后的路径

封面 95% 形如 `<cdn>/en_images/<月>/cover/<id>.jpg`，`<id>` 与作品 id 相同，所以只存一个月份字符
就能还原地址（约 9 成命中），其余才存后缀。用纯文本一行一条而不是 JSON：17 万条 JSON 20 MB+，
Worker 里 `JSON.parse` 数百毫秒；纯文本按行切分是 O(n)，整份索引解析约 30 ms、常驻约 30 MB。

`functions/api/_lib/manwa-full.ts` 负责解析与封面还原（`parseMwFullIndex` / `mwFullCoverUrl`）；
`[[route]].ts` 里 `mwFullIndex()` 用 `memoOnce` 挂 30 分钟，`mwFullSearch()` 在其上打分
（与 `mwLocalSearch` 同一套规则，但多了「标题长度与查询相差 ≤4 才做字符多重集比较」这一层守卫——
同字异序必然等长，这个守卫把 17 万次比较砍掉 99%，整轮扫描从 280 ms 降到 20 ms）。

`/api/mw/catalog` 三档全部落在全量索引上（目录快照只在索引缺失时兜底）：

| 请求 | 数据源 | `scope` | 排序 |
| --- | --- | --- | --- |
| `?q=` | `mwFullSearch`（17.2 万部打分，前 200 条） | `all` | 贴合度 → 标题长度差 → id |
| `?q=&tag=` | 同上，再用标签倒排过滤 | `all` | 同上 |
| `?tag=` | `manwa-tags.txt` 倒排 id 列表 | `tag` | id 倒序（新作在前） |
| 无参 | 全量索引 | `all` | id 倒序（新作在前） |

标签倒排 `public/manwa-tags.txt`（13 个 UI 标签，283 KB）：一行一个标签，`<标签>\t<id,id,...>`，
id 升序。只有 UI 暴露的 13 个标签建倒排——13 个标签覆盖 54,255 部次归属，够了；
10,232 个上游标签若全建倒排要 7 MB，不值得。按 id 定位用二分（`mwFullPosition`），
不用再建一份 17 万条的 Map。

全量探测结果（2026-12-05，`DONE n=173494 hit=172721 in 5318s`）：`public/manwa-all.txt`
**172,721 部 / 13.91 MB**，`JSON.parse` 换成按行切分后解析 72 ms、常驻约 25 MB。
目录快照 15,188 部只是全量的 8.8%，剩下 15.7 万部长尾靠全量索引被搜到。

### 中文标题解析（为什么「灌篮高手」不会指到原画集）

漫蛙没有卷/话之外的元数据，标题常被汉化组改写（`[5t5汉化][Accel Art] 恶堕变形记-丽日御茶子（我的英雄学院）`），
所以中文解析不能只靠字符串包含。`/api/md/find` 的处理顺序：

1. `mwLocalSearch()` 先查本地 15,188 部快照（0 网络开销），再用上游 `mwSearch()` 补足，按 id 去重。
2. `mwScore()` 打分：全等 0 / 前缀 1 / 同字异序（`charOverlap ≥ 0.999`）1 / 包含 2 / `charOverlap ≥ 0.75` 3 /
   作者命中 4 / 其余 9。**`charOverlap` 用字符多重集而不是分词**，中文没有词边界，
   只有这样才认得出「欺妻复欺妻」→「欺妻复妻欺」。
3. `DERIVATIVE`（`原画集|画集|设定集|同人|汉化|番外|短篇|合集|总集篇|公式书|外传`）命中且查询本身
   不含这类词时 **+2 降权**；`likeMain()` 再要求标题等于查询、以查询开头、或不含 `[【(（` 且长度不超查询 +6。
   这一层是防「点进去是一本 H 同人本」。
4. 前 3 名**并行**探章节表，按「打分 → 章节数多 → 标题短」排序取第一个有章节的。
   正传通常几百话、画集只有 1 话，章节数是最可靠的"是不是正传"信号。
5. 全部候选被过滤掉时**继续走 Weeb Central**：`钢之炼金术师` → `Fullmetal Alchemist`、
   `我的英雄学院` → `My Hero Academia` 都是这么落到英文源的（`QUERY_ALIASES` 里有对应别名）。

实测 18 部中文热门作品全部可读（`/tmp/cjkread.py`），随机 60 部端到端抽样 60/60 通过、
合计 2,509 话 / 3,593 页，首图与末页均 200 `image/webp`。

### 速度与稳定性

| 手段 | 位置 | 作用 |
| --- | --- | --- |
| `withEdgeCache` | `/search` 120 s、`/trending` 300 s、`/mw/catalog` 300 s | 边缘命中直接返回，响应头带 `x-moji-cache: hit` |
| `memoOnce` / `memoGet` | `assetJson`、`mwSnapshot`、`dbDown` | isolate 内 L1，3 MB 快照只 `JSON.parse` 一次 |
| `dbDown` / `tripDb` | `/search`、`/trending` | D1 额度打满（code 7500）后熔断 60 s，直接走静态分片，不再白等 1.5 s |
| `fetchWithRetry` | `mwJson`、`wcFetch`、图片代理 | 8 s 硬超时 + 指数退避 350×2ⁿ，只重试 429/5xx |
| 主备 CDN | `/md/img` 漫蛙分支 | `tu.mhttu.cc` 失败自动换 `tu.mwzu.cc` |
| `Promise.all` | `/md/find`、`/md/chapter`、`/series/:id` | 章节表与详情/页图并行，省一个 RTT |
| 预取下一话 | `src/MangaReader.tsx` | `requestIdleCallback` 里拉下一话页表并预热前三张图 |

实测（`https://moji.lilyco42.top`）：`/api/md/find` 0.25–0.37 s、`/api/md/chapter` 0.32 s、
`/api/series/mw-*` 0.27–0.31 s、`/api/search` 缓存后 0.24–0.31 s（改造前冷路径 0.42–17.96 s）。

所有阈值集中在 `functions/api/_lib/config.ts`，不要在业务代码里写魔法数字。
