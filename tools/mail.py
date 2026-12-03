#!/usr/bin/env python3
"""墨页邮箱管理 CLI：通过 Cloudflare Email Routing API 管理 lilyco42.top 的收件别名。

用法：
    python3 tools/mail.py list
    python3 tools/mail.py add <alias> [--to dest@example.com] [--name 备注]
    python3 tools/mail.py remove <alias>
    python3 tools/mail.py destinations
    python3 tools/mail.py catchall [--to dest@example.com]

凭据取自 wrangler 的 OAuth token（~/.config/.wrangler/config/default.toml）。
该 token 的 scopes 含 email_routing:write，但没有 dns_records 权限，
所以本脚本只能改收信规则，不能改 DNS。
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ZONE_NAME = "lilyco42.top"
API = "https://api.cloudflare.com/client/v4"
WRANGLER_CONFIG = Path.home() / ".config" / ".wrangler" / "config" / "default.toml"


def token() -> str:
    text = WRANGLER_CONFIG.read_text()
    match = re.search(r'oauth_token = "([^"]+)"', text)
    if not match:
        sys.exit("找不到 wrangler oauth_token，先跑一次 npx wrangler login")
    return match.group(1)


def call(method: str, path: str, body: dict | None = None) -> dict:
    cmd = ["curl", "-s", "-X", method, "-H", "Authorization: Bearer " + token()]
    if body is not None:
        cmd += ["-H", "Content-Type: application/json", "-d", json.dumps(body, ensure_ascii=False)]
    cmd.append(API + path)
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    data = json.loads(out or "{}")
    if not data.get("success"):
        sys.exit("API 失败: " + json.dumps(data.get("errors"), ensure_ascii=False))
    return data


def zone_id() -> str:
    data = call("GET", "/zones?name=" + ZONE_NAME)
    return data["result"][0]["id"]


def rules(zone: str) -> list[dict]:
    return call("GET", f"/zones/{zone}/email/routing/rules")["result"]


def forward_of(rule: dict) -> str:
    for action in rule.get("actions", []):
        if action.get("type") == "forward":
            return ",".join(action.get("value", []))
    return "-"


def cmd_list(_args: argparse.Namespace) -> None:
    zone = zone_id()
    print(f"{'别名':38} {'转发到':26} 状态")
    print("-" * 78)
    for rule in rules(zone):
        matchers = rule.get("matchers", [])
        target = "全部地址 (catch-all)" if matchers and matchers[0]["type"] == "all" else ",".join(
            m.get("value", "") for m in matchers
        )
        print(f"{target:38} {forward_of(rule):26} {'启用' if rule.get('enabled') else '停用'}")


def cmd_add(args: argparse.Namespace) -> None:
    zone = zone_id()
    address = args.alias if "@" in args.alias else f"{args.alias}@{ZONE_NAME}"
    body = {
        "name": args.name or address,
        "enabled": True,
        "matchers": [{"type": "literal", "field": "to", "value": address}],
        "actions": [{"type": "forward", "value": [args.to]}],
    }
    rule = call("POST", f"/zones/{zone}/email/routing/rules", body)["result"]
    print(f"已创建 {address} -> {args.to}  (tag {rule['tag']})")


def cmd_remove(args: argparse.Namespace) -> None:
    zone = zone_id()
    address = args.alias if "@" in args.alias else f"{args.alias}@{ZONE_NAME}"
    for rule in rules(zone):
        values = [m.get("value", "") for m in rule.get("matchers", [])]
        if address in values:
            call("DELETE", f"/zones/{zone}/email/routing/rules/{rule['tag']}")
            print("已删除规则:", address)
            return
    sys.exit("没有找到这个别名: " + address)


def cmd_destinations(_args: argparse.Namespace) -> None:
    account = call("GET", "/accounts")["result"][0]["id"]
    data = call("GET", f"/accounts/{account}/email/routing/addresses")
    for row in data["result"]:
        print(f"{row['email']:30} {'已验证' if row.get('verified') else '待验证'}")


def cmd_catchall(args: argparse.Namespace) -> None:
    zone = zone_id()
    if not args.to:
        data = call("GET", f"/zones/{zone}/email/routing/rules/catch_all")["result"]
        print("catch-all:", forward_of(data) if data.get("enabled") else "未启用")
        return
    body = {
        "name": "墨页 catch-all",
        "enabled": True,
        "matchers": [{"type": "all"}],
        "actions": [{"type": "forward", "value": [args.to]}],
    }
    call("PUT", f"/zones/{zone}/email/routing/rules/catch_all", body)
    print("catch-all 已指向", args.to)


def main() -> None:
    parser = argparse.ArgumentParser(description="墨页邮箱别名管理")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("list", help="列出收信规则").set_defaults(func=cmd_list)

    add = sub.add_parser("add", help="新增别名")
    add.add_argument("alias")
    add.add_argument("--to", required=True, help="已验证的转发目标邮箱")
    add.add_argument("--name", default=None)
    add.set_defaults(func=cmd_add)

    remove = sub.add_parser("remove", help="删除别名")
    remove.add_argument("alias")
    remove.set_defaults(func=cmd_remove)

    sub.add_parser("destinations", help="列出已验证的转发目标").set_defaults(func=cmd_destinations)

    catchall = sub.add_parser("catchall", help="查看或设置 catch-all")
    catchall.add_argument("--to", default=None)
    catchall.set_defaults(func=cmd_catchall)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
