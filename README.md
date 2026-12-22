# AnyRouter Insights

AnyRouter / New-API 和 Sub2API 多账号数据面板，使用 Vue 3、Element Plus、JavaScript 和 Node.js，支持本地运行和 Docker 部署。

## 功能

- 读取 `/api/user/self` 的余额、累计消耗、请求次数和套餐信息。
- 按月读取 `/api/user/checkin` 的签到状态与奖励记录。
- 管理多个站点的账号，分别加密保存凭据和监控缓存，并可切换当前账号。
- Sub2API 通过 `/api/v1/auth/me`、`/api/v1/check-in/status` 和 `/api/v1/check-in/calendar` 同步资料、美元余额、今日状态和月度奖励，通过 `/api/v1/usage/dashboard/stats` 获取累计实付消耗和请求次数。
- 默认汇总全部账号，选择账号后展示该账号的数据。请求记录合并后按时间分页，并标明账号。
- 从 `/api/status` 读取站点额度换算比例。
- 服务端识别当前 `acw_sc__v2` JS 验证页，从本次响应生成验证 Cookie，并最多重试一次。
- AnyRouter 支持个人访问令牌和验证 Cookie，旧账号的 `new_api_refresh` 仍可用于获取短期会话令牌。
- 各账号的凭据和监控缓存使用 AES-256-GCM 加密后保存在 `data/credentials.enc`。
- 管理台使用账号和密码登录。管理账号默认为 `admin`，可通过 `ADMIN_USERNAME` 修改。首次启动自动生成管理密码和加密密钥，并写入被 Git 忽略的 `.env`。
- 管理会话保存在数据目录的 `sessions.json`，仅存 Token 的 SHA-256 摘要。会话没有服务端过期时间，主动退出会吊销当前设备会话，修改管理账号、密码或 `APP_SECRET` 会使所有旧会话失效。

个人访问令牌的权限由 AnyRouter 站点决定。令牌具备相应读取权限时，面板直接查询所选账号的资料、签到摘要和 self 请求记录，不请求请求正文。每个账号可开启每日自动签到并独立设置时间，也可点击“立即签到”。已保存的旧版单账号凭据会在读取时迁移为一个账号。

可在 `.env` 中设置 `UPSTREAM_PROXY=http://127.0.0.1:7890`，让服务端通过本地 HTTP(S) 代理访问 AnyRouter。修改代理地址后重启 Node 服务。

## 本地启动

需要 Node.js 22 或更新版本。

```powershell
npm install
npm run dev
```

打开 `http://127.0.0.1:5173`。首次启动时，Node 服务会在终端显示一次管理密码，并将其保存在 `.env`。默认管理账号为 `admin`，之后可在 `.env` 查看或修改 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。开发模式需要同时运行 Vite 和 Node 服务。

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

默认入口为 `http://127.0.0.1:3000`。首次启动会生成管理密码，在日志中显示一次，随后保存在数据卷的 `/app/data/runtime.env`。管理账号默认为 `admin`，也可通过 `ADMIN_USERNAME` 配置。账号、签到计划、历史记录和 `sessions.json` 保存在同一个命名数据卷，容器重建或更新时会保留登录会话。已有 `.env` 中的 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和 `APP_SECRET` 会被传入容器。

Web 登录使用 HttpOnly Cookie，不会把会话 Token 写入浏览器本地存储。会话在服务器重启后继续有效，直到主动退出或修改管理账号、密码、`APP_SECRET`。Sulmate 等生产部署若宿主机 `verify.py` 仍以 `{ password }` 请求登录，需同步改为发送 `{ username, password }`。不要通过放宽公网登录接口来兼容旧验收脚本。

需要自定义配置时，复制 `.env.example` 为 `.env`。PORT 控制宿主机端口，BIND_ADDRESS 控制宿主机监听地址，容器内部固定监听 3000。服务器需要通过外部地址访问时设置 BIND_ADDRESS=0.0.0.0。UPSTREAM_PROXY 可以填写服务器可达的 HTTP(S) 代理。使用宿主机代理时填写 `http://host.docker.internal:7890`，代理需允许容器网络连接。

现有本机账号迁移时，在同一目录保留原 `.env`，先创建数据卷，再将凭据文件复制进去。

```bash
docker compose create --build
docker compose cp ./data/credentials.enc anyrouter:/app/data/credentials.enc
docker compose run --rm --user root --no-deps anyrouter chown -R node:node /app/data
docker compose up -d
```

