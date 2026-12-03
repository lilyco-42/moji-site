# 墨页 · 十万册漫画目录

线上地址：

- 主站 https://moji-1cx.pages.dev
- 目录检索 API `https://moji-1cx.pages.dev/api/search?q=one%20piece`

## 结构

| 路径 | 说明 |
| --- | --- |
| `src/main.tsx` | 应用外壳：侧栏 / 首页 / 搜索 / 作品详情，UI 对齐 chatgpt.com 的深灰语言 |
| `src/Reader.tsx` | 逐页阅读器，含阅读进度、上一集/下一集、CC 署名 |
| `src/data.ts` | 数据层：优先 Pages Functions，失败回退到 `public/catalog.json` 本地检索 |
| `functions/api/[[route]].ts` | Hono on Pages Functions，读 D1 `moji-catalog`（108,533 行） |
| `scripts/copy-media.mjs` | 把 `media/` 硬链到 `dist/`，让派生 AVIF 直接随 Pages 发布 |
| `media/pages/**` | 5,025 页 AVIF 派生页图（来自 4 部 CC 授权作品） |
| `media/covers/**` | 2,000 张 AVIF 派生封面 |

## 数据

- 目录索引：Cloudflare D1 `moji-catalog`，108,533 部作品（Kitsu 63,428 + MangaDex 45,105）。
- 可读页图：`public/readable.json` 记录 4 部作品共 5,026 页，全部为 CC 授权或原创。
- 元数据许可：Kitsu / MangaDex 公开 API；页图仅收录 CC BY 4.0、CC BY-NC 2.5、CC BY-NC-ND 3.0 与原创内容。

## 构建与部署

```bash
npm install
npm run build        # tsc --noEmit && vite build && node scripts/copy-media.mjs
npm run deploy       # wrangler pages deploy dist --project-name moji
```

`npm run build` 会把 `media/` 的 7,025 个文件硬链进 `dist/`（0 额外磁盘），因此 `dist` 约 283 MB。

## 体积基准

完整实测见 `../manga-api/docs/benchmark.md`。摘要：

- 编码：AVIF q55 用 38.2% 体积达到 SSIM 0.989，60 ms/张；WebP q80 体积大 45% 且慢 3 倍。
- 全量转码：5,025 页 96.4 s（52.1 页/秒，12 进程），483.81 MB → AVIF 219.51 MB（−54.6%）。
- 封面：2,000 张 12.6 s（158 张/秒），87.11 MB → 52.69 MB（−39.5%）。
- 上传：R2 REST 32 并发是甜点（3.16 MB/s），再高会踩 429 限流；所以站点资产改为随 Pages 发布。

## 许可与来源

本仓库只含代码与元数据。页图版权归原作者，按各自的 CC 许可使用；NC / ND 条款意味着不可用于商业用途、不可演绎。
