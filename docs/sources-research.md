# 素材来源调研：漫画蛙 / lyco / 拷贝漫画，以及实际采用的免费来源

调研时间 2026-12-04，全部为本机实测（本机走 Clash TUN fake-IP，`*.lilyco42.top` 与部分境外域名需 `--doh-url https://cloudflare-dns.com/dns-query` 才拿到真实解析）。

## 1. 目标站点实测结论

| 站点 | 入口 | 实测 | 结论 |
| --- | --- | --- | --- |
| 漫画蛙 manhuawa | `https://manhuawa.com/` | `301` → `https://www.manhuawa.com/`；跟随后 `404 Not Found`（13 B） | 站点已迁移或换壳，主页不再对站外提供内容 |
| 漫画蛙备用域 | `manhuawa.net` / `.org` / `manwa.biz` | 全部 `000`（DNS 无 A 记录或连接被拒） | 无可用入口 |
| 拷贝漫画 copy20 | `https://copy20.com/` | `200`，102 KB，`lang=zh-hant`，静态资源走 `s3.mangafunb.fun` | 可达，但见下两条 |
| 拷贝漫画 API | `/api/v3/search/comic?q=one` | 返回 code 200、total 0；`q=` 留空返回『搜索關鍵詞不能為空』；`/api/v3/ranks`、`/api/v3/comic2/*` 返回『服務器升級中』 | 检索接口可通但结果为空，详情与榜单接口整体维护中 |
| 拷贝漫画 robots.txt | `https://copy20.com/robots.txt` | `Crawl-delay: 10`，`Disallow: /chapter/`、`Disallow: /*.jpg$` 等 | 明示禁止抓章节页与图片 |
| lyco | —— | 全网检索无对应漫画站点（命中的是 LICO 漫画公司与 Lycos 门户） | 该名称在本语境下没有可采集目标 |
| MangaDex API | `api.mangadex.org` | `302` → bot challenge 页 | 需过反爬，且页图由 MangaDex@Home 分发，不适合批量转存 |
| MangaDex / baozimh | `www.baozimh.com` | `403` | 拒绝非浏览器直连 |
| 18comic / jmcomic | `18comic.vip` / `jmcomic.me` | `403` | 同上 |

**结论**：这两类站点（漫画蛙、拷贝漫画）一是不稳定（域名轮换、面板整站维护），二是 robots 明确禁止抓章节与图片，三是内容本身是未授权转载的日漫汉化——抓下来既拿不到稳定素材，也无法给出可展示的许可依据。因此本站不走这条路。

## 2. 实际采用的来源（全部可核查授权）

三条管线，全部用 Python CLI 跑。

### 2.1 Internet Archive 扫描本（公有领域）

```bash
curl -s 'https://archive.org/advancedsearch.php?q=collection%3Acomics+AND+mediatype%3Atexts&fl%5B%5D=identifier&fl%5B%5D=title&rows=3&output=json'
```

实测 `200`，`numFound: 82029`。用 `tools/harvest_strips.py`、`tools/harvest_more.py`、`tools/harvest_foxy.py`、`tools/harvest_chaplin.py` 等按 identifier 拉 `_jp2.zip` / `_pdf.pdf`，逐页转 JPEG 落 `catalog/<slug>/`，再 `tools/write_*.py` 写进 `catalog/catalog.toml`。

覆盖：Little Nemo、Dream of the Rarebit Fiend、Thimble Theatre（大力水手）、Mickey Mouse 1930、Bringing Up Father、Becassine、Buster Brown、Buck Rogers、MSU 漫画艺术收藏、Foxy Grandpa、Tailspin Tommy、Wash Tubbs、The School Ma'am Saga、Uncle Remus、Charlie Chaplin's Comic Capers、All the Funny Folks —— 全部 Public Domain Mark 1.0。

### 2.2 原作者站点直连（CC 授权）

`tools/harvest_peppercarrot.py`（CC BY 4.0）、`harvest_xkcd.py`（CC BY-NC 2.5）、`harvest_sandrawoo.py`（CC BY-NC-ND 3.0）、`harvest_skinhorse.py`（CC BY-NC-SA 3.0）、`harvest_evandahm.py`（Rice Boy / Order of Tales / Vattu / 3rd Voice，CC BY-NC-SA 3.0 US）、`harvest_gaia.py`、`harvest_jesusandmo.py`、Duke CSPD 两本（Bound by Law? / Theft!）。每部作品的署名、许可名与许可原文链接写进 `catalog.toml` 的 attribution 字段，阅读器页脚逐部展示。

### 2.3 元数据（公开 API）

- Kitsu：`https://kitsu.io/api/edge/manga` 实测 `200`，`tools/harvest_kitsu.py 64000 14` 断点续抓 → 63,428 部。
- MangaDex：`tools/harvest_mangadex.py` → 45,105 部（元数据只取标题、年份、人气、封面，页图一条不取）。
- 合计 108,642 条进入静态目录与 D1 `moji-catalog`（Kitsu / MangaDex 元数据 108,533 条 + 可读作品），其中 65,804 部带真实封面（`tools/fetch_covers.py` 32 线程）。

## 3. 为什么只收公有领域与 CC

