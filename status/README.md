# 墨页状态页

访问 https://status.lilyco42.top/ 或备用域 https://lilyco-moji-status.m15178682641.workers.dev/ 时请求 /api/status。每个边缘节点按需缓存三分钟，同一实例内同时到达的请求共用一次抽查。首页、热门目录、目录封面、固定 AVIF 和账号存储探测均使用固定 URL，不携带访问者凭证。状态页静态文件可独立加载，动态检测仍受同账户 Workers 配额影响。未提供历史可用率、全天值守或自动邮件通知。

运行 `node status/test.mjs`。从仓库根目录独立部署 `npx --no-install wrangler deploy -c status/wrangler.toml --keep-vars`。漫画主站继续走原 Pages 工作流。

排查时记录用户当地时间、作品与章节、HTTP 状态、Cloudflare 错误码和 Ray ID。1027 才按 Workers 日请求配额调查，429 也可能是局部限流，D1 查询行数、R2 月操作数、用户人数各自独立。样图成功不能证明所有外部源正常。切勿让读者发送带令牌的链接、Cookie 或完整网络日志。
