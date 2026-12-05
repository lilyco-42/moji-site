# 墨页搜索与结果渲染
目标：正常查询尽快有结果；外部搜索异常时保留十万册静态索引的退路，不把首页输入和屏外列表绑在一起。
- 参考 Google Research 的 [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) 与 [web.dev 的 INP 指南](https://web.dev/articles/optimize-inp)：检查慢依赖，取消过期任务，把等待与无结果分开。
- 静态索引已有高相关精确命中时，不让少数慢上游无限推迟首批结果；宽泛或少结果的查询仍等待完整搜索。快速结果不共享缓存，边缘缓存写入不阻塞响应；保留完整搜索通道。
- 参考 [web.dev 图片优先级](https://web.dev/articles/optimize-lcp/)：固定封面占位，首张优先、其余延迟；屏外列表由浏览器推迟渲染。不更换搜索框架、不引入 Wasm，保留现有供应商与免费部署。
- Chromium 对照：同一首页输入动作，续读 localStorage 读数 218 → 0（开发构建 StrictMode 双调用，不能当生产耗时）；51 个结果保留，只有第一张封面高优先级。另实测旧请求取消、只显示新结果。
- 线上 TTFB 样本受网络、缓存和查询差异影响；不把少量冷/热样本作为整体 SLA 或真实用户 INP。