站点是不带广告、不带付费墙的免费演示。NC 条款允许非商业使用（须署名），ND 条款禁止演绎（本站只做格式转换与分卷，不改画）；公有领域作品不受限制。这让每一页都能在页脚给出可点开的许可原文，也让整个项目可以被公开复现——而抓漫画蛙或拷贝漫画做不到任何一条。

## 4. 可复现的采集清单

| 脚本 | 来源 | 产出 |
| --- | --- | --- |
| `tools/harvest_strips.py` | Internet Archive | Tailspin Tommy、Wash Tubbs 原图 |
| `tools/harvest_more.py` | Internet Archive zip | School Ma'am、Uncle Remus |
| `tools/harvest_chaplin.py`、`harvest_funnyfolks.py` | Internet Archive | Charlie Chaplin、All the Funny Folks |
| `tools/harvest_foxy.py`、`harvest_buster.py`、`harvest_buckrogers.py`、`harvest_buf.py`、`harvest_becassine.py`、`harvest_mickey.py`、`harvest_popeye.py`、`harvest_msu.py` | Internet Archive | 其余公有领域精装本 |
| `tools/harvest_peppercarrot.py`、`harvest_xkcd.py`、`harvest_sandrawoo.py`、`harvest_skinhorse.py`、`harvest_evandahm.py`、`harvest_gaia.py`、`harvest_jesusandmo.py` | 原作者站点 | CC 授权页图 |
| `tools/optimize_pages.py`、`optimize_covers.py` | 本地 | AVIF 派生（12 进程） |
| `tools/upload_r2_sync.py` | 本地 → R2 | list-then-fill 加 429 退避 |
| `tools/export_readable.py` | 本地 → 站点 | `public/readable.json` |

## 5. 抓取失败时的判据（本轮实测总结）

- `000` 一般是本机 fake-IP 或 DNS 无记录，不等于站点关闭；用 `--doh-url` 再试一次。
- `301` 之后跟到 `404` 才是真没内容（漫画蛙）。
- `403` 多是 UA 或 WAF（baozimh、comicbookplus、digitalcomicmuseum），换 UA 也只是绕过门面，robots 仍禁抓，不做。
- `200` 但正文是『服務器升級中』的 HTML（copy20 的 ranks 与 comic2）说明运维在整站维护，接口契约随时会变。
## 6. Barnacle Press：补充的公版报纸连环画（累计 80 部，8,276 页）

前五节的公版素材主要来自 Internet Archive 的精装扫描本。报纸原始版式还有一处集中档案：**Barnacle Press**（`https://www.barnaclepress.com/`），2003 年起由两位爱好者从芝加哥公共图书馆缩微胶片与在线报纸 PDF 自制扫描，索引页共 **371 部**早期报纸连环画，全部发表于 1920 年代及以前（个别重印页到 1930 年代）。

### 6.1 站点结构（实测）

| 层级 | 地址 | 说明 |
| --- | --- | --- |
| 索引 | `https://www.barnaclepress.com/comic/` | 200 / 98 KB，371 个作品链接；`/comic/page/2/` 无新增，总数就是 371 |
| 作品页 | `https://www.barnaclepress.com/comic/<URL 编码作品名>/` | 列出该作品全部页图的缩略图，HTML 里没有正文简介与作者署名 |
| 缩略图 | `.../cmcvlt/<slug>/slides/<name>.jpg` | 约 477 KB |
| 全尺寸 | `.../cmcvlt/<slug>/<name>.jpg` | 去掉 `/slides/` 即全尺寸，实测单张 1.2–2.4 MB |

页图命名有三种：`1908-04-01.jpg` 这种完整日期、`bmb150131.jpg` / `m331101.jpg` 这种「两位年份 + 月日」缩写（`15`→1915、`33`→1933），以及 `ody120205.jpg` 这种同形缩写但年份两位会被误读成 2020 的写法。`tools/harvest_barnacle.py` 的 `year_of()` 先匹配独立的四位年份 `(?<!\d)((?:19|20)\d{2})(?!\d)`，再退回六位短码取前两位（`yy<=60 → 1900+yy`，否则 `2000+yy`），16 部全部 `bad=0`。

### 6.2 限速、年份闸门与合规

`robots.txt` 声明 `crawl-delay: 10`。脚本按 `--delay` 控制总请求速率（默认单线程串行，`--workers N` 时每线程分摊 `delay/workers`），实测 `--delay 3 --workers 4` 抓 2,574 张无封禁。

Barnacle 档案混有 1934 / 1947 年的重印页。美国版权规则下 1930 年及以前发表的作品已进入公有领域，因此 `harvest_barnacle.py` 加了 `MAX_PUBLIC_DOMAIN_YEAR = 1930` 闸门：年份明确的超期页直接丢弃并在日志打印 `(dropped N past 1930)`（Freckles and His Friends 丢 47 张、Diary of Snubs 丢 13 张、Militant Mary 丢 1 张），年份缺失的页保留。

站点自身未标 CC 许可，因此 `catalog.toml` 的 attribution 只写 `Public Domain Mark 1.0`（依据原作发表年份）并在 summary 与页脚注明「公版报纸扫描，来源 barnaclepress.com」，不声称 CC。

