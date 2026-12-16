import { useCallback, useEffect, useRef, useState } from "react";
export type User = { id: string; username: string };
type Session = {
  user: User | null;
  emailEnabled?: boolean;
  lilycoEnabled?: boolean;
  lilycoSession?: boolean;
  email?: string | null;
  pendingEmail?: string | null;
};
class ServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result === null)
      throw new ServiceError(
        result?.error ??
          (response.status === 429
            ? "请求受限，请稍后重试。"
            : "账号请求异常，请稍后重试。"),
        response.status,
      );
    return result as T;
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(
      controller.signal.aborted
        ? "连接超时，请重试。"
        : "连接中断，请检查网络后重试。",
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}
export function useSocialAccount() {
  const [user, setUser] = useState<User | null>(null);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(true);
  const [mail, setMail] = useState({
    emailEnabled: false,
    lilycoEnabled: false,
    lilycoSession: false,
    email: null as string | null,
    pendingEmail: null as string | null,
  });
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const data = await api<Session>("/api/account/session");
        if (current !== generation.current) return;
        if (data.user !== null && (!data.user?.id || !data.user.username))
          throw new ServiceError("账号响应格式异常。", 200);
        setUser(data.user);
        setMail({
          emailEnabled: !!data.emailEnabled,
          lilycoEnabled: !!data.lilycoEnabled,
          lilycoSession: !!data.lilycoSession,
          email: data.email ?? null,
          pendingEmail: data.pendingEmail ?? null,
        });
        setProblem("");
        setLoading(false);
        return;
      } catch (error) {
        if (current !== generation.current) return;
        const status = error instanceof ServiceError ? error.status : 0;
        if (!attempt && (!status || status >= 500)) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (current !== generation.current) return;
          continue;
        }
        setProblem(
          status === 429
            ? "账号请求受限，请稍后重试。"
            : status
              ? "无法检查登录状态（HTTP " + status + "），可重新登录。"
              : "检查登录状态时连接中断或超时，可重新登录。",
        );
        // A failed follow-up probe must not discard a successful sign-in.
        setLoading(false);
        return;
      }
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);
  return { user, setUser, loading, problem, refresh, ...mail };
}
