# 墨页 Lilyco 登录

启用前把 `migrations/0009_lilyco_account.sql` 或 `supabase/migrations/0010_lilyco_account.sql` 应用到当前社区数据库，确认主站授权服务可用，然后将 Pages 的 `LILYCO_ACCOUNT_ENABLED` 设置为 `1`。

登录使用固定回调与一次性 PKCE 授权码。旧墨页用户先登录墨页，再明确选择关联时才绑定原账号，原有收藏与评论的账号 ID 保持一致。绑定冲突会停止关联。新用户会建立一份与 Lilyco 身份对应的墨页个人资料。

中央登录凭证始终留在主站。通过新登录创建的墨页业务会话只写入墨页自己的 host-only Cookie。旧入口用于验证已有账号归属。