```bash
# 抓取（按作品 id，或 --series all 跑全部）
python3 tools/harvest_barnacle.py --series smitty --delay 3 --workers 4
# 归一化：宽高比一律限到 1600px 内、重编码 q92、去 EXIF，再派生 AVIF q55 + WebP q80
python3 tools/optimize_pages.py --corpus smitty --out data/optimized --workers 6 --max-width 1600 --only-missing --merge
# 写进 catalog.toml（可重复运行，先删旧块再追加）
python3 tools/write_barnacle.py
# 上传 R2 + 导出 readable.json + 部署
python3 tools/upload_r2_sync.py --only smitty --workers 6
```

### 6.3 实收（首批 16 部，3,632 页，原始 1,153.9 MB → AVIF 440.5 MB）

口径统一为：页数 = `catalog/<id>/*.jpg` 个数；原始 = 这些归一化 JPEG 的落盘字节；AVIF / WebP = `data/optimized/<id>/*.avif|*.webp` 落盘字节。（上一版表里的 0.157–0.163 是拿首轮 `optimize_pages.py` 的打印值与其他语料混算出来的，口径不可比，已作废。）

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 压缩比 | WebP q80 | 压缩比 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Outbursts of Everett True | A. D. Condo | 1905–1909 | 494 | 200.54 MB | 67.17 MB | 0.335 | 110.83 MB | 0.553 |
| Old Doc Yak | Sidney Smith | 1912–1917 | 467 | 286.66 MB | 117.28 MB | 0.409 | 191.34 MB | 0.667 |
| Smitty | Walter Berndt | 1933–1938 | 429 | 61.75 MB | 22.64 MB | 0.367 | 35.68 MB | 0.578 |
| Freckles and His Friends | Merrill Blosser | 1919–1929 | 356 | 67.15 MB | 27.19 MB | 0.405 | 41.72 MB | 0.621 |
| Salesman Sam | George Swanson | 1924–1930 | 284 | 38.36 MB | 18.59 MB | 0.484 | 30.70 MB | 0.800 |
| Militant Mary | Elizabeth Kirkman Fitzhugh | 1913–1928 | 271 | 85.90 MB | 22.74 MB | 0.265 | 31.14 MB | 0.363 |
| Diary of Snubs, Our Dog | Paul R. Carmack | 1923–1927 | 268 | 36.78 MB | 15.62 MB | 0.425 | 22.50 MB | 0.612 |
| Bobby Make-Believe | Frank King | 1915–1917 | 151 | 103.52 MB | 39.38 MB | 0.380 | 64.66 MB | 0.625 |
| Mr. Wad | E. W. Gale | 1911–1922 | 151 | 24.31 MB | 11.15 MB | 0.458 | 17.34 MB | 0.713 |
| Mutt and Jeff | Bud Fisher | 1908–1910 | 146 | 39.21 MB | 11.64 MB | 0.297 | 20.00 MB | 0.510 |
| Newlyweds | George McManus | 1907–1913 | 145 | 61.33 MB | 23.40 MB | 0.381 | 39.17 MB | 0.639 |
| Abie the Agent | Harry Hershfield | 1914–1921 | 141 | 24.72 MB | 10.06 MB | 0.407 | 16.34 MB | 0.661 |
| Tiny Tads | Gustave Verbeek | 1907–1910 | 138 | 44.94 MB | 21.09 MB | 0.469 | 31.88 MB | 0.709 |
| Naps of Polly Sleepyhead | Peter Newell | 1906–1907 | 65 | 42.78 MB | 17.94 MB | 0.419 | 28.65 MB | 0.670 |
| Harold Teen | Carl Ed | 1924–1934 | 64 | 16.87 MB | 6.66 MB | 0.395 | 10.78 MB | 0.639 |
| Winnie Winkle the Breadwinner | Martin Branner | 1925–1934 | 62 | 19.09 MB | 7.92 MB | 0.415 | 12.88 MB | 0.675 |
| **合计** | | | **3,632** | **1,153.92 MB** | **440.46 MB** | **0.382** | **705.60 MB** | **0.611** |

媒体文件的 `du -sb` 与相加口径差在块对齐上，所以合计行用「逐文件字节相加」而不是 `du`（1,153,922,189 → 440,457,798 → 705,598,922 字节）。

几个可复用的观察：

- **压缩比主要由扫描质量决定，不由作品决定**。同一批里 0.265（Militant Mary，页面接近纯黑白线稿、背景干净）到 0.484（Salesman Sam，半调灰大面积铺底）。宣传语里常见「黑白漫画 AVIF 能压到 1/5」在真实报纸扫描上不成立，0.38 是这批的公允值。
- **WebP 比 AVIF 稳定差 1.6 倍左右**（0.611 vs 0.382），个别页（Salesman Sam 0.800）WebP 几乎压不动，说明半调图案在 WebP 的块内预测下失效更严重。
- **SVG / PNG 不是选项**：这批是 1-bit 半调灰，无损格式体积会膨胀 3–5 倍。
- **2,574 页新素材一轮 encode 只要 169 秒**（`--workers 6`，15.2 pages/s），瓶颈在 ImageMagick 单页重采样而不是 AVIF 编码。

### 6.4 与 Internet Archive 管线的关系

