# 共享服务器更新说明

## 在管理台升级

在「系统更新」中点击「检测版本」。当 GitHub 有更高的正式版本且页面显示「在线更新已就绪」时，可以点击「立即更新」。如需在关闭页面后自动升级，打开「自动静默更新」，选择 5 至 1440 分钟的间隔并保存。默认关闭，默认间隔 15 分钟。

实际安装会短暂重启 `any-web`。持久化管理会话保存在应用数据目录中，数据卷保留时无需重新登录。只有新版本通过验证后才会替换当前版本记录。回退后，同一提交的自动安装会被暂停，修复问题后可以手动重试。

## 运行方式

- 应用继续使用 Docker 模式。面板将任务写入 `data/update-job.json`，自动更新设置保存在 `data/update-state.json`。宿主机在 `data/update-agent.json` 刷新心跳。超过 30 秒未收到心跳时，面板暂停安装，仍可检测版本。
- `sulmate-any-update.timer` 每次任务结束约 8 秒后触发下一次检查。每次执行都先取得 `any` 项目锁，退出码 75 表示忙碌，后续定时任务会重试。空闲时仅检查本地任务并刷新心跳。GitHub 检测频率由管理台控制。
- 宿主机仅接受 `linjianyan0229/anyrouter-sigh` 的正式版。它重新查询发布记录及 Git 标签，核对提交和 GHCR 的 linux/amd64 清单摘要，在构建锁内拉取缺少的镜像，并校验镜像标签、启动方式和配置。项目目录和线上配置由 root 管理。业务容器无 Docker 套接字挂载。
- 宿主机从当前 Compose 配置生成仅替换镜像摘要的候选版本，保留运行凭据、数据挂载、网络和上游。容器就绪后调用共享发布工具，检查源站登录、退出、账号列表、公网标记和业务响应。新管理台登录需要 `{ username, password }`。若宿主机 `verify.py` 仍发送旧的 `{ password }` 请求，须在发布前同步更新并验证该脚本，不要放宽公网鉴权。若切换中断，下一次轮询按 root 私有的事务记录恢复原版本。
- 升级前如有 `data/credentials.enc`，宿主机将当时的加密文件复制到 `backups/`。备份仅 root 可读。应用回退只恢复镜像和配置，保留当前数据。另行安全备份运行密钥。遇到需要不兼容数据迁移的版本，先关闭自动更新并确认恢复方案，再计划迁移。

## 检查和回退

以下命令在宿主机运行。定时器应为 active，单次服务在两次执行之间为 inactive 属正常情况。

```bash
cd /opt/sulmate/apps/any
systemctl list-timers --all sulmate-any-update.timer
systemctl show -p Result -p ExecMainStatus sulmate-any-update.service
/usr/local/sbin/sulmate-lock project any bash /opt/sulmate/apps/any/release.sh check
```

首次成功升级后才会生成 `previous`。确认上一版本与当前数据兼容后可以手动回退。

```bash
/usr/local/sbin/sulmate-lock project any bash /opt/sulmate/apps/any/release.sh rollback
```

如需运维人员从命令行升级，令 `digest` 为新版本 linux/amd64 的 64 位十六进制摘要，`version` 为不带 v 的版本号，`revision` 为完整提交号。三者必须与 GitHub 正式版和 GHCR 一致。

```bash
/usr/local/sbin/sulmate-lock project any bash /opt/sulmate/apps/any/release.sh update "$digest" "$version" "$revision"
```

## 维护宿主机程序

本目录针对已初始化的 Sulmate 项目。依赖服务器已有的 `verify.py`、`compose.yaml`、`current`、`releases/`、共享锁和站点发布工具。勿将独立部署的 Compose 文件、更新容器或定时器混入此项目。应用镜像升级不会改写宿主机程序。

在私有暂存目录核对文件后，在同一个项目锁内执行安装或维护。将 `host_update.py` 和 `release.sh` 以 root 所有、权限分别为 600 和 700 安装到项目根目录，将同名 service 和 timer 以 644 安装至 `/etc/systemd/system/`。保留既有脚本备份，先用 `systemd-analyze verify` 检查两个单元。重新加载 systemd 单元定义后，启用并启动 `sulmate-any-update.timer`。项目锁释放后检查定时器、心跳以及登录后的「系统更新」。

隔离测试使用 Linux、Python 3.12 和临时目录，模拟外部服务，覆盖手动与自动更新、并发冲突、任务中断和回退。

```bash
python3 -I -B deploy/sulmate/test_host_update.py
node --test server/update.test.js
```
