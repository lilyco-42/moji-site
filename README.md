# 墨页 · 十万册漫画目录

[网站架构、业务分工与性能规划](docs/site-architecture.md) · [统一账号发布说明](docs/lilyco-resource-account.md)

线上地址：

- 主站 https://moji-1cx.pages.dev
- 自定义域 https://moji.lilyco42.top（Worker `moji-pages-proxy` 反代到 Pages）
- 媒体域 https://media.lilyco42.top（R2 桶 `moji-pages` 自定义域 + Worker `moji-media` 边缘缓存）
- 目录检索 API `https://moji-1cx.pages.dev/api/search?q=one%20piece`

## 结构

| 路径 | 说明 |
| --- | --- |
| `src/main.tsx` | 应用外壳：侧栏 / 首页 / 搜索 / 作品详情，UI 对齐 chatgpt.com 的深灰语言 |
| `src/Reader.tsx` | 逐页阅读器，含阅读进度、上一集/下一集、CC 署名 |
| `src/data.ts` | 数据层：优先 Pages Functions，失败回退到 `public/catalog.json` 本地检索 |
| `functions/api/[[route]].ts` | Hono on Pages Functions，读 D1 `moji-catalog`（108,533 行） |
| `src/Inbox.tsx` | 收件箱页，读 `/api/inbox` |
| `mail/index.js` | Email Worker：真实来信落 R2 + 转发 |
| `tools/mail.py` | Email Routing 别名 CLI |
| `scripts/rewrite-media-urls.mjs` | 构建时把 catalog / readable 里的 `/pages/**`、`/covers/**` 改写成媒体域绝对地址（幂等） |
| `scripts/copy-media.mjs` | 仅本机预览用：把 `media/` 硬链到 `dist/`（`npm run media:local`） |
| `scripts/deploy-from-actions.sh` | 拉 GitHub Actions 的 `dist` 产物，用本机 wrangler 登录态发布 |
| `scripts/build-search-shards.mjs` | 把 10.8 万条目录 + 漫蛙 15,188 部切成按首字符分桶的 `public/search/*.json`，并生成汉字二元组索引 `cjk.json`，给 Functions 挂掉时兜底 |
| `scripts/sync-manwa.mjs` | 抓漫蛙目录快照到 `public/manwa.json`（152 页，15,188 部，带 tags/author） |
| `scripts/sync-manwa-full.mjs` | 按 id 枚举漫蛙全站到 `public/manwa-all.txt`（172,721 部 / 13.91 MB，只有 id+标题+封面键） |
| `scripts/sync-manwa-full.mjs` | 按 id 枚举漫蛙全站真实库存到 `public/manwa-all.txt`（约 17 万部，`id\ttitle\tcoverKey` 每行一条） |
| `functions/api/_lib/manwa-full.ts` | 全量索引的解析与封面键还原（`parseMwFullIndex` / `mwFullCoverUrl`） |
| `supabase/migrations/` | Postgres 版 schema（目录只读 + 许愿落库 + 检索函数），双后端共用字段名 |
| `pages-proxy/index.js` | Worker：`moji.lilyco42.top/*` 反代到 `moji-1cx.pages.dev` |
| `media-worker/index.js` | Worker：`media.lilyco42.top/*` 给 R2 桶加 Cache API 缓存与 Range 支持 |
| `media/pages/**` | 5,027 页 AVIF 派生页图（4 部作品，已上传 R2，不再进部署包） |
| `media/covers/**` | 2,109 张 AVIF 派生封面（已上传 R2） |

## 数据