两条管线共用后半段：`catalog/<series>/NNNN.jpg` → `optimize_pages.py`（AVIF q55 + WebP q80）→ `export_readable.py --cdn-series` → `upload_r2_sync.py` → `npm run build` + `wrangler pages deploy`。区别只在最前面：IA 走 `_jp2.zip` / `_pdf.pdf` 解包，Barnacle 走作品页 HTML 解析 + 全尺寸 JPEG 直下。

### 6.5 第二批 9 部的作者核实（Barnacle 作品页无署名，按下表外部资料写入 SPEC）

Barnacle 作品页没有作者署名，以下按外部资料核实后写入 `write_barnacle.py` 的 SPEC：

| 作品 | 作者 | 依据 |
| --- | --- | --- |
| Outbursts of Everett True | A. D. Condo | 1905 年起供纽约电讯报，单格漫画；lambiek.net/artists/c/condo_ad.htm |
| Old Doc Yak | Sidney Smith | 1912 年起芝加哥论坛报，山羊角色；en.wikipedia.org/wiki/Old_Doc_Yak |
| Freckles and His Friends | Merrill Blosser | 1915 年起供 NEA；史密森尼藏品说明 |
| Salesman Sam | George Swanson | 1922 年起供 NEA，后由 Charles D. Small 接手至 1936；lambiek.net + OSU SFACA 目录 |
| Diary of Snubs, Our Dog | Paul R. Carmack | 《基督科学箴言报》；史密森尼与 OSU 手稿档案 |
| Militant Mary | Elizabeth Kirkman Fitzhugh | 1913-09-29 至 1919-11-08，早期署名 Steve Hyde；comicstriphistory.com |
| Newlyweds | George McManus | 1907 年起普利策《纽约世界报》；国会图书馆 Chronicling America |
| Tiny Tads | Gustave Verbeek | 1907 年起《纽约先驱报》周日版；OSU 页面 |
| Mr. Wad | E. W. Gale | 1884 年生，1911–1922 周日版；comicbookexperience.com + OSU/Stripper's Guide |

### 6.6 第三批 10 部（累计 26 部，4,619 页）

同样走完「抓取 → 归一化 → AVIF/WebP → catalog.toml → R2 → readable.json → 部署」。这批全部是 1900 年代初的周日版整版或日报条漫，页数 56–150，合计 987 页。

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 压缩比 | WebP q80 | 压缩比 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Old Opie Dilldock | F. M. Howarth（后由 W. L. Wells 续画） | 1907–1909 | 127 | 108.14 MB | 46.49 MB | 0.430 | 74.52 MB | 0.689 |
| Top O' the Mornin' | Wilbur D. Nesbit（芝加哥论坛报周日拼盘） | 1904–1906 | 121 | 107.70 MB | 42.93 MB | 0.399 | 67.59 MB | 0.628 |
| Alice's Adventures in Funnyland | Roy W. Taylor | 1901–1905 | 150 | 49.99 MB | 23.20 MB | 0.464 | 37.73 MB | 0.755 |
| Mr. Skygack From Mars | A. D. Condo | 1907–1913 | 110 | 18.75 MB | 8.13 MB | 0.434 | 12.54 MB | 0.669 |
| Billy Bounce | W. W. Denslow（后 C. W. Kahles） | 1901–1909 | 108 | 55.82 MB | 21.50 MB | 0.385 | 36.06 MB | 0.646 |
| Danny Dreamer | Clare A. Briggs | 1907–1912 | 115 | 78.55 MB | 34.46 MB | 0.439 | 54.42 MB | 0.693 |
| Katzenjammer Kids | Rudolph Dirks | 1901–1920 | 79 | 36.93 MB | 15.31 MB | 0.415 | 24.41 MB | 0.661 |
| Alphonse and Gaston | Frederick Burr Opper | 1902–1903 | 56 | 21.80 MB | 9.99 MB | 0.459 | 16.08 MB | 0.738 |
| Keeping Up With the Joneses | Arthur R. 「Pop」Momand | 1913–1915 | 55 | 8.38 MB | 3.63 MB | 0.433 | 5.43 MB | 0.648 |
| Jerry on the Job | Walter Hoban | 1916–1929 | 66 | 8.40 MB | 3.89 MB | 0.464 | 6.23 MB | 0.742 |
| **第三批合计** | | | **987** | **494.44 MB** | **209.52 MB** | **0.424** | **335.00 MB** | **0.678** |
| **前三批合计** | | | **4,619** | **1,648.36 MB** | **649.98 MB** | **0.394** | **1,040.60 MB** | **0.631** |

作者信息外部依据：Old Opie Dilldock 由 F. M. Howarth 起稿、W. L. Wells 接手（Stripper's Guide 条目）；Top O' the Mornin' 是 Nesbit 编辑的周日版合集（国会图书馆 Chronicling America）；Alice's Adventures in Funnyland 的画者是 **Roy W. Taylor**（早期资料常误记为 Walt McDougall）；Mr. Skygack 与 Outbursts 同出 A. D. Condo 之手，原载《Chicago Day Book》；Billy Bounce 由《绿野仙踪》插画师 Denslow 创造、Kahles 续画；Danny Dreamer 与 Dan Dunn 同属 Clare Briggs；Katzenjammer Kids 是 Dirks 1897 年在《纽约新闻报》周日版开创的连环画，也是「Sunday comics」定名的来源；Alphonse and Gaston 是 Opper 的礼让双人 gag；Keeping Up With the Joneses 由 Momand 自 1913 年画到 1938 年；Jerry on the Job 是 Hoban 的报社跑腿题材条漫。

