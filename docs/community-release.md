# 墨页社区预览

- 侧栏「我的收藏 / 登录」可注册、登录、退出和查看自己的收藏。用户名会显示在评论区，收藏列表只对自己可见。
- 作品详情支持点赞、收藏、发表评论，以及删除自己的评论。不强制登录才能阅读。
- 侧栏「热度榜」按最近 24 小时、7 天或 365 天的站内互动计算。总分 = 点赞 × 1 + 收藏 × 2 + 有评论的独立账号 × 3。同一人多条评论只算一次；榜单初始可为空。
- 本地预览使用独立 D1；用户和互动不是正式站数据。注册预览账号时请用测试专用密码，数据不会迁移到线上。

## 正式站发布

先运行前后端类型检查和构建；用隔离的本地 Cloudflare Pages/D1 验证账号和互动：
```sh
npx --no-install tsc -p tsconfig.functions.json
npm run build
npx --no-install wrangler d1 migrations apply DB --local
npx --no-install wrangler pages dev dist
```
正式站必须先用 Wrangler 对 `moji-catalog` 应用这两条新增迁移，再合入触发 Pages 发布。免费 D1 账户如果触发 code 7500，先等额度恢复，不要把这版部署到未迁移的库。无论本地还是线上都不通过新接口读取其他用户的收藏；公开评论有发帖频率限制。
