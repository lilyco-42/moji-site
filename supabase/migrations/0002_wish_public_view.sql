-- 墨页 · 许愿公开视图
-- anon 对 wish 表没有 select 权限（避免把 client 指纹与全部记录暴露出去）；
-- 但站点首页要展示「最近的许愿」，所以单独开一个只含安全列的视图给匿名读。

create or replace view public.wish_public as
  select id, title, note, created_at from public.wish;

-- 视图默认以属主（postgres / supabase_admin）身份执行，绕过底层表的 RLS；
-- 也就是说匿名只能看到这里列出的三列，看不到 client。
grant select on public.wish_public to anon, authenticated;

-- 显式撤掉可能从 public schema 默认权限继承来的写权限。
revoke all on public.wish_public from anon, authenticated;
grant select on public.wish_public to anon, authenticated;