三批合起来看，Barnacle 语料的压缩比落在 0.265–0.484 之间（WebP 0.363–0.800），与扫描时缩微胶片的对比度直接相关，不随作品年代或作者变化。

### 6.7 第四批 13 部（累计 39 部，5,664 页）

第四批挑的是勘测里 1903–1928 之间、页数 59–117 的整版周日页与日报条漫，合计 1,045 页、原始 563.52 MB。全部走同一条流水线：`--delay 3 --workers 4` 抓取（总速率不变，单部之间 sleep 5）→ `optimize_pages.py --workers 6 --only-missing` → `write_barnacle.py` 全量重写 catalog.toml → `upload_r2_sync.py --workers 6` → `export_readable.py`。

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 压缩比 | WebP q80 | 压缩比 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Monkeyshines of Marseleen | Norman E. Jennett | 1907–1914 | 117 | 49.22 MB | 21.43 MB | 0.435 | 32.83 MB | 0.667 |
| Terry and Tacks | Joe Farren | 1916–1918 | 113 | 80.77 MB | 31.54 MB | 0.390 | 47.10 MB | 0.583 |
| Home Wanted | Clare Victor Dwiggins | 1913–1914 | 97 | 14.66 MB | 6.56 MB | 0.447 | 10.15 MB | 0.693 |
| Flying to Fame | Ernest Henderson | 1928 | 89 | 16.87 MB | 7.82 MB | 0.464 | 12.58 MB | 0.745 |
| Mamma's Angel Child | Marion T. Ross | 1908–1909 | 81 | 31.25 MB | 14.03 MB | 0.449 | 21.12 MB | 0.676 |
| Simon Simple | Ed Carey | 1904–1906 | 81 | 50.36 MB | 19.34 MB | 0.384 | 33.51 MB | 0.665 |
| The Importance of Mr. Peewee | Ed F. Flinn | 1903–1904 | 75 | 48.34 MB | 15.68 MB | 0.324 | 26.11 MB | 0.540 |
| Herr Spiegleburger | Otis Wood | 1903–1906 | 71 | 37.00 MB | 15.67 MB | 0.424 | 26.74 MB | 0.723 |
| Betty | Charles A. Voight | 1919–1922 | 70 | 47.67 MB | 16.71 MB | 0.351 | 27.81 MB | 0.583 |
| Uncle Wiggily | Howard R. Garis（文）/ Lang Campbell（画） | 1919–1925 | 64 | 61.71 MB | 23.66 MB | 0.383 | 38.39 MB | 0.622 |
| Penny Ante | Jean Knott | 1916–1917 | 64 | 23.32 MB | 8.84 MB | 0.379 | 14.58 MB | 0.625 |
| Those Kids Next Door | C. M. Payne | 1912–1913 | 64 | 40.68 MB | 15.23 MB | 0.374 | 26.28 MB | 0.646 |
| Captain and the Kids | Rudolph Dirks | 1914–1928 | 59 | 61.67 MB | 26.51 MB | 0.430 | 43.39 MB | 0.704 |
| **第四批合计** | | | **1,045** | **563.52 MB** | **223.03 MB** | **0.396** | **360.60 MB** | **0.640** |
| **Barnacle 全量** | | | **5,664** | **2,211.88 MB** | **873.02 MB** | **0.395** | 见各批表 | |

作者信息外部依据：Monkeyshines of Marseleen 由 **Norman E. Jennett**（1877–1970）所绘，俄亥俄州立大学 Billy Ireland 藏品与 catawiki 拍品说明互证；Terry and Tacks 是 **Joe Farren** 为 McClure 辛迪加画的 1916-02-13 至 1918-07-07 条漫（lambiek.net）；Home Wanted（*Home Wanted by a Baby*）出自 **Clare Victor Dwiggins**，comicbookexperience 展览条目与 1915 年报社广告一致；Flying to Fame 是 **Ernest Henderson** 1928-06-18 起在 Register and Tribune 辛迪加连载的航空题材，1931-11-16 改名 Slim and Tubby（comics.org feature 33841）；Mamma's Angel Child 为 **Marion T. Ross** 1908–1923 年间作品（lambiek.net）；Simon Simple 是 **Ed Carey** 1902-04-06 至 1909-01-10 的《纽约世界报》周日版（lambiek.net）；The Importance of Mr. Peewee 由 **Ed F. Flinn** 自 1903-01-03 起在《纽约世界报》发表（comicstriphistory.com Ink-Slinger Profiles）；Herr Spiegleburger 归 **Otis Wood**，Project MUSE 的图版说明写作「Otis Wood's T. C. McClure syndicated comic」；Betty 是 **Charles A. Voight**（1887–1947）的成名条漫（维基百科）；Uncle Wiggily 由 **Howard R. Garis** 写、**Lang Campbell** 画（worthpoint 原版剪报 + UBC AtoM 档案）；Penny Ante 是 **Jean Knott**（1883–1937）的扑克题材 gag（Muck Rack 引用）；Those Kids Next Door 由 **C. M. Payne** 1914 年起画，后改名 Nippy's Pop（lambiek.net）；Captain and the Kids 是 **Rudolph Dirks** 与赫斯特打输商标官司后为普利策另起的同名版本（OSU 藏品说明）。

