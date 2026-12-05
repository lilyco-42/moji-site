const views = new Set(["home", "rank", "support", "search", "series", "read", "account"]);
const classes = new Set(["small-screen", "large-screen"]);
export function metricValue(input: unknown): [string, string] | null {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2) return null;
  const { view, screen } = input as { view?: unknown; screen?: unknown };
  return typeof view === "string" && typeof screen === "string" && views.has(view) && classes.has(screen)
    ? [view,screen] : null;
}