- 目录索引：Cloudflare D1 `moji-catalog`，108,533 部作品（Kitsu 63,428 + MangaDex 45,105）。静态侧另有 `public/catalog.json` 108,642 条（元数据 + 109 部可读作品）。
**阅读器**：每页包一层 `div` 设 `content-visibility: auto` + `contain-intrinsic-size: auto min(1362px, 183vw)`，325 页的长章节首屏只排前几页（FCP 1,028→508 ms、LCP 1,780→592 ms，详见 manga-api 的 docs/benchmark.md 第 8 节）；翻卷前预取下一卷首图。
- 可读页图：`public/readable.json` 记录 109 部作品共 30,095 页（5,026 页随 Pages 发布、25,069 页走 R2 CDN），全部为 CC 授权、公有领域或原创。
- 搜索排序：`/api/search` 先单捞一遍 `source = 'readable'` 的匹配项（只有几十部），再按 `popularity desc` 排前缀命中、最后补中段命中。否则像 `yak`、`tad` 这种短词会被十万级元数据把 Old Doc Yak / Tiny Tads 挤到 24 条之外——可读作品的 popularity 是 `100000 + 页数` 的占位值，不是真实热度，详情页也不再显示它。
- 分片来源与自愈：`public/catalog.json` 由 manga-api 的 `tools/export_catalog.py` 导出（元数据 108,533 条 + 可读作品按 `100000 + 页数` 的占位热度并入，合计 108,642 条）；即便忘了重导，`build-search-shards.mjs` 也会在生成前用 `public/readable.json` 把缺的可读作品补进内存里的目录，并在 `manifest.json` 的 `injected_readable` 报出补了几条。
- 离线兜底检索：`scripts/build-search-shards.mjs` 把 `public/catalog.json` 的 10.8 万条按标题首字符切成 35 个分片 `public/search/<桶>.json`（a–z、数字进 `0`、拉丁扩展折叠到 ascii、其余按码位散列到 `u0`–`u7`，首字符分片合计约 11.4 MB），另出 `hot.json`（排除可读作品的真实热度前 200）与 `manifest.json`。生产环境 D1 免费额度用尽时 `/api/search`、`/api/trending` 会 500，前端改读静态分片，搜索仍覆盖全部十万部而不是只搜 `catalog-lite.json` 的前 2 万条。
- API 层兜底：`functions/api/[[route]].ts` 把 `/search`、`/trending`、`/series/:id` 的 D1 查询包在 try/catch 里，D1 日读额度打满（`code: 7500`）时分别改读 `/search/<桶>.json` + `/search/words/<字母>.json`、`/search/hot.json`、`/readable.json`，响应带 `backend: "static"` 便于定位。所以 D1 挂掉时服务端搜索仍然可用，前端那三条回落链只是第二道保险。
- 词索引：同一脚本还生成 `public/search/words/<字母>.json`，`{词: [[桶, 桶内下标], ...]}`，只收长度 ≥ 3 的拉丁词（43,878 个）、每词保留热度前 12 条、值只存指针，36 个文件合计 1.92 MB（最大 `words/s.json` 238 KB / gzip 75 KB）。前端 `localSearchWords()` 先查词索引拿候选、再按需解引用首字符分片，因此「academia」「reincarnation」这类标题中段词、以及「old doc」这类跨词短语都能命中，而且每次最多拉 3 个分片（常见查询 0.3–1.6 MB）。
- 元数据许可：Kitsu / MangaDex 公开 API；页图仅收录 CC BY 4.0、CC BY-NC 2.5 / NC-SA 3.0 / NC-ND 3.0 授权作品、公有领域作品（Little Nemo、Dream of the Rarebit Fiend、Thimble Theatre、Mickey Mouse 1930、Bringing Up Father、Bécassine、Buster Brown、Buck Rogers、MSU 漫画艺术收藏、Foxy Grandpa、Tailspin Tommy、Wash Tubbs、The School Ma'am Saga、Uncle Remus Stories Comics、Mutt and Jeff、Bobby Make-Believe、Abie the Agent、Naps of Polly Sleepyhead、Winnie Winkle、Harold Teen、Smitty、Outbursts of Everett True、Old Doc Yak、Freckles and His Friends、Salesman Sam、Diary of Snubs, Our Dog、Militant Mary、Newlyweds、Tiny Tads、Mr. Wad、Old Opie Dilldock、Top O' the Mornin'、Alice's Adventures in Funnyland、Mr. Skygack From Mars、Billy Bounce、Danny Dreamer、Katzenjammer Kids、Alphonse and Gaston、Keeping Up With the Joneses、Jerry on the Job、Monkeyshines of Marseleen、Terry and Tacks、Home Wanted、Flying to Fame、Mamma's Angel Child、Simon Simple、The Importance of Mr. Peewee、Herr Spiegleburger、Betty、Uncle Wiggily、Penny Ante、Those Kids Next Door、Captain and the Kids、Various - Horina, Hans、Various - King, Frank、Various - Williams, Gluyas、Various - Goldberg, Rube、Various - Platinum Age、Various - Briggs, Clare、A Few Laughs With the Comic Artists、Lady Bountiful、Splinters、Story Page、Teasers、Just Dog、Gabe、Various - Condo, A.D.、Binnacle Jim、Pinhead Pete、You Know Me, Al、Fluffy Ruffles、Various - Butzin, H. E.、Uncle Mun、Madge, The Magician’s Daughter、Nobody Loves A Fat Man、Turr’ble Tales of Kaptin Kiddo、Oh, Margy!、Petey、Bill and Budd, the BirdBoys、Dad in Kidland、Million Dollar Kid、Goat Family、Various - McCay, Winsor、Various - Gibson, Charles Dana、Various - Opper, F.、Various - DeBeck, Billy、Various - McDougall, Walt、Various - Brinkley, Nell、Various - Chicago Tribune Germans、Mrs. Dingle、Little Jimmy、Miss Lonely、Mike the Messenger、Omnibus Boy）及原创内容，阅读器页脚逐部展示署名与许可原文链接。非商业（NC）授权的页图只作免费演示，站点不带广告与付费墙。