压缩比延续前三批的结论：0.324–0.464，仍由扫描对比度决定而不是年代。四批合起来 Barnacle 语料 39 部 5,664 页、原始 2,211.88 MB → AVIF 873.02 MB（0.395），是目前唯一一批「单部页数少但总量可观」的补充素材。

### 6.8 第五批 12 部（累计 51 部，7,008 页）

这一批挑的是 Barnacle 索引里剩下的高页数条目，但有三部是「按作者归档的杂烩页」（`Various - <作者>`），不是单一系列：Barnacle 把同一位画家散落在不同报纸、不同栏目的版面收进一个目录，页数很可观（187 / 186 / 183 / 140 / 129 / 119 页），适合当「某位早期报纸画家作品集」来读。

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 比例 | WebP q80 | 比例 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Various - Horina, H. | Hans Horina | 1906–1908 | 187 | 68.86 MB | 30.09 MB | 0.437 | 47.42 MB | 0.689 |
| Various - King, Frank | Frank King | 1909–1917 | 186 | 76.82 MB | 35.11 MB | 0.457 | 55.63 MB | 0.724 |
| Various - Williams, Gluyas | Gluyas Williams | 1915–1925 | 183 | 25.64 MB | 11.17 MB | 0.436 | 17.19 MB | 0.670 |
| Various - Goldberg, Rube | Rube Goldberg | 1915–1930 | 140 | 20.88 MB | 8.25 MB | 0.395 | 12.66 MB | 0.606 |
| Various - Platinum Age | Various（含 Denslow、Opper） | 1898–1905 | 129 | 85.11 MB | 33.22 MB | 0.390 | 53.14 MB | 0.624 |
| Various - Briggs, Clare | Clare Briggs | 1907–1919 | 119 | 21.46 MB | 9.24 MB | 0.431 | 13.76 MB | 0.641 |
| A Few Laughs With the Comic Artists | Various（含 William F. Marriner） | 1903–1909 | 104 | 81.80 MB | 27.20 MB | 0.333 | 47.64 MB | 0.582 |
| Lady Bountiful | Gene Carr | 1902–1904 | 62 | 19.74 MB | 9.07 MB | 0.459 | 14.33 MB | 0.726 |
| Splinters | William Steinigans | 1911–1912 | 59 | 20.86 MB | 7.84 MB | 0.376 | 13.35 MB | 0.640 |
| Story Page | Various | 1905–1909 | 59 | 56.10 MB | 23.29 MB | 0.415 | 35.69 MB | 0.636 |
| Teasers | C. W. Kahles | 1904–1906 | 58 | 24.59 MB | 10.96 MB | 0.446 | 18.17 MB | 0.739 |
| Just Dog | Robert L. Dickey | 1922–1924 | 58 | 10.67 MB | 4.86 MB | 0.455 | 7.85 MB | 0.736 |
| **第五批合计** | | | **1,344** | **512.52 MB** | **210.30 MB** | **0.410** | **336.82 MB** | **0.657** |
| **Barnacle 全量** | | | **7,008** | **2,724.40 MB** | **1,083.32 MB** | **0.398** | 见各批表 | |

作者依据：`Various - Horina, H.` 是维也纳插图画家 **Hans Horina** 1906 年前后为《芝加哥论坛报》周日版画的整版彩页（Barnacle 目录按画家归档）；`Various - King, Frank` 收的是 **Frank King**（后来画 Gasoline Alley）1909–1917 年的零星版面；`Various - Williams, Gluyas` 是 **Gluyas Williams** 移居《纽约客》之前的报纸作品；`Various - Goldberg, Rube` 为 **Rube Goldberg** 1915–1930 年的发明笑话专栏；`Various - Platinum Age` 覆盖 1898–1905 年美国漫画「铂金时代」的拼盘页，署名含 **W. W. Denslow** 与 **Frederick Burr Opper**；`Various - Briggs, Clare` 是 **Clare Briggs** 的《A. Piker Clerk》《When a Feller Needs a Friend》时期版面。

`A Few Laughs With the Comic Artists` 是 1903–1909 年报纸给漫画版做的「画家群像」专页，其中 **William F. Marriner** 的 *Glad Rags* 是主要连载；`Lady Bountiful` 的作品页直接署名 **Gene Carr**；`Splinters` 是 **William Steinigans** 1911–1912 年的单格合集；`Story Page` 是给儿童读者的图画故事整版（多位画家轮流）；`Teasers` 为 **C. W. Kahles**（Hairbreadth Harry 的作者）1904–1906 年的谜题式条漫；`Just Dog` 是 **Robert L. Dickey** 1922–1924 年以波士顿梗 Buddie 为主角的系列。

### 6.9 采集闸门与踩过的坑（这一批新增）

