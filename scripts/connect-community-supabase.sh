#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -t 0 ]; then
  echo '请在 CachyOS 自己的终端运行，不要从聊天发送连接串。' >&2
  exit 1
fi
printf '%s' '粘贴 Supabase「Connect → Transaction pooler」管理员连接串（输入不会显示）：' >&2
IFS= read -r -s admin_url </dev/tty
printf '\n' >&2
printf '%s' "$admin_url" | node scripts/connect-community-supabase.mjs "$@"
unset admin_url
