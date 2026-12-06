// The production Pages proxy keeps the browser Origin but forwards to this exact Pages origin.
// Do not use caller-supplied X-Forwarded-Host or permit arbitrary subdomains.
const MOJI_SITE = "https://moji.lilyco42.top";
const CUTOUT_SITE = "https://cutout.lilyco42.top";
const MOJI_PAGES = "https://moji-1cx.pages.dev";

export function sameMojiOrigin(currentUrl: string, origin?: string) {
  if (!origin || origin === "null") return false;
  const actual = new URL(currentUrl).origin;
  return (
    actual === origin ||
    (actual === MOJI_PAGES && (origin === MOJI_SITE || origin === CUTOUT_SITE)) ||
    (actual === MOJI_SITE && origin === CUTOUT_SITE)
  );
}