- **1930 年版权闸门**：`harvest_barnacle.py` 里 `MAX_PUBLIC_DOMAIN_YEAR = 1930`，页图年份超过它就直接丢弃并在日志里报 `(dropped N past 1930)`。本批 12 部都干净（dropped 0），但候选里的 *Etta Kett*（1938–1940）、*The Gumps*（1917–1931）、*Adventures of Patsy*（1942–1943）因此被排除。依据是美国 1930 年及以前发表的作品自 2026 年起进入公有领域。
- **`page_files()` 对特殊字符 slug 会静默返回 0 页**：函数用 `re.escape(urllib.parse.quote(slug))` 拼正则去匹配 `/cmcvlt/<slug>/slides/...`，但 Barnacle 对逗号、感叹号是单独百分号编码的（`Oh, Margy!` → `/cmcvlt/Oh%2C%20Margy%21/`），`quote()` 与站点实际写法不一致时就匹配不到。*Oh, Margy!*（51 页，John Held, Jr.）因此这一批没抓成，需要改成「先按 `/cmcvlt/` 通配取目录名、再取 slides」才稳。
- **抓取并发与限速**：脚本支持 `--workers`，内部仍是「每请求 sleep(delay / workers)」保持总速率，所以 `--delay 3 --workers 4` 与 `--delay 3` 对站点的总请求率一致（robots 的 `crawl-delay: 10` 由总速率满足）。本批 1,344 页在 12 分钟内抓完，没有出现封禁。
- **临时目录不要放 /tmp**：/tmp 在这台机器上是 12 GB 的 tmpfs，抓取中间截图一多就把整个 tmpfs 写满，写满后连新进程都起不来（`ENOSPC ... write`）。脚本自身的中间目录是 `data/tmp/barnacle/<id>`（在 /home 下），只有历史遗留的手工目录才在 /tmp。
### 6.10 第六批 17 部（累计 80 部，8,276 页）

这一批是 Barnacle 索引里仍满足 1930 年版权闸门的中小条目：单部 48–59 页，合计 906 页。抓取时顺手修了 `page_files()` 对特殊字符 slug 的解析：先抓 `/cmcvlt/<dir>/slides/<file>.jpg`，选出现次数最多的 `<dir>` 当真实目录，再拼全尺寸路径；`Oh, Margy!` 这类带逗号和感叹号的标题终于不再静默返回 0 页。`The Gumps` 虽有 52/53 页，但其中 52–53 页的年份落在 1931 以后，按 `MAX_PUBLIC_DOMAIN_YEAR = 1930` 闸门丢弃。

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 比例 | WebP q80 | 比例 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gabe | Alfred Frueh | 1911–1912 | 59 | 36.60 MB | 13.29 MB | 0.363 | 23.70 MB | 0.648 |
| Various - Condo, A.D. | A. D. Condo | 1905–1910 | 59 | 14.80 MB | 4.86 MB | 0.328 | 7.89 MB | 0.533 |
| Binnacle Jim | Everett Lowry | 1904–1905 | 56 | 30.12 MB | 12.27 MB | 0.407 | 20.37 MB | 0.676 |
| Pinhead Pete | Quin Hall | 1914 | 56 | 2.20 MB | 0.99 MB | 0.450 | 1.50 MB | 0.682 |
| You Know Me, Al | Ring Lardner 原作，Frank Dorgan 等改编 | 1922–1923 | 56 | 13.12 MB | 3.91 MB | 0.298 | 6.80 MB | 0.518 |
| Fluffy Ruffles | Wallace Morgan 画 / Carolyn Wells、Charles Battell Loomis 文 | 1907–1909 | 55 | 33.66 MB | 14.85 MB | 0.441 | 21.96 MB | 0.652 |
| Various - Butzin, H. E. | H. E. Butzin | 1908–1909 | 55 | 7.77 MB | 3.61 MB | 0.465 | 5.54 MB | 0.713 |
| Uncle Mun | Fred Nankivel | 1910–1911 | 55 | 35.42 MB | 14.96 MB | 0.422 | 22.73 MB | 0.642 |
| Madge, The Magician's Daughter | W. O. Wilson | 1906–1907 | 52 | 24.51 MB | 10.27 MB | 0.419 | 18.09 MB | 0.738 |
| Nobody Loves A Fat Man | Tad Dorgan | 1909 | 52 | 18.83 MB | 5.84 MB | 0.310 | 10.50 MB | 0.558 |
| Turr'ble Tales of Kaptin Kiddo | 未署名（公版报纸扫描） | 1910–1911 | 52 | 37.59 MB | 14.72 MB | 0.392 | 22.92 MB | 0.610 |
| Oh, Margy! | 未署名（公版报纸扫描） | 1925 | 51 | 6.78 MB | 3.07 MB | 0.453 | 4.56 MB | 0.673 |
| Petey | 未署名（常与 Petey Dink 混同） | 1916–1922 | 51 | 6.95 MB | 3.18 MB | 0.458 | 5.04 MB | 0.725 |
| Bill and Budd, the BirdBoys | 未署名（公版报纸扫描） | 1909–1910 | 50 | 24.37 MB | 10.80 MB | 0.443 | 17.64 MB | 0.724 |
| Dad in Kidland | 未署名（公版报纸扫描） | 1911–1912 | 50 | 15.96 MB | 6.43 MB | 0.403 | 11.04 MB | 0.692 |
| Million Dollar Kid | Roy W. Taylor | 1907–1908 | 50 | 8.14 MB | 3.51 MB | 0.431 | 5.21 MB | 0.640 |
| Goat Family | 未署名（公版报纸扫描） | 1905–1906 | 48 | 13.16 MB | 6.19 MB | 0.470 | 10.08 MB | 0.766 |
| **第六批合计** | | | **906** | **329.99 MB** | **132.73 MB** | **0.402** | **215.58 MB** | **0.653** |
| **Barnacle 全量** | | | **7,914** | **3,054.39 MB** | **1,216.05 MB** | **0.398** | 见各批表 | |

