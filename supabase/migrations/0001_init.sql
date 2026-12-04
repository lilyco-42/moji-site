-- 墨页 · Postgres / Supabase 初始结构
-- 对应 Cloudflare D1 里的 series 表；字段名保持一致，Pages Functions 换后端时不用改查询语义。

create extension if not exists pg_trgm;

create table if not exists public.series (
  id          text primary key,
  title       text not null,
  year        integer,
  popularity  integer not null default 0,
  cover       text,
  source      text not null,
  chapters    integer,
  categories  text
);

-- 前缀搜索走 btree(lower(title))，中段匹配走 trigram GIN；两条路径都要覆盖，
-- 否则 ILIKE '%kw%' 会退化成全表扫描（十万行约 100 ms）。
create index if not exists series_title_lower_idx on public.series (lower(title) text_pattern_ops);
create index if not exists series_title_trgm_idx on public.series using gin (title gin_trgm_ops);
create index if not exists series_popularity_idx on public.series (popularity desc);

-- 许愿。D1 里因为日写入额度已用在目录导入，改存 R2；换到 Supabase 后这里可以真正落库。
create table if not exists public.wish (
  id          bigserial primary key,
  title       text not null check (char_length(title) between 2 and 120),
  note        text not null default '' check (char_length(note) <= 500),
  client      text not null,
  created_at  timestamptz not null default now()
);

create index if not exists wish_client_window_idx on public.wish (client, created_at desc);
create index if not exists wish_created_idx on public.wish (created_at desc);

-- 托管 Supabase 里 anon / authenticated 已由平台建好；本地裸 postgres 校验时需自建，故加存在性判断。
do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
end
$roles$;

-- 行级安全：目录只读公开，许愿表只允许匿名插入、不允许匿名读取（列表走服务端聚合）。
alter table public.series enable row level security;
alter table public.wish enable row level security;

drop policy if exists series_read on public.series;
create policy series_read on public.series for select using (true);

drop policy if exists wish_insert on public.wish;
create policy wish_insert on public.wish for insert to anon, authenticated with check (true);

-- 匿名角色只拿最小权限：系列表 select、许愿表 insert，其它一律不给。
-- 注意：anon 没有 select 权限，所以 `insert ... returning id` 会报 permission denied for table wish
-- （RETURNING 需要 select）。客户端只发纯 insert；要回执 id 就走服务端 service_role。
revoke all on public.series from anon, authenticated;
grant select on public.series to anon, authenticated;
revoke all on public.wish from anon, authenticated;
grant insert on public.wish to anon, authenticated;
grant usage, select on sequence public.wish_id_seq to anon, authenticated;

-- 检索函数：前缀优先（按人气），不足再用中段补齐，与 D1 版 /api/search 的行为一致。
create or replace function public.search_series(q text, lim integer default 24)
returns table (id text, title text, year integer, popularity integer, cover text, source text)
language sql stable as $$
  with prefix as (
    select s.* from public.series s
    where lower(s.title) like lower(q) || '%'
    order by s.popularity desc
    limit lim
  ),
  contains as (
    select s.* from public.series s
    where s.title ilike '%' || q || '%'
    order by s.popularity desc
    limit lim
  )
  select id, title, year, popularity, cover, source from (
    select * from prefix
    union all
    select c.* from contains c
    where c.id not in (select p.id from prefix p)
  ) merged
  limit lim;
$$;

grant execute on function public.search_series(text, integer) to anon, authenticated;