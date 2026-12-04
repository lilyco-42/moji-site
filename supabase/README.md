# 墨页 · Supabase / Postgres 接入

目录检索继续留在 Cloudflare D1（理由见 `manga-api/docs/benchmark.md` 第 11 节），
这里接的是 **许愿（wish）真实落库** —— D1 免费额度每天 10 万行写入已被十万册目录导入用掉，
原来的许愿只能塞进 R2 的 `wishes/feed/*.json`。

## 结构

| 文件 | 作用 |
| --- | --- |
| `migrations/0001_init.sql` | `series` / `wish` 两张表、三个检索索引、RLS、`search_series()` 检索函数 |
| `migrations/0002_wish_public_view.sql` | `wish_public` 只读视图（隐藏 `client` 指纹），给匿名读「最近的许愿」 |

`series` 的列与 D1 完全同名同类型，Pages Functions 换后端时查询语义不变。

## 部署到托管 Supabase

1. 在 supabase.com 新建项目（免费档即可），记下 Project URL 与 `anon` key。
2. 把两个 migration 按顺序粘进 SQL Editor 执行，或用 CLI：
   ```bash
   supabase link --project-ref <PROJECT_REF>
   supabase db push
   ```
3. 灌目录（可选，只有想在 Postgres 上跑检索才需要）：
   ```bash
   # 后端仓库里先把 D1 导出转成 CSV
   cd ../manga-api && python3 tools/d1_to_postgres.py --sql /tmp/moji-d1.sql --out /tmp/pg-series.csv
   ```
   然后在 Supabase SQL Editor 里用 `copy public.series (...) from stdin with (format csv);` 贴入，
   或者用 `psql "$DATABASE_URL" -c "\copy public.series (...) from '/tmp/pg-series.csv' with (format csv)"`。
4. 给 Pages 项目加两个变量（Production + Preview）：
   ```
   SUPABASE_URL      = https://<ref>.supabase.co/rest/v1
   SUPABASE_ANON_KEY = <anon key>
   ```
   `npx wrangler pages secret put SUPABASE_URL --project-name moji` 之后同样再 put 一次 anon key。

## 站点的双后端行为

`functions/api/[[route]].ts` 里 `rest(env)` 只在 `SUPABASE_URL` 存在时返回配置，所以：

- 配了：`/api/search` 走 `rpc/search_series`（前缀优先 + 中段补齐一次往返）、
  `/api/trending` 走 `series?source=neq.readable`、`/api/request` 真写 `wish` 表、
  `/api/requests` 读 `wish_public`；响应里 `backend: "postgres"`。
- 没配，或者 Postgres 这次请求失败：静默回落 D1 / R2，响应里 `backend: "d1"` / `"r2"`。
  站点不会因为 Supabase 抖动而白屏。
- `GET /api/health` 直接报当前生效的后端：`{"ok":true,"catalog":"postgres"}`。

## 权限模型（撞过的坑）

- `anon` 只有 `series` 的 `select` 与 `wish` 的 `insert`；对 `wish` 没有 `select`，
  所以 **插入时不能带 `Prefer: return=representation`**（`RETURNING` 需要 select，会 401）。
  站点用 `Prefer: return=minimal`，回执走服务端。
- 「最近的许愿」走 `wish_public` 视图（只暴露 `id/title/note/created_at`），不给 `wish` 表读权限，
  避免把 `client` 指纹与全部记录暴露出去。
- 服务端要读全量（含 `client`）时用 `service_role` key，不要下发给浏览器。

## 本地校验（不需要 Supabase 账号）

```bash
docker run -d --name moji-pg -e POSTGRES_PASSWORD=moji -e POSTGRES_DB=moji -p 55432:5432 postgres:16-alpine
docker cp supabase/migrations/0001_init.sql moji-pg:/tmp/0001.sql
docker cp supabase/migrations/0002_wish_public_view.sql moji-pg:/tmp/0002.sql
docker exec -e PGPASSWORD=moji moji-pg psql -U postgres -d moji -v ON_ERROR_STOP=1 -f /tmp/0001.sql
docker exec -e PGPASSWORD=moji moji-pg psql -U postgres -d moji -v ON_ERROR_STOP=1 -f /tmp/0002.sql

# 起一个 PostgREST 冒充 Supabase 的 REST 层（本地裸 PostgREST 没有 JWT secret，只能给 anon 角色）
docker run -d --name moji-pgrst --network host \
  -e PGRST_DB_URI=postgres://postgres:moji@127.0.0.1:55432/moji \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_SERVER_PORT=3999 \
  postgrest/postgrest:v12.2.3

# 用 Pages dev 指向它，验证三条路径
npx wrangler pages dev dist --port 8789 --binding SUPABASE_URL=http://127.0.0.1:3999
curl -s 'http://127.0.0.1:8789/api/health'
curl -s 'http://127.0.0.1:8789/api/search?q=horse&limit=3'
curl -s 'http://127.0.0.1:8789/api/requests'
```

注意本地 PostgREST **不要**同时给 `SUPABASE_ANON_KEY`：裸 PostgREST 没配 `PGRST_JWT_SECRET`，
带了 `Authorization: Bearer ...` 会直接 500（`Server lacks JWT secret`）。托管 Supabase 必须带。

## 实测（本地 moji-pg + PostgREST 12.2.3）

- 灌 108,569 行目录：`\copy` 0.45 s，三个索引 0.95 s，整库 49 MB。
- `/api/search?q=horse`：`mode: rpc`、首条 `skin-horse`（可读作品置顶），一次往返。
- `/api/trending?limit=3`：`backend: postgres`，返回 My Hero Academia / Tokyo Ghoul / One Piece。
- `/api/requests`：`backend: postgres`，从 `wish_public` 读到两条。
- anon 直读 `wish` 表 → `401`；`insert ... returning` → 权限拒绝；视图读 → 200。逐条与上面的权限模型一致。