备份需要同时保存 runtime.env、credentials.enc 和外部配置中使用的 APP_SECRET。健康检查地址为 `/api/health`，返回服务状态、版本和提交标识。自动更新会等待正在执行的签到完成或最多 110 秒。

## 服务器域名和 HTTPS

### Sulmate 共享服务器

`any.sulmate.cn` 通过共享入口访问 `any-web:3000`，应用只连接外部网络 `1panel-network`。线上项目目录为 `/opt/sulmate/apps/any`，项目名为 `sulmate-any`。这里使用独立的生产 Compose 配置、绑定的数据目录和宿主机更新程序。请保留现有网关、证书、密钥及端口配置。

在“系统更新”中检测 GitHub 正式版。有新版本时可点“立即更新”，也可开启“自动静默更新”并保存。安装、验收与回退见 [共享服务器更新说明](deploy/sulmate/README.md)。此环境无需启动 `updater` 容器或安装单机定时器。

### 独立服务器示例

`deploy/any.sulmate.cn.conf` 是独立 Nginx 的配置示例。以下示例使用目录 `/opt/anyrouter`，Docker 服务只映射到 `127.0.0.1:3000`，Nginx 对外提供 HTTPS，并将 HTTP 自动跳转到 HTTPS。

证书链安装到 `/etc/nginx/ssl/any.sulmate.cn/fullchain.crt`，私钥安装到同目录的 `privkey.key`，私钥权限为 `600`。将域名配置安装到 `/etc/nginx/sites-available/any.sulmate.cn.conf`，并在 `sites-enabled` 中建立同名软链接。修改配置后先运行 `nginx -t`，再运行 `systemctl reload nginx`。

管理密码和加密密钥保存在服务器 `/opt/anyrouter/.env`，账号及签到记录保存在 Docker 命名卷 `anyrouter-insights_anyrouter-data`。迁移已有账号时必须同时迁移原 `APP_SECRET`。本机的 `UPSTREAM_PROXY=http://127.0.0.1:7890` 只适用于本机，不应直接复制到服务器。

日常检查：

```bash
cd /opt/anyrouter
docker compose ps
docker compose logs --tail=50 anyrouter
curl --fail https://any.sulmate.cn/api/health
```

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

## 独立服务器的 Docker 自动更新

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

系统更新页面管理定时检测。新版定时器将更新交给 updater 容器执行，已有 systemd 定时调用也会由脚本识别并交接。回退到固定版本时修改 ANYROUTER_IMAGE 的版本标签，再运行更新脚本。

## 网页更新管理

从侧栏进入“系统更新”，查看当前版本、最新版本、GitHub 更新日志与最近一次更新结果。“检测版本”读取仓库最新正式 Release，“立即更新”安装检测到的新版本。开启“自动静默更新”并保存后，服务端按设定间隔检测与安装，关闭页面后继续运行。默认关闭自动更新，默认检测间隔为 15 分钟，支持 5 至 1440 分钟。设置、检测结果及任务状态保存在数据目录，重启后继续保留。

使用宿主机更新程序的共享服务器可直接在页面操作。独立 Docker 部署使用仓库中的 docker-compose.yml，同时启动服务和更新容器。

```bash
docker compose pull
docker compose up -d --no-build
```

updater 与主服务共享数据卷，通过挂载的 `/var/run/docker.sock` 调用宿主机 Docker Engine。更新容器以 root 运行，用于访问 Docker 套接字。主服务收到更新指令后写入任务，updater 下载指定版本镜像，核对镜像版本与源提交，再等待服务完成在途任务并重建主容器。容器端口、环境变量、数据卷和网络配置随更新保留。健康检查失败时恢复原容器，更新容器重启时会处理未完成的替换任务。主服务页面会显示更新容器是否就绪。

生产版 Node 服务支持下载 Release 的 tar.gz 项目包，核对 GitHub 文件摘要、SHA256SUMS 和包内版本信息，在独立目录安装生产依赖，再停止原服务、替换程序文件并启动新版。更新失败时恢复备份。`.env` 和数据目录随更新保留。使用 `NODE_ENV=production npm start` 启动，并确保当前用户对项目目录有写入权限，且 npm 可执行。开发模式可以检测版本，安装操作由生产服务提供。

更新会重启服务，重启完成后需要重新登录管理台。自动更新期间的连接中断由页面轮询处理。GitHub API 受限时页面显示错误并在下一轮检测时重试，可在 `.env` 中配置 `UPDATE_GITHUB_TOKEN` 提高 API 限额，Docker Compose 会将此变量传给主服务。