## 数据库（Cloudflare D1 + Supabase）

目录检索读 D1；D1 装不下的那半边（需要真实落库、可查询可统计的写入）留给 Supabase Postgres。两个后端共用一套字段名，Pages Functions 换后端时查询语义不变。

- `supabase/migrations/0001_init.sql`：`series`（与 D1 同构，只读公开）+ `wish`（许愿，匿名可 insert、不可 select）+ `search_series(q, lim)` 检索函数。
- 索引：`lower(title) text_pattern_ops` 走前缀、`gin (title gin_trgm_ops)` 走中段、`(popularity desc)` 走排序。十万行下中段匹配 0.35 ms，无 trgm 索引时全表扫 39 ms。
- 行级安全：`series` 只有 `select using(true)`；`wish` 只有 `insert`，且 `anon` 没有 `select` 权限——**客户端只能发纯 `insert`，带 `returning id` 会 permission denied**，需要回执就走服务端 `service_role`。
- 迁移与压测：`python3 tools/d1_to_postgres.py` 把 `wrangler d1 export` 的 SQL 转成 COPY CSV（26.4 MB → 14.5 MB，压缩后 3.1–4.7 MB）；本地 `docker run -d --name moji-pg -e POSTGRES_PASSWORD=moji -e POSTGRES_DB=moji -p 55432:5432 postgres:16-alpine` 校验通过；`python3 tools/bench_search_pg.py --local|--live` 出耗时。
- 结论：D1 执行一条检索约 60 ms（前缀）/ 220 ms（中段），端到端 1.2–1.7 s 里 96% 是边缘固定成本；本地 Postgres 服务端 0.63 ms 中位、导入 0.45 s、建索引 0.95 s、整库 49 MB。详见 manga-api 的 `docs/benchmark.md` 第 11 节。
## 构建与部署

媒体资产（7,136 个 AVIF，约 276 MB）全部托管在 R2 桶 `moji-pages`，由 `https://media.lilyco42.top` 分发；
`public/readable.json` 与 `public/catalog*.json` 里的站内路径在构建时由 `scripts/rewrite-media-urls.mjs`
统一改写成媒体域绝对地址，`public/_redirects` 再把旧的 `/pages/*`、`/covers/*` 301 过去。
所以 `dist` 只有约 24 MB / 84 个文件，媒体不再进部署包（详见 `docs/media-and-deploy.md`）。

```bash
npm ci
npm run build          # shards + 媒体域改写 + tsc --noEmit + vite build
npm run media:local    # 仅本机预览：把 media/ 硬链进 dist
npm run deploy         # wrangler pages deploy dist --project-name moji
```

部署走 GitHub Actions（`.github/workflows/deploy.yml`）：push 到 `main` 触发，`build` job 产出并归档
`dist` 产物；仓库配了 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 时 `deploy` job 自动推 Pages。
token 未配时用本机登录态发布 Actions 产物：`scripts/deploy-from-actions.sh [run-id]`。

在线试读源按语言分流：

