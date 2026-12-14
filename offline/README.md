# 夸克离线归档

在有本地图片、Kuake Studio 登录态和 Wrangler R2 写入权限的主机运行。先用 npm ci 安装依赖，设置 MOJI_IMAGES 指向包含作品目录的原图根目录，KUAKE_STUDIO 指向客户端可执行文件。凭据由各客户端管理。

- node offline/sync.mjs --hot 在本地生成 CBZ。只从站点获取周榜作品 ID，按本地目录与许可过滤，连同精选作品每轮最多四部。
- node offline/sync.mjs --hot --publish 另行上传到站长网盘、创建长期分享并登记到 R2。登录读者在对应章节打开夸克，自行确认转存。公开救援页只列出 public/offline-mirrors.json 中审核过的链接。
- 建议每六小时串行运行。周榜失败时仍处理精选作品，退出码为非零。默认状态目录 ~/.local/share/moji-archives 需持久保留，重复执行会跳过已完成的上传和登记。若分享已撤销，先移除公开清单中的链接，再检查云端文件和本地状态。

## GitHub 托管归档

Offline archives 仅从 main 运行，每六小时检查一次。archive 环境的 KUAKE_COOKIE 仅在同步步骤使用，过期后用 gh secret set KUAKE_COOKIE --env archive 通过标准输入更新。MOJI_ARCHIVE_KEY 由 Pages 和 archive 环境共享，仅开放 shared/archive-allowed.json 中的图像读取与归档清单。手动运行 gh workflow run archive.yml 即可补跑。不要同时启用本地发布定时器。

公开的 /api/offline-index 只包含作品元数据和转存链接。R2 的 offline/v1/ 保存各书清单摘要，更新图片时应同时更新书目内的页面路径或版本。撤销分享后移除相应登记并重新运行。任务只处理精选和周榜中的许可作品，不上传个人阅读记录。
