# 授权漫画打包与夸克分发

这版只做**本机暂存**。不登录夸克、不自动上传、不生成分享链接、不记录用户阅读行为。

## 本机使用

需要 Node.js、`zip` 与 `unzip`，并已在墨页仓库本机放好 `media/pages` 下的原有 AVIF 页图（轻量克隆不一定包含本机媒体文件）。先从许可清单选择具体版本：

```bash
# 预览，不写文件
node scripts/downloads/package.mjs pepper-carrot-cn-ep01

# 实际生成，默认保存到 ~/.local/share/moji/downloads/；不会覆盖同名 ZIP
node scripts/downloads/package.mjs --build pepper-carrot-cn-ep01

node --test scripts/downloads/package.test.mjs
```

第一份是《小辣椒与萝卜头》第 1 集《飞行魔药》的简体中文阅读版。三张 AVIF 的 SHA-256 单独固定；漫画内容进 ZIP 时不会再次转码。另附 `ATTRIBUTION.txt`，注明 David Revoy、Ran Zhuang、Hereva 贡献者、来源、许可、转码和尾片裁切说明。许可依据是[作者的本集中文资源页](https://www.peppercarrot.com/cn/webcomic-sources/ep01_Potion-of-Flight.html)及 [CC BY 4.0 原文](https://creativecommons.org/licenses/by/4.0/)。

## 审核边界

`scripts/downloads/allowlist.json` 是人工审核白名单，按**作品 + 版本/语言**标记，热度不能代替授权。这版机器只接受有官方来源、完整署名、全球商用再分发授权的 CC BY 4.0。NC、ND、未知许可和未经逐地区核实的公版版本均不接受；没有白名单记录就停止，不扫描全站、不从目录自动抓页。广告或网盘收益不改变任何作品许可，也不保证产生收益。

## 后续接夸克

本机 [Kuake Studio](https://github.com/lilyco-42/kuake-studio) 已有上传和分享 CLI，暂无可验证的官方自动化与奖励接口。本工具故意不读取 Cookie、令牌或云盘目录。待确认夸克账号的分享及收益规则允许该用途后，可经账号本人审核的上传/分享方式登记 URL，再发布到 `public/downloads/links.json`，不要提交云盘凭据、回执或个人信息。没有有效链接时该文件保持为空，站点不得显示假链接。格式：`version: 1`；`works` 按作品 ID 存条目数组，每条含 `editionId/title/provider (quark)/url/license/licenseUrl/sourceUrl/credits`。