作者依据：`Gabe` 是 **Alfred Frueh** 1911 年 7 月至 1912 年 8 月在《纽约世界报》上的周日版（Stripper's Guide）；`Binnacle Jim` 出自 **Everett Lowry**（1905-01-21 版面，俄亥俄州立大学 Billy Ireland Cartoon Library SFACA 目录）；`Pinhead Pete` 归 **Quin Hall**（Stripper's Guide）；`You Know Me, Al` 是 **Ring Lardner** 原作、**Frank Dorgan** 等人改编的报纸连环画（馆藏记录）；`Fluffy Ruffles` 由 **Wallace Morgan** 作画、**Carolyn Wells** 与 **Charles Battell Loomis** 撰文（美国国会图书馆记录）；`Uncle Mun` 是 **Fred Nankivel** 1910–1913 年《New York Herald》周日版（Lambiek）；`Madge, The Magician's Daughter` 为 **W. O. Wilson** 1905–1910 年作品（Lambiek）；`Million Dollar Kid` 出自 **Roy W. Taylor** 1907-11-24《Chicago Tribune》周日版（OSU 藏品）；`Nobody Loves A Fat Man` 是 **Tad Dorgan** 的单格（大都会艺术博物馆藏品）；其余标题档案未给出稳定署名，目录里明确写「未署名（公版报纸扫描）」。

压缩比 0.298–0.470，继续印证前五批的结论：比例由扫描的线条密度、灰度和半色调网点决定，跟作品年代没有稳定关系。第七批完成后站点可读作品从 97 部增至 109 部（30,095 页），其中 25,069 页走 R2 CDN。

### 6.11 第七批 12 部（Barnacle 累计 80 部，8,276 页）

第七批实际入库 12 部 / 362 页。候选 `Various - 19th Century Comics` 的 41 页全部超过 1930 年版权闸门，`harvest_barnacle.py` 抛 `no images found` 后跳过，其余 12 部正常完成。

| 作品 | 作者 | 年份 | 页数 | 原始 | AVIF q55 | 比例 | WebP q80 | 比例 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Various - McCay, Winsor | Winsor McCay | 1898–1930 | 43 | 14.19 MB | 4.97 MB | 0.350 | 8.39 MB | 0.591 |
| Various - Gibson, Charles Dana | Charles Dana Gibson | 1890–1918 | 23 | 11.98 MB | 4.45 MB | 0.372 | 7.80 MB | 0.651 |
| Various - Opper, F. | Frederick Burr Opper | 1899–1930 | 29 | 9.42 MB | 3.76 MB | 0.399 | 6.17 MB | 0.655 |
| Various - DeBeck, Billy | Billy DeBeck | 1906–1930 | 18 | 5.05 MB | 2.08 MB | 0.413 | 3.32 MB | 0.658 |
| Various - McDougall, Walt | Walt McDougall | 1890–1920 | 35 | 21.62 MB | 8.97 MB | 0.415 | 14.04 MB | 0.649 |
| Various - Brinkley, Nell | Nell Brinkley | 1903–1929 | 35 | 15.14 MB | 5.96 MB | 0.394 | 9.66 MB | 0.638 |
| Various - Chicago Tribune Germans | 未署名（德语版） | 1900 年代 | 45 | 28.83 MB | 12.06 MB | 0.418 | 18.96 MB | 0.658 |
| Mrs. Dingle | 未署名（公版报纸扫描） | 1907 | 35 | 13.76 MB | 6.20 MB | 0.451 | 9.68 MB | 0.703 |
| Little Jimmy | 未署名（公版报纸扫描） | 1904–1930 | 41 | 11.01 MB | 5.03 MB | 0.457 | 8.00 MB | 0.727 |
| Miss Lonely | 未署名（公版报纸扫描） | 1908 | 15 | 1.64 MB | 0.72 MB | 0.441 | 1.10 MB | 0.670 |
| Mike the Messenger | 未署名（公版报纸扫描） | 1915–1917 | 23 | 4.34 MB | 1.84 MB | 0.425 | 2.85 MB | 0.658 |
| Omnibus Boy | 未署名（公版报纸扫描） | 1908–1909 | 20 | 6.75 MB | 2.95 MB | 0.437 | 4.57 MB | 0.677 |
| **第七批合计** | | | **362** | **143.73 MB** | **59.01 MB** | **0.411** | **94.55 MB** | **0.658** |
| **Barnacle 全量** | | | **8,276** | **3,198.12 MB** | **1,275.06 MB** | **0.399** | 见各批表 |

压缩比 0.350–0.457，继续印证前五批的结论：比例由扫描的线条密度、灰度和半色调网点决定，跟作品年代没有稳定关系。第七批完成后站点可读作品从 97 部增至 109 部（30,095 页），其中 25,069 页走 R2 CDN。
