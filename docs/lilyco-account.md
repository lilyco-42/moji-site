# 墨页 Lilyco 登录

当前使用 [Cloudflare Pages 账号服务](lilyco-resource-account.md) 和 D1 关联表。生产启用顺序见[网站架构](site-architecture.md)。

登录使用固定回调与一次性 PKCE 授权码。旧墨页用户先登录墨页，再明确选择关联时才绑定原账号，原有收藏与评论的账号 ID 保持一致。绑定冲突会停止关联。新用户会建立一份与 Lilyco 身份对应的墨页个人资料。

中央会话仅在墨页账号域有效，业务站分别签发自己的登录 Cookie。

在 moji.lilyco42.top 上，默认登录入口为 /api/account/lilyco/start。主站负责密码、邮箱注册和找回。旧墨页账号入口仅用于既有资料登录、找回和确认关联。账号页依据 /session 中的 lilycoSession 区分当前会话来源，不能用它判断两个同名账号是否属于同一个人。
