# AnyRouter Insights

AnyRouter 账号数据面板，使用 Vue 3、Element Plus、JavaScript 和 Node.js，支持本地运行和 Docker 部署。个人访问令牌会优先用于读取账号数据。也可保存会话 Cookie，通过站点原生刷新接口获取短期令牌。

## 功能

- 读取 `/api/user/self` 的余额、累计消耗、请求次数和套餐信息。
- 按月读取 `/api/user/checkin` 的签到状态与奖励记录。
- 管理多个 AnyRouter 账号，分别加密保存凭据和监控缓存，并可切换当前账号。
- 添加账号后自动读取 `/api/user/self` 和 `/api/user/checkin`。打开请求记录页时直接读取 `/api/log/self`。
- 默认汇总全部账号，选择账号后展示该账号的数据。请求记录合并后按时间分页，并标明账号。
- 从 `/api/status` 读取站点额度换算比例。
- 服务端识别当前 `acw_sc__v2` JS 验证页，从本次响应生成验证 Cookie，并最多重试一次。
- 保存站点返回的轮换 Cookie。站点验证 Cookie 可与个人访问令牌一起发送，包含 `new_api_refresh` 的 Cookie 可用于短期会话令牌刷新。短期访问令牌只保留在 Node.js 进程内存中。
- 各账号的个人令牌与 Cookie 使用 AES-256-GCM 加密后保存在 `data/credentials.enc`。
- 首次启动自动生成本地管理密码和加密密钥，并写入被 Git 忽略的 `.env`。

个人访问令牌的权限由 AnyRouter 站点决定。令牌具备相应读取权限时，面板直接查询所选账号的资料、签到摘要和 self 请求记录，不请求请求正文。每个账号可开启每日自动签到并独立设置时间，也可点击“立即签到”。已保存的旧版单账号凭据会在读取时迁移为一个账号。

可在 `.env` 中设置 `UPSTREAM_PROXY=http://127.0.0.1:7890`，让服务端通过本地 HTTP(S) 代理访问 AnyRouter。修改代理地址后重启 Node 服务。

## 本地启动

需要 Node.js 22 或更新版本。

```powershell
npm install
npm run dev
```

打开 `http://127.0.0.1:5173`。首次启动时，Node 服务会在终端显示一次管理密码，并将其保存在 `.env`。之后可从 `.env` 的 `ADMIN_PASSWORD` 查阅。开发模式需要同时运行 Vite 和 Node 服务。

生产构建：

```powershell
npm run build
$env:NODE_ENV = "production"
npm start
```

生产界面由 Node 服务提供，默认监听 `127.0.0.1:3000`。

## Docker 部署

在项目目录中运行以下命令。需要 Docker Engine 和 Docker Compose v2，镜像使用 Node.js 24。

```bash
docker compose up -d --build
docker compose logs anyrouter
```

默认入口为 `http://127.0.0.1:3000`。首次启动会生成管理密码，在日志中显示一次，随后保存在数据卷的 `/app/data/runtime.env`。账号、签到计划和历史记录保存在同一个命名数据卷。容器重建时会读取已保存的密钥。已有 `.env` 中的 ADMIN_PASSWORD 和 APP_SECRET 会被传入容器。

需要自定义配置时，复制 `.env.example` 为 `.env`。PORT 控制宿主机端口，BIND_ADDRESS 控制宿主机监听地址，容器内部固定监听 3000。服务器需要通过外部地址访问时设置 BIND_ADDRESS=0.0.0.0。UPSTREAM_PROXY 可以填写服务器可达的 HTTP(S) 代理。使用宿主机代理时填写 `http://host.docker.internal:7890`，代理需允许容器网络连接。

现有本机账号迁移时，在同一目录保留原 `.env`，先创建数据卷，再将凭据文件复制进去。

```bash
docker compose create --build
docker compose cp ./data/credentials.enc anyrouter:/app/data/credentials.enc
docker compose run --rm --user root --no-deps anyrouter chown -R node:node /app/data
docker compose up -d
```

备份需要同时保存 runtime.env、credentials.enc 和外部配置中使用的 APP_SECRET。健康检查地址为 `/api/health`，返回服务状态、版本和提交标识。自动更新会等待正在执行的签到完成或最多 110 秒。

## GitHub 自动构建与版本发布

上传整个项目到 GitHub 后，`.github/workflows/release.yml` 会自动运行。推送到仓库默认分支会执行测试、前端构建、项目打包、双架构镜像构建和 Release 发布。其他分支和 Pull Request 执行测试与前端构建。

首次版本取自 package.json，目前为 v1.0.0。后续默认分支推送自动递增补丁版本。需要发布较大的版本时，可以提前修改 package.json 的 version，或在 Actions 的 Build and release 中手动运行并选择 patch、minor 或 major。重复运行同一个已发布提交会复用其版本标签。工作流中的版本改写发生在构建目录，发布标签指向触发构建的源提交。

每次成功发布包含以下内容。