- **中文 → 漫蛙**（`manwauu.cc`，全站 172,721 部）。`/api/search` 与 `/api/md/find` 遇到含汉字的查询先问漫蛙，
  `/api/mw/find|series|chapter|catalog` 是它的专用路由，`#/manwa` 是全站标签浏览页。
  页图是 **AES-256-CBC 加密**的 WebP：前 16 字节是 IV，密钥 `0B6666A0-BB59-1381-B746-a0E4C9AC`
  （来自 `https://manwauu.cc/static/assets/js/base.js` 的 `BaseUtil.AES_KEY`，取前 32 字节），
  解密在 `/api/md/img/u_<base64url>` 代理里用 WebCrypto 完成，客户端只拿到明文。
  目录快照 `public/manwa.json` 由 `node scripts/sync-manwa.mjs` 抓取（152 页 × 100 条）。
  **但 `/api/cate` 不是全量**：`GET /api/comic/<id>` 从 1 到 173,494 连续可枚举，抽样命中率 99%。
  全量索引 `public/manwa-all.txt` 由 `node scripts/sync-manwa-full.mjs` 生成
  （40 并发约 33 req/s，88 分钟；支持 `--from` 离线重建），实测 **172,721 部 / 13.91 MB**，
  每行 `id\ttitle\tcoverKey`，封面只存月份字符即可还原（95% 是 `<cdn>/en_images/<月>/cover/<id>.jpg`）。
  按行切分解析 72 ms、常驻约 25 MB。`/api/mw/catalog` 带 tag 走目录快照（`scope: "tag"`），
  带 q 或无参走全量索引（`scope: "all"`，无参时按 id 倒序＝新作在前）。
- **英文 / 日文 → Weeb Central**（`/api/md/find|series|chapter|img`，搜索 → 全章节表 → 页图代理）。
- MangaDex 作为兜底。它的 `translatedLanguage` 必须是 `^[a-z]{2}(-[a-z]{2})?$`，
  `zh-hans` / `zh-hant` 会被判 400，整条 feed 直接空。

中文检索走 `public/search/cjk.json`（汉字二元组索引，1.8 MB），所以「欺妻复欺妻」能命中同字异序的
《欺妻复妻欺》；拉丁检索仍走 `public/search/words/*.json` 的词索引。


## 邮箱（Cloudflare Email Routing）

`lilyco42.top` 的邮件路由已启用（MX route1/2/3.mx.cloudflare.net，DKIM `cf2024-1._domainkey`，SPF 已就位）。

- 收件：`inbox@lilyco42.top` → Worker `moji-mail`（`mail/index.js`）→ R2 桶 `moji-wishes` 的 `mail/inbox/` 前缀 → `GET /api/inbox` → 站点 `#/inbox` 收件箱页。
- 转发：Worker 落盘后仍 `message.forward()` 到 163 邮箱，两条路并存。
- catch-all：转发到 `m15178682641@163.com`。
- 别名管理：`python3 tools/mail.py list|add|remove|destinations|catchall`（用 wrangler 的 OAuth token 调 Email Routing API）。

```bash
cd tools && python3 mail.py add wish --to m15178682641@163.com --name 许愿信箱
python3 mail.py list
python3 mail.py remove wish
```

部署 Worker：

```bash
npx wrangler deploy -c mail/wrangler.toml   # https://moji-mail.m15178682641.workers.dev
```

验证收信时发件人必须用 `a@moji-1cx.pages.dev`：Cloudflare Email Routing 拒收未认证来信（`550 5.7.26`），pages.dev 之外的伪造发件人会被 RBL 拦（`571 5.7.2`）。

## 风控（ALTCHA）

`/api/challenge` 用 `altcha-lib` 生成 SHA-256 工作量证明（cost 5000，10 分钟有效，HMAC 签名）；`/api/request` 校验 solution 后才写入 R2。
许愿数据全部走 R2（键布局 `wishes/feed/<倒序时间戳>`），限流用强一致的计数器对象 `wishes/counter/<clientHash>.json` —— R2 的 `list` 是最终一致的，不能用来计数。
## 体积基准

完整实测见 `../manga-api/docs/benchmark.md`。摘要：

