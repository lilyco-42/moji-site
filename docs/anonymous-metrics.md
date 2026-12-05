# 可选访问统计

默认关闭：未部署统计数据集、不收集。功能需要同时启用 Pages 的 `MOJI_ANONYMOUS_METRICS_ENABLED=1` 并绑定 Analytics Engine 数据集 `MOJI_ANONYMOUS_METRICS`。启用前应确认站点的说明、适用规则和运营访问权限，并先在预览部署验收。不要向未知访问者直接启用。

- 每个浏览器都需主动选择开启，随时可以关闭，尊重 GPC/DNT；不同意不影响阅读。浏览器不发送 Cookie、作品名、具体路由、完整网址或用户标识。
- 仅记录屏幕宽度档（小、中、大，不代表手机型号）和 Cloudflare 边缘提供的国家或地区代码（近似，代理、VPN 等会影响结果，缺失为 unknown）。统计不保存原始 IP、城市、UA、年龄、偏好画像或设备指纹；不与账号、收藏、点赞和评论联表。网络服务会处理连接本身，本功能不改变服务商其他访问日志配置。
- Analytics Engine 依 Cloudflare [限额与保留说明](https://developers.cloudflare.com/analytics/analytics-engine/limits/)保留约三个月。关闭开关可停止新增。后台不提供原始事件查询。运营仅应看独立维度、固定至少七天的分组，不公开人数少的地区/屏幕组合、不下钻到细粒度时段；下面示例隐藏低于 20 个实际样本的组。样本不是人数，禁止拿来算唯一设备或用户。
- Cloudflare [Pages 绑定说明](https://developers.cloudflare.com/pages/functions/bindings/#analytics-engine)与 [SQL 示例](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)。

```sql
SELECT blob1 AS screen, SUM(_sample_interval * double1) AS views
FROM moji_coarse_views
WHERE timestamp >= NOW() - INTERVAL '7' DAY
GROUP BY blob1 HAVING COUNT() >= 20
ORDER BY views DESC
```

地区报告可用 blob2 替代 blob1；不要同时分组，也不导出事件明细。关闭浏览器偏好阻止未来提交，不把先前事件与个人关联或识别。