- Git 版本标签和 GitHub Release，例如 v1.0.1。
- 根据上一版本到当前提交的提交消息生成更新日志。
- 包含 dist、服务端和构建源文件的 tar.gz 与 zip 项目包。
- CHANGELOG.md、release-manifest.json 和 SHA256SUMS。
- GHCR 的 linux/amd64 与 linux/arm64 镜像，提供 v1.0.1、1.0.1 和 latest 标签。

latest 在版本镜像和 Release 都发布成功后更新。默认 GITHUB_TOKEN 用于发布，工作流已声明 contents 和 packages 写入权限。仓库需要允许 Actions 使用这些权限。第一次生成的 GHCR 包可在 GitHub Packages 中设置可见性，私有镜像的服务器需要通过 docker login ghcr.io 登录有 read:packages 权限的账号。

GitHub 压缩项目包解压后执行以下命令运行预构建版本。

```bash
npm ci --omit=dev
NODE_ENV=production npm start
```

项目包采用明确的文件清单，上传前也应遵守 `.gitignore`，将本机 .env、data 和 node_modules 保留在本地。

## Docker 自动更新

将已发布镜像写入服务器项目目录的 `.env`，镜像地址与 GitHub 仓库路径一致并使用小写。

```dotenv
ANYROUTER_IMAGE=ghcr.io/linjianyan0229/anyrouter-sigh:latest
BIND_ADDRESS=127.0.0.1
PORT=3000
```

启动或手动更新使用以下命令。

```bash
docker compose pull anyrouter
docker compose up -d --no-build
bash scripts/docker-update.sh
```

自动更新脚本使用文件锁防止并发执行，检查镜像变化，启动新版后等待健康检查。新版未通过健康检查会恢复更新前的镜像。账号数据继续使用原命名卷。

在 Linux 服务器上，将项目放到 `/opt/anyrouter`，然后安装 systemd 定时器。使用其他目录时，先修改 service 文件中的 WorkingDirectory 和 ExecStart。

```bash
sudo install -m 644 deploy/anyrouter-update.service /etc/systemd/system/
sudo install -m 644 deploy/anyrouter-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now anyrouter-update.timer
systemctl list-timers anyrouter-update.timer
journalctl -u anyrouter-update.service
```

定时器会每 15 分钟检查 latest 镜像。私有 GHCR 包需要为执行定时器的用户完成 docker login。回退到固定版本时修改 ANYROUTER_IMAGE 的版本标签，再运行更新脚本。

## 多账号与服务端刷新

添加账号需要填写站点地址、数字用户 ID 和个人访问令牌。账号名称用于区分账号。个人令牌需要具备资料、签到和请求记录的查看权限，编辑时留空保留已保存令牌。

验证 Cookie 中的 acw_sc__v2、acw_tc、cdn_sec_tc 为可选字段，每项只填写值。Node 会从站点当前支持的验证响应更新 acw_sc__v2、保存响应 Cookie 并重试一次，更新内容加密保存。new_api_has_session 是会话状态标记，表单无需填写。已有 new_api_refresh 凭据的旧账号继续支持短期令牌刷新。

保存账号后自动读取数据。默认展示全部账号，清空账号选择也会返回全部账号。余额按各账号站点的比例换算后汇总，读取失败的账号会显示原因，并从本次汇总中排除。账号监控仍显示该账号最近一次成功读取的数据和时间。

点击“刷新全部”或“刷新账号”会通过服务端使用保存的字段请求站点，按需更新验证 Cookie，并重新读取数据。请求记录页面同时重新查询当前范围。旧浏览器同步接口与扩展已移除。验证页结构变化或出现其他验证方式时会显示服务端错误。

## 定时签到与额度确认

从账号卡片的签到计划入口或签到记录页的“签到设置”打开独立弹窗，开启每日自动签到并设置 HH:mm 时间，统一使用北京时间（Asia/Shanghai）。“保存签到设置”提交该账号的签到计划。“账号资料”使用独立弹窗管理资料与凭据。现有账号默认关闭，时间输入框默认 09:00，保存开启后生效。Node 服务每 15 秒检查到期账号。关闭页面后任务继续执行，服务停止期间不执行，启动后会补做当天已到时间的任务。

签到前先核对站点当天记录，再调用 POST /api/user/checkin。已签到的账号直接确认记录。提交后重新读取签到记录与余额，保存确认奖励、签到前余额、签到后余额及时间。页面展示“今日签到 +$25.00”和实际余额变化。此前在其他地方完成的签到可显示奖励，签到前余额会标为未记录。若期间还有 API 消耗，实测余额变化可能与奖励金额不同。

每天的运行状态保存在加密凭据文件中。同一账号的并发请求合并执行，失败后每 5 分钟核对重试。进程重启后先核对站点是否已签到，再决定是否提交。签到页面会自动更新执行结果，历史记录显示已保存的前后余额。

## 数据和密钥

`.env` 保存本地管理密码与加密密钥，`data/credentials.enc` 保存加密后的站点凭据及监控缓存。请保留 `.env` 备份。若更换 `APP_SECRET`，先前保存的凭据将无法解密。短期 Bearer 令牌和请求正文不会写入磁盘。