## 多账号与服务端刷新

在“账号监控”中点击“添加账号”，根据站点选择类型。早期版本保存的账号默认使用 AnyRouter / New-API，无需手动迁移。更换站点地址或类型时需重新填写凭据，并会清空原站点的本地签到和用量历史。

### Sub2API（轻享AI 等）

填写站点的 HTTPS 地址，例如 `https://gogo.aiqingxiang.xyz`。登录自己的站点后，在浏览器开发者工具的 Application → Local Storage 中选择该站点，复制 `refresh_token` 的值到 Refresh Token。也可以只填 Access Token，这种情况下令牌过期后需要手动更新。首次同步会自动绑定用户 ID。要使用该站点的其他账号，请另行添加账号。

服务端在令牌即将过期、接口返回 HTTP 401 或响应中的 `code` 为 401 时使用 `POST /api/v1/auth/refresh` 续期。同一账号同时只执行一次刷新，轮换后的令牌会加密保存。编辑同一站点的账号时留空可保留原令牌，也可勾选清除单个令牌。若站点拒绝刷新，请重新登录站点并更新 Refresh Token。

Sub2API 自动识别标准 `/api/v1/check-in` 和自定义 `/api/checkin` 签到接口，无需额外配置。两种接口均不可用时，面板会标注“不支持签到”，余额和用量仍可正常同步。自定义接口只提供当前周期状态，月度明细合并展示当前奖励和本地已确认的记录，无法补拉接入前的历史。

### AnyRouter / New-API

添加账号需要填写站点地址、数字用户 ID 和个人访问令牌。账号名称用于区分账号。个人令牌需要具备资料、签到和请求记录的查看权限，编辑时留空保留已保存令牌。

验证 Cookie 中的 acw_sc__v2、acw_tc、cdn_sec_tc 为可选字段，每项只填写值。Node 会从站点当前支持的验证响应更新 acw_sc__v2、保存响应 Cookie 并重试一次，更新内容加密保存。new_api_has_session 是会话状态标记，表单无需填写。已有 new_api_refresh 凭据的旧账号继续支持短期令牌刷新。

### 同步和缓存

保存账号后自动读取数据。默认展示全部账号，清空账号选择也会返回全部账号。打开面板和切换账号时先显示服务端加密保存的快照，再按需后台更新。账号快照在 5 分钟内复用。跨过北京时间零点或站点签到重置时间、切换到未缓存的签到月份或缺少快照时重新读取。汇总显示各账号快照中最早的同步时间。

部分账号读取失败时，汇总排除失败账号，账号监控仍展示各自最近的快照。全部失败时，如有已保存的数据，面板会标为历史快照并显示失败原因。账号资料读取失败后，普通打开操作默认等待 1 分钟再尝试；上游限流时按冷却时间处理。

点击“刷新全部”或“刷新账号”会通过服务端使用保存的字段请求站点，按需更新验证 Cookie，并重新读取数据。请求记录页面同时重新查询当前范围。旧浏览器同步接口与扩展已移除。验证页结构变化或出现其他验证方式时会显示服务端错误。

上游限制会按响应分类：HTTP 429、`x-tengine-error: denied by http_ratelimit` 或明确的频率拒绝信息显示为上游限流；其他 HTTP 403 显示上游拒绝访问；浏览器 JS 验证与滑块等人机验证分别提示。诊断信息包含上游状态码、接口路径、边缘规则、检测时间和上游提供的 Retry-After，不保存或向页面返回原始 HTML、令牌和 Cookie。上游没有提供的限流阈值、计数范围和恢复时间会明确标为未知。

同一站点的请求（包括重试）按顺序执行，默认至少间隔 3 秒。可在 `.env` 设置 `UPSTREAM_INTERVAL_MS`（1000–60000 毫秒），重启服务或重新创建主容器后生效。同一账号和月份的并发面板读取会合并，同站点的额度换算比例在内存中复用 30 分钟。手动刷新跳过账号快照有效期，签到前后仍实时核对。遇到限流后按 Retry-After 暂停同站点请求；上游未提供时使用 15 分钟的本地冷却，在此期间手动刷新与后台任务不会继续请求上游。该时间是本地重试策略，不表示上游一定已经解除限制。

