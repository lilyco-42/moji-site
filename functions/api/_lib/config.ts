// 上游与运行时的集中配置。
// Workers 里没有文件系统，读不到 .toml，所以按 lyco_dev「配置零硬编码」的精神，
// 把所有可调阈值收敛到这一个模块：改行为只改这里，不在业务代码里散落魔法数字。
export const UPSTREAM_TIMEOUT_MS = 8_000; // 单次上游请求的硬超时，避免拖到 CPU 上限
export const UPSTREAM_RETRIES = 2; // 429/5xx/超时 的额外重试次数
export const RETRY_BASE_MS = 350; // 指数退避基数（350 / 700 / 1400）
export const RETRY_JITTER_MS = 120; // 抖动，避免并发重试打成同步尖峰

export const SEARCH_OPTIONAL_LIVE_MS = 300; // 已有明确的本地结果时，慢上游只做补充。
export const SEARCH_DB_TIMEOUT_MS = 1_500; // D1 查询超过这个时间就直接走静态分片
export const TRENDING_DB_TIMEOUT_MS = 1_200;

export const FIND_CHAPTER_BUDGET = 9; // 一次 /md/find 最多探多少部作品的章节表
export const FIND_PROBE_CONCURRENCY = 3; // 章节表探测的并发度
export const FIND_SEARCH_VARIANTS = 4; // 同时展开多少个标题变体去搜

export const CATALOG_CACHE_SECONDS = 300; // 漫蛙目录分页结果在边缘的存活时间
export const CATALOG_SNAPSHOT_SECONDS = 86_400; // 目录快照（3 MB）的边缘缓存
