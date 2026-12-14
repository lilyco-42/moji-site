# 夸克离线归档

在有本地图片、Kuake Studio 登录态和 Wrangler R2 写入权限的主机运行。先用 npm ci 安装依赖，设置 MOJI_IMAGES 指向包含作品目录的原图根目录，KUAKE_STUDIO 指向客户端可执行文件。凭据由各客户端管理。

- node offline/sync.mjs --hot 在本地生成 CBZ。只从站点获取周榜作品 ID，按本地目录与许可过滤，连同精选作品每轮最多四部。
- node offline/sync.mjs --hot --publish 另行上传到站长网盘、创建长期分享并登记到 R2。登录读者在对应章节打开夸克，自行确认转存。公开救援页只列出 public/offline-mirrors.json 中审核过的链接。
- 建议每六小时串行运行。周榜失败时仍处理精选作品，退出码为非零。默认状态目录 ~/.local/share/moji-archives 需持久保留，重复执行会跳过已完成的上传和登记。若分享已撤销，先移除公开清单中的链接，再检查云端文件和本地状态。