识别到滑块或其他人机验证时显示“打开站点手动验证”，由用户在浏览器完成，随后在账号资料中更新验证 Cookie。程序不执行验证页面脚本或自动操作验证码。验证结果可能与浏览器或出口网络绑定，本机完成验证不保证服务器能复用；限流拒绝页也不能通过滑动验证解除。

## 请求记录与额度消耗统计

AnyRouter / New-API 和 Sub2API 均支持请求明细、消耗统计和后台采集。选择“全部账号”时，明细按请求时间倒序合并分页，统计按账号分别换算为美元后汇总。

请求记录页展示今日、本周、本月、指定日期及所选范围的汇总。热力图可按日、周、月查看消耗额度、请求次数、输入或输出 Token。账号对比表随指标切换，点击账号可查看单个账号。点击日热力格子可切换指定日期，点击“当天请求”可查看当天明细。部分站点的聚合接口不提供 Token 数，面板会标明缺失情况并汇总已返回的数值。

打开请求记录页时先展示已保存的消耗统计，再补齐缺失或过期的日期。相同时间范围的明细分页按账号在服务端内存中复用 60 秒，每个账号最多保留 12 页，手动刷新会重新读取。

统计统一使用北京时间，每周从周一开始。服务启动时补录当前月份，之后每 5 分钟更新当天、前一天及服务停止期间遗漏的日期。查询历史范围时自动补录所选范围，手动刷新会重新读取并覆盖每日汇总。每日原始额度、换算比例、请求次数、输入和输出 Token 数与更新时间加密保存在 `data/credentials.enc`，重启和容器更新后继续保留。读取失败时展示已保存数据和对应账号的错误。

- AnyRouter / New-API 优先读取 `/api/data/self`，并与 `/api/log/self` 的请求总数核对，聚合数据缺失或尚未完整更新时通过完整分页回算。
- Sub2API 使用 `/api/v1/usage` 分页读取自然日明细。输入 Token 旁的“缓存”标签可查看缓存读取和创建量。明细和每日消耗均采用折后实付 `actual_cost`，每日金额按 1 美元等于 10 亿单位保存，最多保留 9 位小数。热力图只读取 `/api/v1/usage/dashboard/trend` 的按日汇总，成功返回时缺少的日期记为零，读取失败时不扫描明细。累计统计接口不可用时，单账号总览的累计值显示为“—”，余额和签到仍可正常同步。

## 定时签到与额度确认

从账号卡片的签到计划入口或签到记录页的“签到设置”打开独立弹窗，开启每日自动签到并设置 HH:mm 时间，统一使用北京时间（Asia/Shanghai）。“保存签到设置”提交该账号的签到计划。“账号资料”使用独立弹窗管理资料与凭据。现有账号默认关闭，时间输入框默认 09:00，保存开启后生效。Node 服务每 15 秒检查到期账号。关闭页面后任务继续执行，服务停止期间不执行，启动后会补做当前签到周期内已到时间的任务。

默认每天零点重置。自定义签到按站点的 `reset_hour` 划分周期，记录归入周期开始日。例如每天 12:00 重置时，12 月 21 日这一轮从当天 12:00 持续到次日 12:00 前。计划设为 12:05 会在 21 日下午执行，设为 09:00 则在 22 日上午执行。消耗统计仍按北京时间自然日计算。

签到前先核对站点当前周期的记录。已签到的账号直接确认记录。未签到时，AnyRouter 调用 `POST /api/user/checkin`，Sub2API 按探测结果调用 `POST /api/v1/check-in` 或 `POST /api/checkin`。提交后重新读取签到记录与余额，保存确认奖励、签到前余额、签到后余额及时间。此前在其他地方完成的签到可显示奖励，签到前余额会标为未记录。若期间还有 API 消耗，实测余额变化可能与奖励金额不同。

每天的运行状态保存在加密凭据文件中。同一账号的并发请求合并执行，失败后每 5 分钟核对重试。进程重启后先核对站点是否已签到，再决定是否提交。签到页面会自动更新执行结果，历史记录显示已保存的前后余额。

## 数据和密钥

`.env` 保存本地管理密码与加密密钥，`data/credentials.enc` 保存加密后的站点凭据及监控缓存。请保留 `.env` 备份。若更换 `APP_SECRET`，先前保存的凭据将无法解密。AnyRouter 的短期会话令牌仅保留在内存中。Sub2API 的 Access Token、Refresh Token 和过期时间会加密保存，以便服务重启后继续同步和签到。
