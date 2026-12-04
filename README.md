# 墨页 · 十万册漫画目录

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
| `scripts/copy-media.mjs` | 把 `media/` 硬链到 `dist/`，让派生 AVIF 直接随 Pages 发布 |
| `pages-proxy/index.js` | Worker：`moji.lilyco42.top/*` 反代到 `moji-1cx.pages.dev` |
| `media-worker/index.js` | Worker：`media.lilyco42.top/*` 给 R2 桶加 Cache API 缓存与 Range 支持 |
| `media/pages/**` | 5,027 页 AVIF 派生页图（4 部作品，随 Pages 发布） |
| `media/covers/**` | 2,000 张 AVIF 派生封面 |

## 数据

- 目录索引：Cloudflare D1 `moji-catalog`，108,533 部作品（Kitsu 63,428 + MangaDex 45,105）。
**阅读器**：每页包一层 `div` 设 `content-visibility: auto` + `contain-intrinsic-size: auto min(1362px, 183vw)`，325 页的长章节首屏只排前几页（FCP 1,028→508 ms、LCP 1,780→592 ms，详见 manga-api 的 docs/benchmark.md 第 8 节）；翻卷前预取下一卷首图。
- 可读页图：`public/readable.json` 记录 29 部作品共 21,818 页（5,026 页随 Pages 发布、16,792 页走 R2 CDN），全部为 CC 授权、公有领域或原创。
- 元数据许可：Kitsu / MangaDex 公开 API；页图仅收录 CC BY 4.0、CC BY-NC 2.5 / NC-SA 3.0 / NC-ND 3.0 授权作品、公有领域作品（Little Nemo、Dream of the Rarebit Fiend、Thimble Theatre、Mickey Mouse 1930、Bringing Up Father、Bécassine、Buster Brown、Buck Rogers、MSU 漫画艺术收藏、Foxy Grandpa、Tailspin Tommy、Wash Tubbs、The School Ma'am Saga、Uncle Remus Stories Comics）及原创内容，阅读器页脚逐部展示署名与许可原文链接。非商业（NC）授权的页图只作免费演示，站点不带广告与付费墙。

## 构建与部署

```bash
npm install
npm run build        # tsc --noEmit && vite build && node scripts/copy-media.mjs
npm run deploy       # wrangler pages deploy dist --project-name moji
```

`npm run build` 会把 `media/` 的 7,025 个文件硬链进 `dist/`（0 额外磁盘），因此 `dist` 约 283 MB。

另外 16,792 页（Skin Horse 5,253、Rice Boy 440、Order of Tales 744、Vattu 1,280、3rd Voice 992、Gaia 947、Jesus and Mo 1,336、Bound by Law? 72、Theft! 486、Little Nemo 420、Dream of the Rarebit Fiend 820、Thimble Theatre 2,075、Mickey Mouse 1930 153、Bringing Up Father 252、Bécassine 761、Buster Brown 84、Buck Rogers 72、MSU 漫画艺术收藏 118、Foxy Grandpa 51、Tailspin Tommy 36、Wash Tubbs 88、The School Ma'am Saga 171、Uncle Remus 29、Charlie Chaplin’s Comic Capers 54、All the Funny Folks 58）体积 1,550 MB，不进部署包，放在 Cloudflare R2 桶 `moji-pages`，由自定义域 `https://media.lilyco42.top/pages/...` 分发（前面是 Worker `moji-media`，命中边缘缓存时返回 `cf-cache-status: HIT` + `x-moji-cache: hit`，支持 Range 与 206 分段）；
`public/readable.json` 里这些页的 URL 是绝对 CDN 地址，上传用 `manga-api/tools/upload_r2_sync.py`（list-then-fill + 429 退避）。
生成：`python3 tools/export_readable.py --out site-data/readable.json --cdn-series skin-horse,rice-boy,order-of-tales,vattu,3rd-voice,gaia,jesus-and-mo,bound-by-law,theft,little-nemo,dream-of-the-rarebit-fiend,popeye,mickey-mouse,bringing-up-father,becassine,buster-brown,buck-rogers,msu-comic-art,foxy-grandpa,tailspin-tommy,wash-tubbs,school-maam,uncle-remus,charlie-chaplin,funny-folks`（CDN 基址常量 `CDN` 已是 `https://media.lilyco42.top`）。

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

## 许可与来源

本仓库只含代码与元数据。页图版权归原作者，按各自的 CC 许可使用；NC / ND 条款意味着不可用于商业用途、不可演绎。

## 自定义域是怎么接上的（token 没有 dns_records 权限时）

wrangler 的 OAuth token 缺 `dns_records` scope，`POST /zones/{zone}/dns_records` 一律 `code 10000 Authentication error`，Pages 的 `moji.lilyco42.top` 自定义域因此长期卡在 `pending`（`CNAME record not set`），且按 id `DELETE` 报 `8000021`。可用绕法：

1. `DELETE /accounts/{acct}/pages/projects/moji/domains/moji.lilyco42.top`（**按域名删除**，不是按 id）。
2. `POST /accounts/{acct}/r2/buckets/moji-pages/domains/custom`，body `{"domain":"moji.lilyco42.top","enabled":true,"zoneId":"ad2abb6318590435938c1d321f9d7a8a"}`。R2 定制域接口用的是 R2/containers 权限，**会自动在 zone 里建好 A 记录**，不需要 dns_records。约 40–70 s 后 `ssl` 与 `ownership` 变 `active`。
3. 部署 Worker `moji-pages-proxy`（route `moji.lilyco42.top/*`）。**zone 的 Worker route 优先于 R2 定制域**，实测该主机名返回的是 Pages 站点（响应头 `x-moji-proxy: pages`），而不是 R2 桶内容；R2 定制域留着当 DNS 记录来源即可。
4. `media.lilyco42.top` 同理挂在 `moji-pages` 桶上，但那里没有同名 Worker route 抢，所以它就是纯 R2 内容 + `moji-media` Worker 缓存层。

本地测试注意：本机 Clash TUN 用 fake-IP，`*.lilyco42.top` 会在本机解析成 `198.18.x.x`，裸 `curl` 全返回 000（`SSL routines::unexpected eof while reading`），**不是 Cloudflare 的问题**。改用 `curl --resolve moji.lilyco42.top:443:104.21.79.242 ...` 或 `--doh-url https://cloudflare-dns.com/dns-query`；判断公网传播只能查 `https://dns.google/resolve?name=...&type=A`（`nslookup` 走本机 TUN，全是假 IP）。