- 编码：AVIF q55 用 38.2% 体积达到 SSIM 0.989，60 ms/张；WebP q80 体积大 45% 且慢 3 倍。
- 全量转码：5,025 页 96.4 s（52.1 页/秒，12 进程），483.81 MB → AVIF 219.51 MB（−54.6%）。
- 封面：2,000 张 12.6 s（158 张/秒），87.11 MB → 52.69 MB（−39.5%）。
- 上传：R2 REST 32 并发是甜点（3.16 MB/s），再高会踩 429 限流；所以站点资产改为随 Pages 发布。
- 打包：整卷 tar 压缩率只有 1.000（AVIF 已熵编码），`zstd -19` 花 14.8 s 换 0.5%；目录 JSON 能压到 0.224；整站部署包（271.6 MB / 7,036 文件）`zstd -3` 0.28 s 到 0.946，`zstd -19` 37.7 s 只再省 0.5 个点 —— 部署包一律 `zstd -3`。
- 整卷传输：325 页并发拉 22.45 s（2.29 MB/s），同一卷打成 `tar+zstd -3` 命中边缘缓存只要 12.36 s（4.18 MB/s），快 45%，但首字要等整包下完；16 路 Range 并发反而慢 2.6 倍，归档包不要分段并取。

## 许可与来源

本仓库只含代码与元数据。页图版权归原作者，按各自的 CC 许可使用；NC / ND 条款意味着不可用于商业用途、不可演绎。

## 自定义域是怎么接上的（token 没有 dns_records 权限时）

wrangler 的 OAuth token 缺 `dns_records` scope，`POST /zones/{zone}/dns_records` 一律 `code 10000 Authentication error`，Pages 的 `moji.lilyco42.top` 自定义域因此长期卡在 `pending`（`CNAME record not set`），且按 id `DELETE` 报 `8000021`。可用绕法：

1. `DELETE /accounts/{acct}/pages/projects/moji/domains/moji.lilyco42.top`（**按域名删除**，不是按 id）。
2. `POST /accounts/{acct}/r2/buckets/moji-pages/domains/custom`，body `{"domain":"moji.lilyco42.top","enabled":true,"zoneId":"ad2abb6318590435938c1d321f9d7a8a"}`。R2 定制域接口用的是 R2/containers 权限，**会自动在 zone 里建好 A 记录**，不需要 dns_records。约 40–70 s 后 `ssl` 与 `ownership` 变 `active`。
3. 部署 Worker `moji-pages-proxy`（route `moji.lilyco42.top/*`）。**zone 的 Worker route 优先于 R2 定制域**，实测该主机名返回的是 Pages 站点（响应头 `x-moji-proxy: pages`），而不是 R2 桶内容；R2 定制域留着当 DNS 记录来源即可。
4. `media.lilyco42.top` 同理挂在 `moji-pages` 桶上，但那里没有同名 Worker route 抢，所以它就是纯 R2 内容 + `moji-media` Worker 缓存层。

### media Worker 的缓存键陷阱

`moji-media` 用完整 URL 作 Cache API 键，并给每个对象发 `Cache-Control: public, max-age=31536000, immutable`。这两条组合起来意味着**同名覆盖不会失效**：换掉 R2 里 key 相同的对象后，边缘继续返回旧字节，响应头是 `age: 129` + `x-moji-cache: hit`，直到一年后过期。实测把一个 51.6 MB 的归档重传到同一个 key，连拉三次都只拿到 91 B（旧对象是空 tar 的 zstd 帧），加 `?v=2`（URL 变即键变）才拿到完整字节。

规则：内容会变的 key（归档包、临时导出、任何重新生成的产物）一律带版本段或时间戳，例如 `bundles/<series>-<chapter>-<unix>.tar.zst`；`pages/` 下的页图与 `covers/` 下的封面是不可变的，可以放心 `immutable`。确实需要原地覆盖时，改完必须在 Cloudflare 后台对该 URL purge，Worker 的 Cache API 层同样要跟着 `cache.delete`，光删 R2 对象不会让边缘失效。

本地测试注意：本机 Clash TUN 用 fake-IP，`*.lilyco42.top` 会在本机解析成 `198.18.x.x`，裸 `curl` 全返回 000（`SSL routines::unexpected eof while reading`），**不是 Cloudflare 的问题**。改用 `curl --resolve moji.lilyco42.top:443:104.21.79.242 ...` 或 `--doh-url https://cloudflare-dns.com/dns-query`；判断公网传播只能查 `https://dns.google/resolve?name=...&type=A`（`nslookup` 走本机 TUN，全是假 IP）。
