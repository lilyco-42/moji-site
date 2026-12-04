import { RETRY_BASE_MS, RETRY_JITTER_MS, UPSTREAM_RETRIES, UPSTREAM_TIMEOUT_MS } from "./config";

// 上游抓取的统一底座：硬超时 + 指数退避 + 抖动 + 结构化日志。
// 之前每个源各写一份 fetch，重试与超时口径不一致（有的没有超时，有的只重试 500 不重试超时），
// 一次上游卡顿就能把 Worker 拖到 CPU 上限被强杀。这里收敛成一处。

export type UpstreamFailure = { ok: false; reason: string; status?: number };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const jitter = (): number => Math.floor(Math.random() * RETRY_JITTER_MS);

// 只有「值得重试」的失败才重试：429、5xx、超时、网络异常。
// 4xx（除 429）是请求本身有问题，重试只会放大上游压力。
const retryable = (status: number): boolean => status === 429 || status >= 500;

export const fetchWithRetry = async (
  url: string,
  init: RequestInit,
  label: string,
): Promise<Response | UpstreamFailure> => {
  let last: UpstreamFailure = { ok: false, reason: "no attempt" };
  for (let attempt = 0; attempt <= UPSTREAM_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) return res;
      last = { ok: false, reason: "http " + res.status, status: res.status };
      if (!retryable(res.status) || attempt === UPSTREAM_RETRIES) break;
    } catch (error) {
      clearTimeout(timer);
      const aborted = error instanceof Error && error.name === "AbortError";
      last = { ok: false, reason: aborted ? "timeout" : String(error) };
      if (attempt === UPSTREAM_RETRIES) break;
    }
    await sleep(RETRY_BASE_MS * 2 ** attempt + jitter());
  }
  // 只记一条带上下文的日志：上游名 + 原因 + 状态码，便于在 wrangler tail 里直接定位。
  console.error(JSON.stringify({ at: "upstream", label, reason: last.reason, status: last.status ?? null }));
  return last;
};

export const isFailure = (value: Response | UpstreamFailure): value is UpstreamFailure =>
  (value as UpstreamFailure).ok === false;
