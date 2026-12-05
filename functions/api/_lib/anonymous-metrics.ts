import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sameMojiOrigin } from "./same-origin";

type MetricPoint = { indexes: string[]; blobs: string[]; doubles: number[] };
export type AnonymousMetricsBindings = {
  MOJI_ANONYMOUS_METRICS?: { writeDataPoint(point: MetricPoint): void };
  MOJI_ANONYMOUS_METRICS_ENABLED?: string;
};

function coarseCountry(request: Request): string {
  const country = (request as Request & {cf?: {country?: unknown}}).cf?.country;
  return typeof country === "string" && /^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "ZZ"
    ? country : "unknown";
}
function respectingOptOut(request: Request) {
  return request.headers.get("Sec-GPC") === "1" || request.headers.get("DNT") === "1";
}
function available(env: AnonymousMetricsBindings) {
  return env.MOJI_ANONYMOUS_METRICS_ENABLED === "1" && !!env.MOJI_ANONYMOUS_METRICS;
}

export function createAnonymousMetricsRoutes() {
  const app = new Hono<{ Bindings: AnonymousMetricsBindings; Variables: { country:string } }>();
  app.use("*",async(c,next)=>{ c.header("Cache-Control","no-store"); await next(); });
  app.get("/anonymous", c => c.json({available: available(c.env) && !respectingOptOut(c.req.raw)}));
  app.post("/anonymous", async (c,next) => {
    const {raw} = c.req;
    if (!sameMojiOrigin(raw.url, raw.headers.get("origin") ?? undefined)) return c.body(null,403);
    if (!available(c.env) || respectingOptOut(raw)) return c.body(null,204);
    c.set("country",coarseCountry(raw));
    await next();
  }, bodyLimit({maxSize:96,onError:c=>c.body(null,413)}), async c => {
    const {raw}=c.req;
    if (!/^application\/json(?:;|$)/i.test(raw.headers.get("content-type") ?? "")) return c.body(null,415);
    const event: unknown = await c.req.json().catch(()=>null);
    if (!event || typeof event !== "object" || Array.isArray(event) || Object.keys(event).length!==2) return c.body(null,400);
    const { consent, screen } = event as {consent?:unknown;screen?:unknown};
    if (consent!==true || (screen!=="small" && screen!=="medium" && screen!=="large")) return c.body(null,400);
    try {
      // Constant sampling key and only coarse dimensions, never request metadata such as IP, UA or cookies.
      c.env.MOJI_ANONYMOUS_METRICS?.writeDataPoint({indexes:["moji"],blobs:[screen,c.get("country")],doubles:[1]});
    } catch {
      return c.body(null,503);
    }
    return c.body(null,204);
  });
  return app;
}
