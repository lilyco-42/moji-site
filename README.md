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
| `scripts/build-search-shards.mjs` | 把 10.8 万条目录切成按首字符分桶的 `public/search/*.json`，给 Functions 挂掉时兜底；顺手把 `readable.json` 里新加入的可读作品补进分片 |
| `supabase/migrations/` | Postgres 版 schema（目录只读 + 许愿落库 + 检索函数），双后端共用字段名 |
| `pages-proxy/index.js` | Worker：`moji.lilyco42.top/*` 反代到 `moji-1cx.pages.dev` |
| `media-worker/index.js` | Worker：`media.lilyco42.top/*` 给 R2 桶加 Cache API 缓存与 Range 支持 |
| `media/pages/**` | 5,027 页 AVIF 派生页图（4 部作品，随 Pages 发布） |
| `media/covers/**` | 2,000 张 AVIF 派生封面 |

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

```bash
npm install
npm run build        # build-search-shards + tsc --noEmit + vite build + copy-media
npm run deploy       # wrangler pages deploy dist --project-name moji
```

`npm run build` 会把 `media/` 的 7,025 个文件硬链进 `dist/`（0 额外磁盘），因此 `dist` 约 283 MB。

另外 25,069 页（Skin Horse 5253、Rice Boy 440、Order of Tales 744、Vattu 1280、3rd Voice 992、Gaia 947、Jesus and Mo 1336、Bound by Law? 72、Theft! A History of Music 486、Little Nemo in Slumberland 420、Dream of the Rarebit Fiend 820、Thimble Theatre（大力水手）1919–1930 2075、Mickey Mouse 1930（Gottfredson 日报连环画） 153、Bringing Up Father（1919–1924 精装合集） 252、Bécassine（1919–1939 精装相册） 761、Buster Brown（1904–1910 原版合集） 84、Buck Rogers 2430 A.D.（1930–1931 周日版） 72、MSU 漫画艺术收藏（1906–1922 精装连环画） 118、Foxy Grandpa（1902–1908 精装翻翻书与连环画） 51、Tailspin Tommy（1938–1939 周日版） 36、Wash Tubbs（1943–1944 日报三格） 88、The School Ma'am Saga and Other Cowboy Classics（1923–1926 Out Our Way 选辑） 171、Uncle Remus Stories Comics（1908 周日版） 29、Charlie Chaplin’s Comic Capers（1917 整版彩印连环画） 54、All the Funny Folks（1926 报纸漫画角色合集） 58、Mutt and Jeff（1908–1910 日报） 146、Bobby Make-Believe（1915–1917 周日版） 151、Abie the Agent（1914–1921 周日版） 141、Naps of Polly Sleepyhead（1906–1907 周日版） 65、Winnie Winkle the Breadwinner（1925–1934 日报） 62、Harold Teen（1924–1934 日报） 64、Outbursts of Everett True（1905–1909 日报） 494、Old Doc Yak（1912–1917 周日版） 467、Freckles and His Friends（1919–1929 日报） 356、Salesman Sam（1924–1930 周日版） 284、Diary of Snubs, Our Dog（1923–1927 日报） 268、Militant Mary（1323–1928 日报） 271、Newlyweds（1907–1913 日报） 145、Tiny Tads（1907–1910 周日版） 138、Mr. Wad（1911–1922 周日版） 151、Smitty（1933–1938 日报） 429、Old Opie Dilldock（1907–1909 日报） 127、Top O' the Mornin'（1904–1906 周日版） 121、Alice's Adventures in Funnyland（1901–1905 周日版） 150、Mr. Skygack From Mars（1907–1913 日报） 110、Billy Bounce（1901–1909 周日版） 108、Danny Dreamer（1907–1912 周日版） 115、Katzenjammer Kids（1901–1920 周日版） 79、Alphonse and Gaston（1902–1903 周日版） 56、Keeping Up With the Joneses（1913–1915 周日版） 55、Jerry on the Job（1916–1929 日报） 66、Monkeyshines of Marseleen（1907–1914 周日版） 117、Terry and Tacks（1916–1918 周日版） 113、Home Wanted（1913–1914 日报） 97、Flying to Fame（1928 日报） 89、Mamma's Angel Child（1908–1909 周日版） 81、Simon Simple（1904–1906 周日版） 81、The Importance of Mr. Peewee（1903–1904 周日版） 75、Herr Spiegleburger（1903–1906 周日版） 71、Betty（1919–1922 周日版） 70、Uncle Wiggily（1919–1925 周日版） 64、Penny Ante（1916–1917 日报） 64、Those Kids Next Door（1912–1913 周日版） 64、Captain and the Kids（1914–1928 周日版） 59、Various - Horina, Hans（1906–1908 周日版） 187、Various - King, Frank（1909–1917 周日版） 186、Various - Williams, Gluyas（1915–1925 周日版） 183、Various - Goldberg, Rube（1915–1930 周日版） 140、Various - Platinum Age（1898–1905 漫画增刊） 129、Various - Briggs, Clare（1907–1919 周日版） 119、A Few Laughs With the Comic Artists（1903–1908 杂烩页） 104、Lady Bountiful（1902–1904 周日版） 62、Splinters（1911–1912 周日版） 59、Story Page（1905–1909 周日版） 59、Teasers（1904–1906 周日版） 58、Just Dog（1922–1924 日报） 58、Gabe（1911–1912 周日版） 59、Various - Condo, A.D.（1905–1910 日报） 59、Binnacle Jim（1904–1905 日报） 56、Pinhead Pete（1914 日报） 56、You Know Me, Al（1922–1923 日报） 56、Fluffy Ruffles（1907–1909 周日版） 55、Various - Butzin, H. E.（1908–1909 周日版） 55、Uncle Mun（1910–1911 周日版） 55、Madge, The Magician's Daughter（1906–1907 周日版） 52、Nobody Loves A Fat Man（1909 日报） 52、Turr'ble Tales of Kaptin Kiddo（1910–1911 周日版） 52、Oh, Margy!（1925 周日版） 51、Petey（1916–1922 日报） 51、Bill and Budd, the BirdBoys（1909–1910 周日版） 50、Dad in Kidland（1911–1912 周日版） 50、Million Dollar Kid（1907–1908 周日版） 50、Goat Family（1905–1906 周日版） 48、Various - McCay, Winsor（1905–1921 作品集） 43、Various - Gibson, Charles Dana（1898–1918 作品集） 23、Various - Opper, F.（1900–1910 作品集） 29、Various - DeBeck, Billy（1906–1918 作品集） 18、Various - McDougall, Walt（1900–1910 作品集） 35、Various - Brinkley, Nell（1908–1912 作品集） 35、Various - Chicago Tribune Germans（1900 年代德语版） 45、Mrs. Dingle（1907–1908 日报） 35、Little Jimmy（1903–1931 周日版） 41、Miss Lonely（1908 日报） 15、Mike the Messenger（1915–1917 日报） 23、Omnibus Boy（1908–1909 周日版） 20）体积 2,906 MB，不进部署包，放在 Cloudflare R2 桶 `moji-pages`，由自定义域 `https://media.lilyco42.top/pages/...` 分发（前面是 Worker `moji-media`，命中边缘缓存时返回 `cf-cache-status: HIT` + `x-moji-cache: hit`，支持 Range 与 206 分段）；
`public/readable.json` 里这些页的 URL 是绝对 CDN 地址，上传用 `manga-api/tools/upload_r2_sync.py`（list-then-fill + 429 退避）。
生成：`python3 tools/export_readable.py --out site-data/readable.json --cdn-series skin-horse,rice-boy,order-of-tales,vattu,3rd-voice,gaia,jesus-and-mo,bound-by-law,theft,little-nemo,dream-of-the-rarebit-fiend,popeye,mickey-mouse,bringing-up-father,becassine,buster-brown,buck-rogers,msu-comic-art,foxy-grandpa,tailspin-tommy,wash-tubbs,school-maam,uncle-remus,charlie-chaplin,funny-folks,mutt-and-jeff,bobby-make-believe,abie-the-agent,naps-of-polly-sleepyhead,winnie-winkle,harold-teen,outbursts-of-everett-true,old-doc-yak,freckles-and-his-friends,salesman-sam,diary-of-snubs,militant-mary,newlyweds,tiny-tads,mr-wad,smitty,old-opie-dilldock,top-o-the-mornin,alices-adventures-in-funnyland,mr-skygack-from-mars,billy-bounce,danny-dreamer,katzenjammer-kids,alphonse-and-gaston,keeping-up-with-the-joneses,jerry-on-the-job,monkeyshines-of-marseleen,terry-and-tacks,home-wanted,flying-to-fame,mammas-angel-child,simon-simple,importance-of-mr-peewee,herr-spiegleburger,betty,uncle-wiggily,penny-ante,those-kids-next-door,captain-and-the-kids,various-horina,various-king-frank,various-williams-gluyas,various-goldberg-rube,various-platinum-age,various-briggs-clare,a-few-laughs,lady-bountiful,splinters,story-page,teasers,just-dog,gabe,various-condo,binnacle-jim,pinhead-pete,you-know-me-al,fluffy-ruffles,h-e-butzin,uncle-mun,madge-the-magicians-daughter,nobody-loves-a-fat-man,turrble-tales-of-kaptin-kiddo,oh-margy,petey,bill-and-budd,dad-in-kidland,million-dollar-kid,goat-family,various-mccay,various-gibson,various-opper,various-debeck,various-mcdougall,various-brinkley,various-chicago-tribune-germans,mrs-dingle,little-jimmy,miss-lonely,mike-the-messenger,omnibus-boy`（CDN 基址常量 `CDN` 已是 `https://media.lilyco42.top`）。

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
