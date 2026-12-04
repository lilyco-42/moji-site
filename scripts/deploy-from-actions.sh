#!/usr/bin/env bash
# 把 GitHub Actions 最近一次成功构建的产物拉下来，用本机 wrangler 登录态发布到 Pages。
#
# 为什么需要它：仓库里的 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 需要有人在 Cloudflare
# 控制台手工建 token 才能配；在那之前，构建仍然由 Actions 完成（可复现、有日志、有产物归档），
# 发布这一步用本机的 wrangler OAuth 登录态补上。
#
# 用法：scripts/deploy-from-actions.sh [run-id]
set -euo pipefail

REPO="${REPO:-lilyco-42/moji-site}"
PROJECT="${PROJECT:-moji}"
BRANCH="${BRANCH:-main}"
OUT="${OUT:-.actions-dist}"

cd "$(dirname "$0")/.."

RUN_ID="${1:-}"
if [ -z "$RUN_ID" ]; then
  RUN_ID=$(gh run list -R "$REPO" --workflow build --branch "$BRANCH" --status success --limit 1 --json databaseId --jq '.[0].databaseId')
fi
if [ -z "$RUN_ID" ] || [ "$RUN_ID" = "null" ]; then
  echo "找不到成功的 build run，先在 Actions 里跑一次 workflow_dispatch" >&2
  exit 1
fi

echo "拉取 run $RUN_ID 的 dist 产物 → $OUT"
rm -rf "$OUT"
mkdir -p "$OUT"
gh run download "$RUN_ID" -R "$REPO" -n dist -D "$OUT"

echo "产物：$(du -sh "$OUT" | cut -f1)，$(find "$OUT" -type f | wc -l) 个文件"
test -f "$OUT/index.html"

npx wrangler pages deploy "$OUT" --project-name "$PROJECT" --branch "$BRANCH"
