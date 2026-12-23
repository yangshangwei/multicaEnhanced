# 桌面端内网部署与升级操作手册

更新日期：2026-12-23。本次版本：V1.0.0（`1.0.0`），桌面交付目标：Windows x64。

本手册用于首次部署桌面下载页和更新文件服务，以及后续发布新版本。内网服务器通过 Nginx 提供静态页面和文件下载，首次安装用户访问 `/desktop/`，已安装客户端使用固定的 `updateUrl`。以后升级只发布新文件并切换更新元数据和下载页版本信息，不需要逐台修改客户端 URL，也不需要重启 Nginx。

业务服务、数据库和独立安装的 CLI 按[服务端离线升级文档](offline-upgrade.zh-CN.md)执行。下载页的安装指导面向启用密码认证和自助注册的环境；页面不会修改业务服务的认证设置。

**V1.0.0 必须先完成匹配服务端和 Web 的迁移检查、`/healthz` 和原认证方式登录验收，再切换桌面更新源并升级 daemon。** 从完整 v0.9.9 升级时新增 `934` 至 `964` 共 31 条迁移记录，原 921 条记录及时间戳应保持原样。桌面浏览器登录依赖匹配 Web 返回的一次性 `desktop_state`。

设备自动注册和用户名密码注册由业务服务端统一选择。切换配置、旧账号迁移和验收步骤见[认证方式配置与迁移](offline-upgrade.zh-CN.md#authentication-mode)。仅升级桌面程序或修改 `updateUrl` 不会切换认证模式；升级时保留用户数据目录中的 `device-identity.json` 和登录数据。

## 0. 交付内容与日常入口

安装包、页面和页面配置保存在宿主机，Nginx 只读提供文件。管理员先发布完整产物，再切换 `latest*.yml`，最后替换 Windows x64 下载页的 `download.json`。页面显示当前版本，已配置更新源的客户端自行发现和下载新版本。业务 API 不参与页面渲染或文件发布。

| 要做的事情 | 使用入口 | 是否需要重启 |
| --- | --- | --- |
| 首次部署下载服务 | 本文第 2 节 | 启动独立 Nginx 容器 |
| 给已有文件服务增加下载页 | 本文第 2.5 节 | 首次替换 Nginx 路由后检查配置并 reload |
| 修改页面展示的业务服务器地址 | `public/download-config.json` | 无需重启；刷新页面生效 |
| 发布新的桌面版本 | 本文第 4 节的 `collect`、`publish`、`verify` | 无需重启 Nginx；客户端安装新版需要退出或重启 |
| 修改客户端更新源 | 本文第 5 节 | 完整退出并重新打开客户端 |
| 修改监听、镜像或存储位置 | 修改 `updates.env`，再执行 `start` | Compose 按配置重建下载容器 |
| 升级内网后端、Web 和数据库 | [服务端离线升级](offline-upgrade.zh-CN.md) | 由服务端升级脚本处理，与桌面发包分别执行 |

日常统一使用 [desktop-updates.sh](../scripts/desktop-updates.sh)。它自动读取脚本所在部署根目录的 `updates.env`，也支持显式指定配置文件：

```bash
bash scripts/desktop-updates.sh --help
bash scripts/desktop-updates.sh --env-file /opt/multica-updates/updates.env status
```

| 命令 | 用途 |
| --- | --- |
| `export-image OUTPUT PLATFORM` | 联网机器准备指定服务器架构的 Nginx 离线镜像归档 |
| `start` / `stop` / `status` / `logs` | 启停和检查独立下载服务；启动更新自有页面，保留业务地址配置和安装包 |
| `collect SOURCE DESTINATION` | 从构建目录收集并校验完整发布文件 |
| `publish SOURCE` | 校验后发布到配置的存储，保留历史文件和元数据备份 |
| `verify METADATA --expected-version VERSION` | 从配置的 HTTP 地址实际下载并校验指定通道与版本 |
| `configure --config PATH` | 备份并更新指定客户端配置文件的 `updateUrl` |

`collect` 和 `publish` 仅在明确测试预发布包时追加 `--allow-prerelease`。`verify` 默认检查 `latest.yml`，可以检查测试版本，但不会把测试版本认定为正式发布。

### V1.0.0 与最近交付的比较

比较基线为真实公开的 **v0.9.9**（源码 `29889b2d4e6c0cf498f434abfaf4908a8c24db19`）。原生验收必须安装该版本的原始 Windows x64 安装包；用候选源码改写成 `0.9.9` 不能充当升级基线。下载服务的 Compose、Nginx、页面、配置模板、管理脚本及收集/发布/校验工具内容保持不变，已有 v0.9.9 下载服务无需仅为本次升级重新导入 Nginx 镜像。

请保留 `desktop.json`、`updateUrl`、设备身份、登录、自动更新偏好、外观、`ai-assist-config.json` 和草稿。本版新增个人跨工作空间知识库与蒸馏工作台、代码审阅行级评论/多轮差异/受控推送、GitLab 远程浏览与源码全文搜索、阶段检查点与分叉重试/分支采纳、统一待办收件箱、全局左侧 Rail 导航与统一设置弹窗、Live Dispatch Pulse、`Cmd+J` 对话抽屉及热标签页 Keep-Alive 性能优化。升级守护进程后，可在本地 Git 目录任务中使用多轮代码审阅与受控推送，并在本地守护进程面板查看任务各阶段耗时。

业务服务端新增迁移 `934` 至 `964`，不得在生产环境直接执行 down 降级，也不能只重装旧客户端就恢复服务端。恢复旧版本必须经过[服务端完整备份与恢复流程](offline-upgrade.zh-CN.md)。完整版本说明见 [v1.0.0 升级说明](releases/v1.0.0-upgrade.zh-CN.md)。

已有站点按第 4 节发布完整 V1.0.0 Windows 更新文件即可。若同步本次同源页面和手册，备份部署文件后更新对应文件，运行 `start` 原子安装页面；保留 `updates.env`、持久安装包、`download-config.json` 和业务地址，不从模板覆盖它们。新站点仍按第 2 节准备完整部署文件及目标架构镜像。逐文件比较摘要和本次实际验证结果见随包发布记录。

## 1. 部署约定

以下均为示例，请替换为实际环境的值：

| 项目 | 示例 |
| --- | --- |
| 下载服务器 | Linux，内网 IP 为 `10.10.10.20` |
| 下载端口 | `18080` |
| 客户端更新地址 | `http://10.10.10.20:18080/desktop` |
| 首次安装下载页 | `http://10.10.10.20:18080/desktop/` |
| 页面展示的业务服务器地址 | `http://10.10.10.30:8080`，单独配置为实际业务入口 |
| Nginx 部署配置目录 | `/opt/multica-updates` |
| 安装包持久化存储 | `/srv/multica-updates` |
| 待发布文件目录 | `/srv/incoming/desktop-1.0.0-windows-x64` |
| 本次示例版本 | `1.0.0`，应高于客户端已安装版本 |

下载服务器需要 Docker Engine 和 Docker Compose 插件。Nginx 本身不需要 Node.js；使用仓库里的收集、发布工具时，执行工具的机器需要仓库和已经准备好的项目依赖。完全隔离的环境应提前准备镜像、依赖和安装包。

| 执行位置 | 所需条件 |
| --- | --- |
| 下载服务器，仅运行 Nginx | Bash、Docker、Compose，以及第 2.1 节的最小部署文件 |
| 构建机器 | 对应平台的构建和签名工具链、仓库及依赖 |
| 发布或自动校验机器 | 仓库、Node.js 22.18+ 和项目依赖；通过 Shell 读取 env 文件时还需要 Compose CLI |
| 普通客户端电脑 | 已安装桌面客户端；手工合并 JSON 不需要 Node.js |

发布机器可以就是下载服务器，也可以是挂载了同一存储的内网运维机。仅复制最小 Nginx 部署文件不包含 Node 工具；需要使用 `collect`、`publish`、`configure`、`verify` 时，执行环境必须保留仓库中的 `apps/desktop/scripts/` 及其依赖。依赖应按执行机器的操作系统准备，不要直接复制其他系统的 `node_modules`。

长期使用建议配置固定内网域名，并通过已有反向代理提供客户端信任的 HTTPS 证书。更新文件应能直接下载，不能跳转到浏览器登录页。

## 2. 首次部署 Nginx

### 2.1 准备配置文件

把仓库中的 [Compose 配置](../docker-compose.desktop-updates.yml)、[Nginx 配置](../deploy/desktop-updates/nginx.conf)、[静态页面](../deploy/desktop-updates/download.html)、[页面配置模板](../deploy/desktop-updates/download-config.example.json)、[管理脚本](../scripts/desktop-updates.sh) 和 [环境配置模板](../deploy/desktop-updates/updates.env.example) 复制到服务器，保留相对目录结构：

```text
/opt/multica-updates/
├── docker-compose.desktop-updates.yml
├── updates.env
├── scripts/
│   └── desktop-updates.sh
└── deploy/
    └── desktop-updates/
        ├── nginx.conf
        ├── download.html
        ├── download-config.example.json
        └── updates.env.example
```

`updates.env` 在下一步创建。下载服务使用独立的 Compose 项目 `multica-desktop-updates`。

可以在仓库根目录把最小运行文件一次打包，再将归档转入内网：

```bash
tar -czf /tmp/multica-desktop-download-service.tar.gz \
  docker-compose.desktop-updates.yml \
  deploy/desktop-updates/nginx.conf \
  deploy/desktop-updates/download.html \
  deploy/desktop-updates/download-config.example.json \
  deploy/desktop-updates/updates.env.example \
  scripts/desktop-updates.sh
```

在服务器解压：

```bash
mkdir -p /opt/multica-updates
tar -xzf multica-desktop-download-service.tar.gz -C /opt/multica-updates
```

### 2.2 在联网机器准备镜像

以下以 Linux x64 服务器为例；目标服务器为 ARM64 时，将 `linux/amd64` 改为 `linux/arm64`。这指的是 Nginx 服务器架构，与所分发的桌面安装包架构无关。

导出机的 Docker 需要支持 `docker image inspect --platform` 和 `docker save --platform`（API 1.49+，并使用匹配的 CLI；例如 Docker 29.2.1）。这样即使在 ARM Mac 上准备 x64 镜像，也会明确选择目标平台。旧版 Docker 应先升级导出环境，不要去掉平台参数后把未经确认的镜像交给内网服务器。

```bash
bash scripts/desktop-updates.sh export-image \
  /tmp/nginx-desktop-updates-amd64.tar linux/amd64
```

脚本从 Compose 中读取固定镜像 digest，按指定架构拉取、设置含架构的本地标签，再导出到新归档。已有的输出文件不会被覆盖。记录成功输出的镜像标签，稍后写入 `updates.env`；当前 x64 示例为 `multica-desktop-nginx:985220252f38-amd64`。

把生成的归档转入内网服务器，再执行：

```bash
docker load -i nginx-desktop-updates-amd64.tar
```

离线导入后使用脚本输出的本地标签启动，避免依赖 `docker save/load` 是否保留 RepoDigest。只有首次部署或更新 Nginx 镜像时需要重新导入；日常发布桌面安装包无需重新导入镜像。

### 2.3 保存固定配置并启动

首次部署时，可以从模板创建 `/opt/multica-updates/updates.env`，然后按实际环境编辑；已有配置不要再次用模板覆盖：

```bash
cd /opt/multica-updates
test -e updates.env || cp deploy/desktop-updates/updates.env.example updates.env
```

示例配置如下，其中镜像以导出脚本实际输出为准：

```dotenv
DESKTOP_UPDATES_IMAGE=multica-desktop-nginx:985220252f38-amd64
DESKTOP_UPDATES_BIND=0.0.0.0
DESKTOP_UPDATES_PORT=18080
DESKTOP_UPDATES_STORAGE=/srv/multica-updates
DESKTOP_UPDATES_URL=http://10.10.10.20:18080/desktop
```

`0.0.0.0` 表示监听服务器所有 IPv4 网卡，也可以改成指定的内网 IP。客户端 URL 仍填写服务器的实际 IP 或域名。

在服务器执行，目录创建需要相应权限：

```bash
cd /opt/multica-updates
bash scripts/desktop-updates.sh start
bash scripts/desktop-updates.sh status
```

`start` 创建存储目录，将自有 `download.html` 原子安装到 `public/`，只在缺失时初始化 `download-config.json`，再使用已导入镜像启动并等待健康检查。页面源文件必须齐全；存储目录、`public/` 或目标文件是符号链接时拒绝写入。启动不从公网拉取，停止或重建容器不会删除宿主机上的安装包、发布信息和管理员配置。

首次启动后编辑 `/srv/multica-updates/public/download-config.json`。以下地址仅为结构示例，必须替换为实际业务服务器地址；模板默认留空，避免把未知地址提供给用户：

```json
{
  "schemaVersion": 1,
  "serverUrl": "http://10.10.10.30:8080"
}
```

`serverUrl` 是客户端首次连接时填写的业务 HTTP(S) 地址，允许必要的端口和路径，不包含用户名或密码。它与下载页地址、`DESKTOP_UPDATES_URL`、客户端 `updateUrl` 分开维护。业务服务器无需和下载服务器位于同一主机。配置刷新页面后生效；重复 `start`、发包和页面升级都保留此文件。维护中的配置先写同目录临时文件，再重命名替换，并保留公开可读权限 `0644`。

反方向也要配置：在业务服务器的 `.env` 中把 `MULTICA_DESKTOP_DOWNLOAD_URL` 设为本页地址，例如 `http://10.10.10.20:18080/desktop/`，再沿用原 Compose 覆盖文件顺序重建后端。Web 端的登录页、新手引导和首页据此显示"下载桌面端"入口；留空或填写非法地址时这些入口全部隐藏，后端启动日志会对非法值给出警告。

后续管理自动复用同一份 `updates.env`。需要用其他配置时，在命令前传 `--env-file /绝对路径/updates.env`。配置文件按 Docker Compose 的 dotenv 规则读取，不会作为 Shell 执行。进程中已有的同名环境变量按 Compose 规则优先；长期运维应避免遗留的临时 `export DESKTOP_UPDATES_*` 覆盖配置文件。

`DESKTOP_UPDATES_URL` 是客户端实际可访问的完整目录地址，用于 `verify` 和 `configure`；它不会改变 Nginx 的端口监听。首次部署后请记录服务器地址、配置文件位置、存储位置和镜像标签，后续不要仅凭默认值操作。

### 2.4 检查内网访问

在防火墙中允许内网终端访问 TCP `18080`，从另一台内网电脑执行：

```bash
curl -fsS http://10.10.10.20:18080/health
```

预期返回 `ok`。浏览器打开 `http://10.10.10.20:18080/desktop/` 应显示深色下载首屏、浅色平台列表、业务地址、安装指导和常见问题。`/desktop` 会以相对重定向跳到 `/desktop/`，保留浏览器使用的域名、协议和端口；目录列表仍关闭，具体安装包和原 YAML 地址保持不变。

此时若还没有发布 Windows x64，页面提示下载暂不可用；业务地址留空时，页面提示联系管理员配置，仍可阅读教程。页面只开放当前 Windows x64，macOS Apple Silicon、macOS Intel、Linux x86 和 ARM64 展示“待开放”。只有其他平台的旧安装包不会自动打开 Windows 下载入口。

### 2.5 为已有文件服务接入下载页

先备份旧 Nginx 配置，按第 2.1 节更新最小部署文件。保留原 `updates.env` 和持久化存储，不用模板覆盖配置。执行 `start` 安装页面后，检查并重载 Nginx 配置：

```bash
cd /opt/multica-updates
bash scripts/desktop-updates.sh start
docker compose --env-file updates.env -f docker-compose.desktop-updates.yml \
  exec -T desktop-updates nginx -t
docker compose --env-file updates.env -f docker-compose.desktop-updates.yml \
  exec -T desktop-updates nginx -s reload
```

仅在 `nginx -t` 成功后执行 reload。普通 `compose up` 可能复用原容器，修改 bind-mounted 配置也不会自动让 Nginx 进程重新加载。若文件更新工具原子替换了宿主机配置，使旧容器仍绑定旧 inode，需先用 `docker compose --env-file updates.env -f docker-compose.desktop-updates.yml run --rm --no-deps desktop-updates -t` 检查新挂载配置，再用同一 Compose 配置执行 `up -d --force-recreate --pull never --wait`，然后验证页面。后续只更新页面内容或发布桌面版本无需 reload。

接着按第 2.3 节填写业务地址。**只复制 HTML 不会生成下载版本信息。** 已有服务需要用新版工具重新收集当前完整 Windows x64 发布，补齐 `download.json`。不用重新构建，也不要把现有 YAML 或版本号改名。以下在有仓库依赖的发布机执行；源目录必须包含当前版本原始 `latest.yml` 及其引用的完整安装包：

```bash
bash scripts/desktop-updates.sh collect \
  /srv/incoming/current-windows-x64 dist/current-windows-x64-with-page
bash scripts/desktop-updates.sh --env-file /opt/multica-updates/updates.env \
  publish dist/current-windows-x64-with-page
```

若发布机没有挂载 Nginx 存储，将收集输出完整转入下载服务器，按第 4.3 节手工安装。随后检查 `/desktop/download.json` 并刷新页面，确认当前版本和安装包与原发布一致。完整安装及注册流程仍需在 Windows 终端验收。

## 3. 安装包放在哪里

Nginx 对外提供 `/srv/multica-updates/public/` 下的文件。以 Windows x64 为例：

```text
/srv/multica-updates/
├── public/
│   ├── latest.yml
│   ├── download.html
│   ├── download-config.json
│   ├── download.json
│   ├── multica-desktop-0.9.9-windows-x64.exe
│   ├── multica-desktop-0.9.9-windows-x64.exe.blockmap
│   ├── multica-desktop-1.0.0-windows-x64.exe
│   └── multica-desktop-1.0.0-windows-x64.exe.blockmap
├── staging/
└── backups/
```

发布工具管理 `staging/` 和 `backups/`，这两个目录不对客户端开放。不要将会被下次构建清空的 `apps/desktop/dist` 直接挂载为长期存储。

`download.html` 由启动脚本更新；`download-config.json` 归管理员维护；`download.json` 由 Windows x64 的收集/发布工具生成，包含 `schemaVersion: 1`、`platform: "windows"`、`arch: "x64"`、版本、文件名和字节大小。不要手改版本投影或从目录里猜“最新”安装包。其他平台的发布保留已有 Windows 投影。

文件与 URL 的对应关系：

```text
/srv/multica-updates/public/latest.yml
→ http://10.10.10.20:18080/desktop/latest.yml

/srv/multica-updates/public/multica-desktop-1.0.0-windows-x64.exe
→ http://10.10.10.20:18080/desktop/multica-desktop-1.0.0-windows-x64.exe
```

`latest*.yml` 包含版本号、安装包文件名、大小和校验值，必须使用本次构建生成的文件。不要只复制安装器，也不要手工修改 YAML 的版本号或校验值。

| 客户端 | 更新元数据 | 主要文件 |
| --- | --- | --- |
| Windows x64 | `latest.yml` | `.exe`、生成的 `.exe.blockmap` |
| Windows 32 位 | `latest-ia32.yml` | 对应架构的 `.exe`、blockmap |
| Windows ARM64 | `latest-arm64.yml` | 对应架构的 `.exe`、blockmap |
| macOS Apple Silicon | `latest-mac.yml` | `.zip`、生成的 blockmap，以及首次安装用的 `.dmg` |
| macOS Intel | `latest-x64-mac.yml` | `.zip`、生成的 blockmap，以及首次安装用的 `.dmg` |
| Linux x64 | `latest-linux.yml` | 本次构建实际分发的包和元数据引用的文件 |
| Linux ARM64 | `latest-linux-arm64.yml` | 对应架构的包和元数据引用的文件 |

macOS 自动更新需要 ZIP，只有 DMG 不够。Linux 安装权限和升级行为取决于包格式，需要按实际交付格式验收。所有平台都应保留原始文件名，不能把其他架构的元数据改名为 `latest.yml`。

## 4. 每次升级时发布新版本

### 4.1 构建并收集完整产物

v1.0.0 正式交付使用 Windows 原生 CI 验收通过的原始安装器、`.exe.blockmap` 和 `latest.yml`，从下载的工件目录直接执行 `collect`；不得验收后重新打包、签名或改写 YAML 而继续沿用原通过记录。重新签名会改变安装器字节，必须重新生成更新文件并重新验收。

候选构建使用现有 `desktop-smoke.yml`，明确指定 `candidate_version=1.0.0`、`previous_tag=v0.9.9`，并把 `windows_acceptance`、`windows_business_acceptance`、`windows_business_use_previous_release` 全部设为 `true`。记录工作流运行及工件标识、完整候选提交、旧安装器来源和各文件摘要；只有真正 v0.9.9 → v1.0.0 升级通过的同一份构件才可交付。

以下是在具备对应原生构建工具链和依赖的机器上准备候选的通用命令，不能替代上述原生验收。以稳定版本 `1.0.0`、Windows x64 为例：

```bash
MULTICA_DESKTOP_VERSION=1.0.0 \
  pnpm --filter @multica/desktop package -- --win --x64 --publish never

bash scripts/desktop-updates.sh collect \
  apps/desktop/dist dist/desktop-release-1.0.0-windows-x64
```

`--publish never` 不上传公网发布源。此 fork 的正式发布目标为 `yangshangwei/multicaEnhanced`；不要直接使用仍指向上游的默认发布配置。若安装包来自已验收的 CI 工件，直接收集该工件的原始字节，不重新构建并冒称同一验收结果。构建签名仍按目标平台的要求准备，指定版本号不能替代签名和安装验收；未签名必须明确记录。

收集工具会验证元数据引用、大小和 SHA-512，为有效的 Windows x64 发布生成 `download.json`。把收集出的整个目录转入内网，例如 `/srv/incoming/desktop-1.0.0-windows-x64`，不要漏掉该 JSON。多架构应逐次构建、收集到不同目录，避免后续构建清空之前的产物。

正式升级使用高于客户端当前版本的稳定版本。`-dirty` 等预发布包仅用于明确的开发验证，不应作为正式稳定升级包。

### 4.2 优先使用发布工具

在已经准备好仓库及 Node.js 依赖的内网发布环境中，从仓库根目录执行：

```bash
bash scripts/desktop-updates.sh \
  --env-file /opt/multica-updates/updates.env \
  publish /srv/incoming/desktop-1.0.0-windows-x64
```

脚本读取 `DESKTOP_UPDATES_STORAGE`，工具写入其 `public/` 子目录。它必须与 Nginx 挂载的是同一份存储；如果工具在另一台机器执行，需要挂载下载服务器的同一目录，并用该机器专用的 env 文件填写实际挂载路径。该存储需要支持硬链接和同目录原子重命名。不要仅因为两台机器都存在 `/srv/multica-updates`，就认为它们指向同一份文件。

工具会重新校验文件，拒绝用不同内容覆盖已有的版本文件，保留旧安装包和对应 YAML、`download.json` 的备份。它从已校验的 Windows x64 元数据重新生成投影，不信任源目录中自行编写的 JSON；先发布完整产物，再分别原子替换各平台 YAML，最后原子替换 `download.json`。所有必要写入成功后才报告成功。各 YAML 和 JSON 分别切换，不是跨文件事务；最后一步失败时旧 JSON 仍指向保留的完整安装包，命令报错，用同一发布源重试可补齐，不会宣称所有文件已回滚。

### 4.3 下载服务器只部署 Nginx 时

如果服务器没有 Node.js 和项目依赖，在发布机先完成收集与校验，再通过现有文件传输方式部署。每次只允许一个发布操作写入同一更新目录，按以下顺序执行：

1. 将完整发布目录传到服务器的临时目录，先核对转入文件的大小和 SHA-512 与已验证的发布源一致。
2. 备份当前对应平台的 `latest*.yml`；Windows x64 同时备份已有 `download.json`，放在 `public/` 之外的同一个备份目录。记录文件缺失的情况，首次接入前可能没有 JSON。
3. 将安装器、ZIP、blockmap 等产物完整放入 `public/`。先用隐藏的临时文件名复制，校验后再暴露正式文件名；已有同名文件内容不一致时停止发布，不覆盖。
4. 确认元数据引用的每个文件都已到位、可读。目录通常使用 `0755`，公开文件使用 `0644`，以便容器内 UID `101` 能读取。
5. 将新版 YAML 先复制为 `public/` 下的隐藏临时文件，再在同一文件系统内重命名替换正式 YAML；不要边传输边覆盖客户端正在读取的正式文件。
6. Windows x64 发布最后将收集工具生成的 `download.json` 复制为同目录隐藏临时文件，设为 `0644`，再重命名替换正式 JSON。不发布 Windows x64 时不改已有投影；不要用示例 JSON 或手写文件名代替生成结果。
7. 完成下一节的 HTTP 验证，并刷新下载页检查版本和下载按钮。

第 6 步只需 Shell 文件操作，不依赖服务器上的 Node。以下在第 1–5 步已完成后执行，路径替换为实际发布目录：

```bash
(
  set -eu
  download_public=/srv/multica-updates/public
  test ! -L "$download_public"
  test ! -L "$download_public/download.json"
  test ! -d "$download_public/download.json"
  download_projection_tmp=$(mktemp "$download_public/.download-json.XXXXXX")
  trap 'rm -f "$download_projection_tmp"' EXIT
  cp /srv/incoming/desktop-1.0.0-windows-x64/download.json "$download_projection_tmp"
  chmod 0644 "$download_projection_tmp"
  mv -f "$download_projection_tmp" "$download_public/download.json"
)
```

不要直接同步整个目录而让 YAML 或 JSON 先于安装包上线，也不要使用带删除选项的同步操作清理历史安装包。最后 JSON 切换失败时保留旧文件，修复传输或权限后用同一份已验证发布重试。发布完成后，Nginx 会直接读取新文件，不需要重启。

### 4.4 验证发布结果

在具备仓库依赖且能访问下载服务的内网机器执行自动校验，下面使用 Windows x64 和预期版本 `1.0.0`：

```bash
bash scripts/desktop-updates.sh \
  --env-file /opt/multica-updates/updates.env \
  verify latest.yml --expected-version 1.0.0
```

验证机器没有 Docker Compose 时，可以直接调用 Node 工具，不读取服务器 env 文件：

```bash
node apps/desktop/scripts/verify-updates.mjs \
  --url http://10.10.10.20:18080/desktop \
  --metadata latest.yml \
  --expected-version 1.0.0
```

脚本校验元数据、预期版本、HEAD、Range 和完整下载的大小及 SHA-512，拒绝跳转和不安全的引用。成功输出 JSON 证据，失败返回非零退出码。每个实际发布通道分别执行；Windows ia32 改用 `latest-ia32.yml`。检查会完整下载元数据引用的文件，需要相应时间和带宽。

blockmap 若存在，脚本检查其可读取性和传输一致性；没有元数据中的预期摘要时，不能把这个结果当成“已与原始构建 blockmap 校验值比对”。另外将交付的 blockmap 与原始构建文件逐字节或按 SHA-256 比对，并将其列入校验清单。自动下载验证也不等于客户端安装验收。

排查问题时，也可以从内网客户端所在网络手工验证，下面使用 Windows x64 示例文件名：

```bash
curl -fsS http://10.10.10.20:18080/desktop/latest.yml

curl -fsSI \
  http://10.10.10.20:18080/desktop/multica-desktop-1.0.0-windows-x64.exe

curl -fsS -D - -o /dev/null -H 'Range: bytes=0-1023' \
  http://10.10.10.20:18080/desktop/multica-desktop-1.0.0-windows-x64.exe
```

检查 YAML 中是预期版本，HEAD 返回 `200`，Range 返回 `206` 和 `Content-Range`，元数据响应包含 `Cache-Control: no-cache`。元数据中的所有引用文件都应能下载。

`verify` 不校验下载页的 JSON。Windows x64 还需访问 `/desktop/download.json`，确认 `schemaVersion=1`、`platform=windows`、`arch=x64`，以及 `version=1.0.0`、`file`、`size` 与 `latest.yml` 和此次已验证安装包一致。刷新 `/desktop/` 后下载按钮应指向该包。`verify` 的 JSON 证据验证更新通道及传输，不能代替下载页交互测试；同时检查服务器地址复制、常见问题键盘展开，以及断开公网后所有内容仍可使用。内网 HTTP 或剪贴板权限被拒绝时，页面应如实反馈，并允许选中地址手动复制。

至少完整下载一次安装器并核对 SHA-512。以下需验证机安装 OpenSSL，输出值应等于 YAML 中该文件的 Base64 `sha512`：

```bash
curl -fS -o /tmp/multica-desktop-1.0.0-windows-x64.exe \
  http://10.10.10.20:18080/desktop/multica-desktop-1.0.0-windows-x64.exe

openssl dgst -sha512 -binary /tmp/multica-desktop-1.0.0-windows-x64.exe \
  | openssl base64 -A
```

## 5. 客户端配置更新 URL

### 5.1 首次配置

在包含自动配置功能的客户端中保存业务服务器地址后，会自动写入 `http://业务服务器主机:18080/desktop`。业务地址的协议、端口和路径不会沿用到更新地址。例如 `https://10.10.10.20:18443` 对应 `http://10.10.10.20:18080/desktop`。旧配置缺少字段时会在启动时自动补齐；通过界面保存地址后，下次检查更新就会生效。

v0.5.2 尚无自动写入功能，首次升级仍需按下面的方法补充字段，或手工覆盖安装包含修复的版本。使用独立下载主机、其他端口或 HTTPS 更新服务时，也需要手工配置。先配置好业务服务器，再完整退出应用：

| 系统 | 配置文件 |
| --- | --- |
| Windows | `%USERPROFILE%\.multica\desktop.json` |
| macOS / Linux | `~/.multica/desktop.json` |

备份原文件，在已有 JSON 对象里增加或修改 `updateUrl` 字段：

```json
"updateUrl": "http://10.10.10.20:18080/desktop"
```

这是一行字段示例，不是完整配置文件。保留 `schemaVersion`、`apiUrl`、`appUrl`、`wsUrl` 及其他已有字段，注意 JSON 字段间的逗号。Windows 使用 UTF-8 保存，并确认文件名不是 `desktop.json.txt`。

升级备份还应包含当前系统用户实际使用的 Electron 用户数据目录，其中有 `device-identity.json`、登录会话及页面持久状态；先完整退出应用，再备份整个目录并保留权限。只备份 `%USERPROFILE%\.multica\desktop.json` 不能保住设备身份。另行备份 CLI/daemon 配置、身份和执行记录；不得向所有终端下发同一份身份文件，也不要通过删配置“修复”升级后账号变化。

重新打开客户端，在设置中检查更新。

- URL 指向包含 YAML 的目录，不指向某个安装包或某个 YAML 文件。
- 客户端填写下载服务器的真实 IP 或域名；`127.0.0.1` 指向客户端自己。
- 默认更新目录会随连接界面中保存的业务主机变更；已有自定义 `updateUrl` 会保留。
- 更新地址不含版本号。只要服务器地址不变，后续升级无需再次修改。
- 包含自动配置功能的版本会补齐同一主机的默认更新地址。v0.5.2 缺少该字段时仍使用安装包内置的发布源。
- 已安装版本若不支持 `updateUrl`，先手工覆盖安装一次支持该配置的版本。

### 5.2 使用配置工具

具备仓库文件和 Node.js 22.18+ 的环境可以使用工具；普通用户电脑也可以直接修改 JSON，无需额外安装 Node.js。

在客户端对应操作系统用户下，从仓库根目录执行：

```bash
node apps/desktop/scripts/configure-updates.mjs \
  --url http://10.10.10.20:18080/desktop
```

也可以显式指定客户端配置文件的实际路径：

```bash
node apps/desktop/scripts/configure-updates.mjs \
  --url http://10.10.10.20:18080/desktop \
  --config /实际路径/desktop.json
```

工具仅修改更新 URL，并将原文件备份到同目录。文件缺失或格式无效时会拒绝修改。批量下发应合并各用户已有配置，不要用统一文件覆盖不同用户的业务地址。

已有 `updates.env` 的运维环境也可以使用统一 Shell 入口，显式指定待下发的客户端配置副本：

```bash
bash scripts/desktop-updates.sh \
  --env-file /opt/multica-updates/updates.env \
  configure --config /实际路径/desktop.json
```

在服务器执行此命令只修改指定的文件，不会远程修改其他电脑。将配置副本下发到对应客户端用户目录后，仍需完整重启客户端；不要在服务器省略 `--config` 后误以为所有客户端都已完成配置。

## 6. 客户端如何完成更新

```mermaid
flowchart TD
    A[构建更高版本的稳定安装包和更新元数据] --> B[转入内网并校验]
    B --> C[先发布安装包和 blockmap]
    C --> D[替换对应 latest YAML，再替换 Windows 下载页 JSON]
    D --> E[客户端自动或手动检查更新]
    E --> F[发现更高版本，后台下载并校验]
    F --> G[下载完成，提示重启更新]
    G --> H[退出安装，再次启动进入新版本]
```

按当前实现，自动更新默认开启：客户端启动约 5 秒后检查一次，之后每小时检查一次。用户也可以在设置中手动检查；发现新版后会自动下载。关闭自动更新会停止后续自动检查，手动检查仍可使用。

下载完成后才显示更新提示。用户可以点击重启安装；当前也启用了正常退出应用时安装。关闭窗口是否真正退出应用取决于平台和应用状态，验收时要分别确认。

开发窗口 `pnpm dev:desktop` 不能替代已安装客户端的升级验收。第一次接入及每次正式发布，都应先在测试终端确认版本、签名和安装权限符合目标平台要求。

## 7. 日常升级检查清单

已完成首次部署和客户端 URL 配置后，每次桌面升级的最短流程是：

1. 取得已通过真实旧版升级验收的原始安装包和完整更新文件，执行 `collect`。
2. 将完整产物目录转入内网。
3. 用固定的 `updates.env` 执行 `publish`。
4. 执行 `verify <架构对应 YAML> --expected-version <版本>`。
5. Windows x64 刷新下载页，核对当前版本、下载链接及业务地址。
6. 在测试终端执行一次真正的检查更新、安装、重启和用户状态验收，记录结果。

每次发布建议保存校验 JSON 和发布记录。以下仅在校验成功时保存最终证据文件，失败会保留错误输出并返回非零状态：

```bash
mkdir -p /srv/multica-updates/release-records
if bash scripts/desktop-updates.sh \
  --env-file /opt/multica-updates/updates.env \
  verify latest.yml --expected-version 1.0.0 \
  > /srv/multica-updates/release-records/1.0.0-windows-x64.verify.tmp; then
  mv /srv/multica-updates/release-records/1.0.0-windows-x64.verify.tmp \
    /srv/multica-updates/release-records/1.0.0-windows-x64.verify.json
else
  exit 1
fi
```

`release-records/` 不对外提供下载。重新验收同一版本时，使用带日期的记录名，避免覆盖前一次证据。

发布记录至少包含版本、客户端平台/架构、源码提交、签名情况、产物来源、操作者、时间、元数据备份位置、HTTP 校验结果和真实客户端验收结果。可按下面的表格逐次记录：

| 项目 | 本次填写 |
| --- | --- |
| 版本 / 平台 / 架构 | |
| 源码提交 / 签名情况 | |
| 产物源目录 / 下载 URL | |
| 发布时间 / 操作者 | |
| 旧元数据备份 / 校验 JSON | |
| 旧版 → 新版实际升级结果 | |
| 登录状态、配置和数据验证 | |
| 认证模式是否变更 / 账号迁移安排 | |
| 平台管理是否首次启用 / 管理员登录验收 | |
| 遗留问题 / 恢复方案 | |

- [ ] 新版本高于已安装版本，目标系统与架构正确；记录实际签名状态。未签名安装包不能宣称已通过 Authenticode 或 SmartScreen 信任验收。
- [ ] 安装包、ZIP、blockmap 和构建生成的 YAML 已完整收集并校验。
- [ ] 旧安装包保留，当前 YAML 和 Windows 下载页 JSON 已在同一备份点保存。
- [ ] 安装包先上线，再切换对应 YAML，Windows x64 的 `download.json` 最后切换，发布时没有覆盖不同内容的同名版本文件。
- [ ] 下载页仅提供当前 Windows x64，刷新后版本与安装包一致；管理员业务地址配置保持不变。
- [ ] 从内网终端验证 YAML、完整下载校验和 Range `206`。
- [ ] 使用真正 v0.9.9 原始 Windows x64 安装器作为起点，检查、下载并安装 v1.0.0，重启后版本、架构、源码提交和新图标正确；保存安装器原始 SHA-256。
- [ ] 业务地址、更新地址、设备身份、原账号、登录状态、更新偏好、已有标签页/草稿和必要的本地数据保留；升级后再次普通重启仍保留。
- [ ] 安装目录包含同源 x64 CLI，实际执行版本检查；阻断公网后可用，未触发下载上游 CLI 的补偿路径。
- [ ] 在真实客户端完成原登录、任务、评论、附件、通知与协作流程；检查功能介绍两个入口、缩放及标签页关闭、交接说明版本、个人任务材料复制/项目选择/重复请求恢复、执行知识的准确版本及不可见状态。
- [ ] 在绑定设备上浏览项目本地目录和子仓库，从任务打开源码，再核对文件与提交。其他设备应提示目录受限。用新版守护进程执行本地 Git 任务，核对实时差异和结束后冻结的快照。
- [ ] 交付说明已包含[认证方式配置与迁移](offline-upgrade.zh-CN.md#authentication-mode)，写明是否切换认证模式；如需迁移，已安排服务端配置、迁移窗口和原账号数据验收。
- [ ] 旧环境需要首次开启管理后台时，随交付说明附上[服务端后台启用步骤](offline-upgrade.zh-CN.md#platform-administration)，完成业务 `.env` 配置、固定部署 UUID、后端重建、专用管理员自动初始化、首次改密及总览/账号列表验收。初始密码仅从服务器私有文件读取，不随安装包下发；已有管理员不重置。仅安装新版桌面端不会启用服务端后台，也不会授予超级管理员权限。
- [ ] 阻断公网后仍可更新，下载请求都走内网，正在运行的任务已妥善处理。
- [ ] 记录发布版本、时间、平台架构、操作者及验收结果。

本次验收的两个稳定版本固定为真实 v0.9.9 和候选 v1.0.0。先在小范围测试终端完成实际升级，再让其他终端接入正式更新源；当前静态更新源本身不提供按用户分批发布功能。

## 8. 查看服务和故障恢复

在服务器的部署目录执行：

```bash
cd /opt/multica-updates

bash scripts/desktop-updates.sh status
bash scripts/desktop-updates.sh logs
```

需要停止下载服务时：

```bash
bash scripts/desktop-updates.sh stop
```

停止服务保留宿主机存储；恢复时使用第 2.3 节的启动命令。

| 现象 | 检查与处理 |
| --- | --- |
| `/health` 无法访问 | 检查容器状态、监听地址、防火墙和路由 |
| `/health` 正常，但检查更新返回 404 | 检查 `updateUrl` 是否指向 `/desktop`，对应架构的 YAML 是否存在 |
| `/health` 正常，但下载页返回 404 | 确认新版页面已由 `start` 安装；按第 2.5 节检查 Nginx 已加载新路由 |
| 页面提示下载暂不可用 | 检查 `download.json` 存在且与 Windows x64 发布一致，安装包 HEAD 可读且长度正确；首次接入按第 2.5 节补齐投影 |
| 页面没有业务地址 | 编辑持久化 `download-config.json` 的 `serverUrl`，不要改 `DESKTOP_UPDATES_URL` 来代替它 |
| 安装包返回 403 | 检查挂载目录和文件权限，容器 UID `101` 需要读取权限 |
| 文件能下载，但客户端未发现新版 | 检查版本是否更高、平台通道是否正确、是否误用预发布包，以及是否完整重启加载配置 |
| 校验失败 | 停止切换元数据，重新转入原始产物；不要修改 YAML 来迎合损坏文件 |
| 发布锁未释放 | 确认没有发布进程后，再按锁内记录处理遗留锁；不要绕过正在工作的发布进程 |
| 最后写入 `download.json` 失败 | 视为发布失败；旧 JSON 仍指向保留的旧包，修复磁盘/权限问题后重试同一发布源 |
| 需要撤回新版本 | 备份当前 YAML 和 JSON，确认旧包仍完整，从同一备份点分别原子恢复旧 YAML 与 `download.json`，再验证更新通道和下载页 |
| 需要恢复客户端配置 | 完整退出客户端，用保存的配置备份恢复后重启 |

恢复旧 YAML 和 JSON 只影响后续版本发现及下载页入口，不保证停止已经开始的下载，也不会让已升级客户端自动降级。两份文件分别切换，回退时暂停并行发布并保留完整旧包。首次接入前没有 JSON 的备份点应恢复为“未配置下载信息”，不要随意留下另一版投影。管理员维护的 `download-config.json` 不随版本回退覆盖。已安装的问题版本优先通过更高版本的修复包恢复，必要时使用受控的手工覆盖安装。

手工覆盖安装旧版也不等于服务端降级。v1.0.0 新增迁移 `934` 至 `964`，逆向脚本会删除个人知识库、代码审阅评论/多轮范围/受控推送、检查点、分叉血缘及相关列与索引；既有 `929`～`933`、`920`～`927`、`916`/`917`、`918`、`909`、`907` 保护继续生效，不得删除记录绕过保护。必须恢复旧版本时，停止写入，在隔离目标验证升级前数据库、附件/资源、配置和对应客户端身份的同一备份点，再按服务端手册切换。恢复将舍弃备份点之后的写入，须记录影响和补录安排。保留原认证模式，不能靠切换到设备登录找回密码账号。

## 9. 当前验证边界与参考资料

2026-09-24 的历史记录覆盖本机 Nginx 部署、产物校验发布、完整 HTTP 下载、SHA-512、Range 和重启持久化；其中 `0.4.48-dirty` Windows ia32 包只是当时的下载测试材料，不是 V1.0.0 的验收证据。

V1.0.0 的构件来源、Windows 实际升级起点、安装/自动更新结果、签名状态和未测范围，以本次发布记录为准。本手册不预先宣告上述验证通过。原生 CI 的安装或更新结果不能代替客户内网终端、权限提升、Authenticode/SmartScreen 信任及断网使用验收；如果任一项未执行，应明确标为未测。本文 IP 和目录是操作示例，不能原样覆盖已有业务配置。

维护方可在源码仓库查阅 `docs/desktop-intranet-update-plan.zh-CN.md` 的历史设计及 `docs/desktop-updates-local.zh-CN.md` 的开发机说明；它们包含历史实现和源码引用，不纳入本次操作文档 ZIP。当前部署步骤以本手册和 [v1.0.0 升级说明](releases/v1.0.0-upgrade.zh-CN.md) 为准。

2026-09-24 手册复验记录及其他历史任务的内部验证记录由维护方保存在审计目录中，不纳入公开文档 ZIP，也不能替代 v1.0.0 的验收记录。
