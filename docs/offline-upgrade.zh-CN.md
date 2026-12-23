# Multica 内网离线升级操作文档

本文档适用于已经拿到 Multica 服务端离线升级包、且服务器不能访问公网的场景。

如果本次只发布桌面安装包，使用桌面下载服务单独交付的《桌面端内网部署与升级操作手册》（`desktop-intranet-update-runbook.zh-CN.md`）中的 `publish` 和 `verify`，无需执行这里的后端和数据库升级。一次交付同时包含服务端与桌面端时，分别按两份手册完成验收；先根据该版本兼容性要求安排升级顺序，再开放桌面更新通道。下载服务健康不代表业务服务或客户端安装已经升级成功。

收到升级包后，先核对随包发布记录中的版本、完整源码提交和校验和。内网服务器不需要源码、Node.js、pnpm 或 Go 工具链，只需要 Docker 和 Docker Compose。

升级包包含后端、前端和 PostgreSQL 镜像。后端启动时会自动执行数据库迁移。升级过程中不要执行 `docker compose down -v`，也不要删除 `pgdata` 或 `backend_uploads` 数据卷。

自动迁移由后端镜像的入口脚本执行：每次启动先运行 `migrate up`，已执行的迁移会跳过，只有迁移成功后才启动 API。迁移失败时容器退出，升级脚本不会报告成功。验收使用 `/healthz`，同时检查数据库连接和迁移版本；`/health` 只说明进程存活，不能作为升级成功的依据。

直接运行 `server` 二进制或 `go run ./cmd/server` 会绕过镜像入口，不会自动迁移。本地源码环境应使用 `make up C=api` 或 `make start`；手动部署二进制时，必须用同一份数据库配置先执行 `migrate up`，成功后再启动 `server`。仅升级桌面安装包不会更新服务端数据库。

升级包也包含累计变更说明和发布工具。桌面端与 Web 的“帮助 → 变更说明”从本部署读取这些记录，不需要访问官网。发布器会复用已导入的前端镜像运行，使用 `--pull never`，目标机无需另装 Node。

升级默认保留现有认证方式。需要在桌面端设备自动注册与用户名密码注册之间选择时，先阅读[第七节：认证方式配置与迁移](#authentication-mode)，再安排切换；仅安装新版桌面端不会改变服务端认证模式。

本版本把协作任务中的“协作上下文”显示为“交接说明”，已有文档和历史版本保留。服务端仍通过 `MULTICA_COLLABORATION_MEMORY_MAX_BYTES` 控制文档的 UTF-8 字节上限，默认 `131072`（128 KiB），可调范围为 `32768`–`524288`（32–512 KiB）；越界值会使 API 拒绝启动。修改 `.env` 后按 7.4 节沿用覆盖文件重建 backend，仅执行 Compose `restart` 不会更新容器环境。调低上限后，已有文档仍可读取，下一次写入需要符合新上限。

同时升级服务端和运行时守护进程时，**先停止旧版协作派发写入方，升级服务端（包括数据库迁移和 Web），完成 `/healthz` 与登录验收，再升级 daemon**。旧协作运行只能凭原身份提交终止证明和已有回执，不能继续领取、执行或新增业务输出。普通工作空间执行仍遵循自身的版本兼容要求。停止请求不等于终止确认；失联运行的容量须保留到取得有效证明。

v0.9.0 已采用人工协作模式，本次保留退役状态并通过迁移 `925_collaboration_creation_enable` 确保“新建协作任务”在全新安装及升级后默认开放；共享 AI 执行已永久移除：成员可以新建协作任务，但智能体不会运行这些任务。新建开关保存在数据库中，不由 `.env` 控制。需要关闭或核对状态时，在升级完成后按[8.3 节](#collaboration-gates)处理。

## V1.0.0 升级范围

本手册对应 V1.0.0（SemVer `1.0.0`，标签 `v1.0.0`），目标交付为 Linux `amd64`（x86_64）服务端离线升级包和 Windows x64 桌面端。公开 backend/web 镜像另外包含 `arm64` manifest，但不表示本次提供 ARM64 离线包或其他桌面安装包。最终源码提交、镜像来源与 digest、安装器和升级包 SHA-256，以及实际通过和未完成的验收项，以本次发布记录为准。版本专项说明位于文档 ZIP 的 `docs/releases/v1.0.0-upgrade.zh-CN.md`。

本次比较基线为真实公开的 **v0.9.9**，源码提交为 `29889b2d4e6c0cf498f434abfaf4908a8c24db19`，于 2026-12-17（UTC）公开发布。GitHub 当前仓库为 `yangshangwei/multicaEnhanced`，历史 changelog 的 `yangshangwei/multica-0.4.37` 身份保持不变。升级前用现有镜像、`/health` 返回的版本、`/healthz` 和完整迁移记录确认真实起点；其他旧版或定制部署需要另外核对差异。

### v0.9.9 → v1.0.0 的数据库与配置变化

| 项目 | v0.9.9 | v1.0.0 | 本次变化 |
| --- | ---: | ---: | --- |
| up SQL | 921 | 952 | 新增 `934` 至 `964` 共 31 条迁移，覆盖代码审阅评论/提交与多轮范围、受控推送、分叉血缘与检查点、个人知识库与蒸馏及 23 个并发索引 |
| down SQL | 921 | 952 | 对应 31 个逆向脚本会删除新增表、列与索引 |
| 应用查询 SQL | 155 | 160 | 新增 5 份查询（`daemon_git_push.sql`、`inbox_actionable.sql`、`personal_knowledge.sql`、`task_checkpoint.sql`、`task_fork.sql`）并更新 9 份查询 |
| 迁移最大数字前缀 | 933 | 964 | 验收时按完整迁移名核对 |
| 部署环境变量 | 现有配置 | 沿用原值 | 无新增必填项。保留认证模式、外部模型策略和各项显式设置 |
| 主运行 Compose、覆盖模板及桌面下载服务配置 | 现有配置 | 沿用原值 | 保留挂载、服务地址和覆盖文件顺序 |

后端容器先执行 `migrate up`，成功后才启动 API。完整 `v0.9.9` 部署应新增 **31 条**迁移记录，原有 `921` 条记录及 `applied_at` 应保持原样。全新安装应有 `952` 条记录，普通重启后再次核对。

**禁止在生产环境直接执行 `migrate down` 降级。** `934` 至 `964` 的逆向脚本会删除个人知识库、代码审阅评论与提交记录、执行检查点、任务分叉血缘、守护进程推送记录及相关列与索引。恢复旧版本必须按第四节验证完整协调备份恢复流程。

发布时逐项比较基线、最终源码和构件内的完整文件名及 SHA-256；完整清单和实际隔离升级结果以随包验证记录为准。历史编号存在间隙和同数字前缀，不能只看最大编号。实际部署若使用定制 SQL、缺少基线迁移或存在额外账本记录，先在隔离数据库核对。条件跳过的迁移也可能已记入 `schema_migrations`，还需核对实际表、列以及索引的 `indisvalid`、`indisready`；不得手工补账本来跳过缺失对象。

保持已有认证方式，**本次升级无需切换设备自动注册或密码登录**。保留 `.env`、数据库密码、`JWT_SECRET`、其他加密密钥、固定部署 UUID、公开地址、端口、功能选择及原有 Compose 覆盖文件顺序。不要用 `.env.example` 覆盖现有配置，也不要重新生成已有密钥。升级工具只更新镜像选择和变更说明路径等升级所需项；手工修改配置前仍应另行备份。

本次升级不要求重新建立工作空间、重置偏好或清空草稿。AI 辅助流式输出、AI 对话延后和收件箱关注分组需要匹配的服务端协议；升级期间不要让旧 API 与新 API 同时写入同一数据库。CLI 的未知后端条目保留和 AI小队版本 1 列偏好迁移已经包含在 v0.9.1 中，不是本次新增配置迁移。保留已有客户端身份、登录、标签页和草稿数据，实测通过后再开放更新。

### 已有配置与更早版本的历史说明

以下配置已在 v0.9.9 基线中存在，`MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS` 默认值为 `true`。从更早版本升级时，应按实际版本另行比较配置差异。

`MULTICA_DESKTOP_DOWNLOAD_URL` 是可选项。Web 不自带 `/download` 页面：未配置时，登录页、上手引导和首页不显示桌面端下载入口。历史迁移 745 会删除停用的 Cloud 等候名单字段 `cloud_waitlist_email`、`cloud_waitlist_reason`；尚未执行该迁移且仍需这些数据的旧部署，应先导出。完整 v0.9.0 部署不会在本次再次执行它。首次初始化管理员时，部署目录所在的 Linux 内核及文件系统必须支持独占原子重命名，见 7.5.3 节。

下表用于核对保留项。更早版本曾新增各平台 CLI 安装命令、知识与接收人目录开关，并移除 `FF_ITERATIONS_I1`；这些均已包含在 v0.9.0。保留现有值和内网安装命令，不为本次升级重新配置。

| 配置 | 未设置时 | 操作要求 |
| --- | --- | --- |
| `FF_PROJECTS_P1` | `true` | 项目概览/进展默认可用；设 `false` 停止新进展写入并撤下入口，保留历史和描述版本校验 |
| 工作空间分拣/迭代 | 未保存设置时默认启用 | 迁移 567 不改写已有设置，包括明确关闭的记录；所有者或管理员按工作空间管理 |
| `FF_ITERATIONS_I1` | 已移除 | 旧值不再控制迭代；已启用但曾被部署总开关隐藏的空间会恢复可用，见第八节 |
| `MULTICA_PLATFORM_ADMIN_ENABLED` | `false` | 仅密码模式下按需启用；升级脚本按[7.5 节](#platform-administration)自动初始化首次管理员，已有平台账号和权限保留 |
| `MULTICA_MANAGED_INSTALLATIONS_ENABLED` | `false` | 仅按需启用；要求密码模式和有效、固定的 `MULTICA_DEPLOYMENT_ID` UUID |
| `MULTICA_DEPLOYMENT_ID` | 空 | 已有值必须保留，不能每次升级生成新的 UUID |
| `MULTICA_ADMIN_*_RETENTION_DAYS` | 空 | 三项已声明的管理保留期可传入；只展示策略，不启用自动清理 |
| `MULTICA_CLI_INSTALL_COMMAND_WINDOWS` / `_MACOS` / `_LINUX` | 空 | 为各系统提供完整内网安装命令；有自定义来源时，未配置系统不会回退公网 |
| `MULTICA_CLI_INSTALL_COMMAND` | 空 | 保留旧客户端命令；新版仅作为 macOS/Linux 的备用命令 |
| `MULTICA_DESKTOP_DOWNLOAD_URL`（可选） | 空 | Web 端"下载桌面端"入口指向的下载页，通常是桌面下载服务的 `http://<下载服务器>:18080/desktop/`；必须是 http(s) 绝对地址，主机用 IP 或 ASCII 主机名，不含用户名密码；留空或非法时隐藏所有下载入口，非法值会在后端启动日志中警告 |
| `MULTICA_APP_URL` | `http://localhost:3000` | 填写用户在浏览器中打开 Web 的地址，例如 `http://10.10.10.30:3000`，不带末尾斜杠；修改后重建后端，并确认 `/api/config` 返回的 `daemon_app_url` 是该地址。桌面端的成员分享链接、复制链接和“在浏览器中打开”都使用它；保持默认值时，桌面端只能改用业务服务器地址，生成的链接打不开 |
| `MULTICA_COLLABORATION_MEMORY_MAX_BYTES` | `131072`（128 KiB） | 协作上下文文档上限，按 UTF-8 字节计算；可调范围 `32768`–`524288`，越界时 API 启动失败 |
| `MULTICA_KNOWLEDGE_CONTEXT_ENABLED`（可选） | `true` | 未设置或空值默认开启，字面值 `true` 开启，`false` 和其他非空值关闭；保留原环境中的显式 `false`。新版本支持知识 v1/v2 严格读取、自动知识暂停和精确会话授权；先升级所有服务端读者及匹配客户端、守护进程，再允许新形态写入，不混用旧 API 实例 |
| `MULTICA_COLLABORATION_DIRECTORY_ENABLED`（可选） | `true` | 接收人选择器列出本 Server 全部可用账号的姓名和头像；只有设为 `false` 时改为只列出共享工作空间或共同参与过协作单的人，其他人仍可精确查找。开启且未关闭 `ALLOW_SIGNUP` 时，API 启动日志会警告 |
| `MULTICA_AI_ASSIST_ALLOW_LOCAL_MODELS` | `true` | 允许桌面端连接本机回环地址上的模型服务，如 `127.0.0.1` 和 `localhost` |
| `MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS` | `true` | 桌面端默认允许外部模型服务，包括内网 IP 和企业域名。如需禁止外部模型，请在升级前将此项设为 `false` 并清空下方白名单。修改后重建后端容器 |
| `MULTICA_AI_ASSIST_ALLOWED_EXTERNAL_HOSTS` | 空 | 允许外部模型时，留空表示不限制主机。要限定主机，请填写用英文逗号分隔的主机名或 IP，例如 `llm.example.com,192.168.1.100`。工作空间可进一步限制访问 |
| `MULTICA_AI_ASSIST_{RECOMMEND,OPTIMIZE,DRAFT}_{FIRST_TOKEN,IDLE,TOTAL}_TIMEOUT`（v0.9.6 新增，可选） | 推荐 5s/8s/15s；优化 10s/15s/45s；草稿 15s/15s/45s | 服务端 AI 辅助流式预算，接受 `20s` 等 Go 时长或正整数秒；非法值回落默认 |
| `MULTICA_FEATURE_DELIVERY_GATE_PROJECT` / `_GITHUB_REPOSITORY` / `_REQUIRED_CHECKS`（v0.9.6 新增，可选） | 空，门禁关闭 | 仅用于单个软件开发试点项目；三项须一起配置，所有 API 副本保持一致，并先在非生产项目验证。后端启动日志会报告已启用的门禁或被拒绝的取值 |
| `FF_SQUAD_REVIEW_RETURN_SQUADS`（v0.9.7 新增，可选） | 空（仅 `security-remediation` 与试点项目回传） | 逗号分隔的内置小队模板键（`review-gate`、`docs`、`maintenance`、`release`），控制受限审查者结果回传原队长；`true`/`on`、未知/重复/非法值均不启用并在启动日志报告 |
| 协作开关（数据库，非环境变量） | 新建协作任务开放，AI 执行关闭 | 迁移 925 在全新安装和升级时均确保开放新建协作任务；如需关闭可在升级后于平台管理后台修改，见 [8.3 节](#collaboration-gates) |

`JWT_SECRET`、数据库账号密码、各集成加密密钥、公开 URL、端口及客户端身份文件均须保留。Web 和 Windows Desktop 应配套更新：新版 Desktop 的浏览器登录需要兼容 Web 返回一次性 `desktop_state`。先完成服务端/Web 升级与登录验收，再发布桌面更新。

“添加电脑”中的安装命令是公开配置，由 `/api/config` 返回，不得包含密码、令牌或其他凭据。全未设置时仍显示公网默认安装命令，隔离内网应填写实际支持系统的内网命令；任意自定义命令存在时，未配置系统不会回退公网。通用命令只供新版 macOS/Linux 备用，Windows 必须单独配置。修改现有 `.env` 中对应项后，沿用原 Compose 覆盖文件顺序重建后端。目标电脑访问 API 和 Web 的地址应为可达的 HTTP(S) 地址，不能使用服务器自身的 `localhost`、回环或通配地址。

### 独立 CLI 与 daemon 的升级

本次 fork 的发布目标是 `yangshangwei/multicaEnhanced`。当前 `multica update` 及桌面端缺少内置 CLI 时的公网下载仍指向上游 `multica-ai/multica`，不会因发布本 fork 的 GitHub Release 自动改为本次版本。内网不要用该公网自更新取得 V1.0.0。

先完成服务端/Web、数据库和登录验收，再校验本次交付的对应平台 CLI 摘要，在维护窗口停止现有 daemon，备份原二进制并受控替换，随后沿用原账号、配置、身份和启动方式重启。运行 `multica version --output json`，核对版本、平台架构和源码提交。不要覆盖 `.multica` 配置目录或重新注册设备。自托管 daemon 默认关闭公网自动更新；保持该设置，需要明确禁止时在 daemon 的实际运行环境设置 `MULTICA_DAEMON_AUTO_UPDATE=false` 或沿用 `--no-auto-update`。

Windows 桌面安装包应包含同源 CLI，正常使用内置文件；升级验收要检查其存在、版本与 x64 架构。不要把缺少内置 CLI 后的公网下载当作离线安装成功。桌面程序的 `updateUrl` 只控制桌面更新源，不控制独立 CLI 的公网自更新来源。

## 一、把升级包传入服务器

通过 U 盘或内网把 `multica-server-upgrade-*.tar.gz` 以及对应的 `.sha256` 文件传到服务器。升级包必须与服务器架构一致：

```bash
uname -m
```

`x86_64` 对应 `linux/amd64`，`aarch64` 或 `arm64` 对应 `linux/arm64`。

## 二、在服务器上执行升级

先完成本节的备份与停写准备，再运行升级命令。排定维护窗口，停止所有 API 副本、调度/后台写入进程和外部写入方，处理在途任务；保留旧运行取得终止证明所需的协议及证据。确认数据库和附件/资源不再变化后，建立同一时间点的完整备份，并在隔离目标完成至少一次恢复验证。

| 备份对象 | 必须包含的内容 |
| --- | --- |
| 实际业务数据库 | 全部业务表、账号/密码凭据、协作和知识历史、操作回执、`schema_migrations` 完整名称及时间戳；恢复所需角色、授权、扩展与表空间定义；记录 PostgreSQL 版本和恢复工具 |
| 附件及资源 | `backend_uploads` 卷或实际对象存储、启用时的完整 `managed_resources` 卷、手工投放的 skill/MCP 目录及原权限 |
| 部署配置 | `.env`、主 Compose、全部覆盖文件及顺序、命令记录、端口/公开地址、固定部署 UUID、`changelog` 目录 |
| 密钥与身份 | `JWT_SECRET`、数据库和集成密钥、认证模式及限流配置、密钥托管引用；桌面 `desktop.json`、用户数据目录及设备身份，CLI/daemon 配置、身份和本地执行证据 |
| 恢复材料 | 真正 v0.9.9 的原镜像及摘要、安装器、完整更新文件、原配置和同一备份点的校验清单；必要的私有初始化凭据文件须与数据库状态一致 |

备份包含敏感数据，应放入访问受限的存储，不得加入公开发布附件、普通日志或测试报告。不要用 `source .env` 加载配置。关闭客户端后再备份其用户数据目录，保留已有草稿和偏好。使用 Web 的用户还应保留原站点的浏览器持久数据和必要草稿；服务端 dump 不包含浏览器本地状态。

`offline-upgrade.sh` 的自动备份只导出 Compose `postgres` 服务中的数据库，并保存 `.env`、旧主 Compose、命令记录和显式传入的覆盖文件；**它不会自动停写，也不备份附件、资源和客户端身份**。普通 `pg_dump` 不包含数据库集群的角色和表空间定义，恢复所需的全局对象须另行保存。若后端连接外部数据库，必须先确认备份的是后端实际连接的实例；本地 `postgres` 的导出不能代替外部数据库备份。不能仅凭升级脚本生成 `database.sql` 就认定完整恢复点已经建立。

假设当前部署目录是 `/opt/multica`：

```bash
sha256sum -c multica-server-upgrade-v1.0.0-linux-amd64.tar.gz.sha256
mkdir -p /opt/multica-upgrade
tar -xzf multica-server-upgrade-v1.0.0-linux-amd64.tar.gz -C /opt/multica-upgrade --strip-components=1

cd /opt/multica-upgrade
./offline-upgrade.sh \
  --deployment-dir /opt/multica \
  --yes
```

脚本会用包内版本替换 `/opt/multica/docker-compose.selfhost.yml`，并备份原文件。**如果以前直接修改过主 Compose，先把自定义端口、挂载、环境变量等整理到持久化的覆盖文件中，再执行升级。** 不能依赖旧主文件里的定制内容自动合并。

已有覆盖文件时，每次升级都按原顺序重复传入 `--compose-file`。相对路径以部署目录为基准；文件应保存在 `/opt/multica` 等持久目录，不要指向之后会删除的升级包目录。例如已经启用资源发布并另有本机配置：

```bash
./offline-upgrade.sh --deployment-dir /opt/multica \
  --compose-file docker-compose.resource-publishing.yml \
  --compose-file docker-compose.local.yml \
  --yes
```

只传实际使用的文件，不要为普通升级启用资源发布。脚本在备份、变更说明解析和服务启动中沿用相同顺序；缺失文件会使升级停止。未列出的覆盖文件不会自动读取。

覆盖文件不能把后端或前端 `image` 固定为旧版本。脚本会用本次选定镜像和全部覆盖文件解析 Compose，并在导入镜像后、写入备份或部署配置前校验两个服务的实际镜像。不匹配时停止，提示移除或调整覆盖文件中的 `image`；此时仅镜像已导入，原配置和运行服务未改变。可移除该覆盖项，或分别使用 `${MULTICA_BACKEND_IMAGE}:${MULTICA_IMAGE_TAG}`、`${MULTICA_WEB_IMAGE}:${MULTICA_IMAGE_TAG}` 跟随本次目标版本，再重新升级。

脚本会依次：

1. 检查升级包架构和镜像归档校验和；
2. 导入后端、前端和 PostgreSQL 镜像，校验合并覆盖文件后的实际服务镜像与本次选定版本一致；
3. 将当前 PostgreSQL 导出到 `/opt/multica/backups/<时间>/database.sql`；
4. 备份当前 `.env`、旧主 Compose、已有命令记录和本次传入的覆盖文件；
5. 校验变更说明，在日志目录中原子替换 `changelog.json`，并保存日志路径和选定的镜像配置；
6. 保存新版主 Compose 和完整命令记录，再启动后端和前端；
7. 等待 `/healthz` 返回成功；密码模式且后台已开启时，执行一次性管理员初始化，再报告升级完成。

脚本更新 `/opt/multica/.env` 中的 `MULTICA_BACKEND_IMAGE`、`MULTICA_WEB_IMAGE`、`MULTICA_IMAGE_TAG`、`CHANGELOG_FILE` 和 `CHANGELOG_DIRECTORY`，保留其余设置、文件权限和 Docker 数据卷。镜像选择会持久保存，之后在部署目录直接执行 `docker compose -f docker-compose.selfhost.yml up -d --pull never` 仍会使用本次升级的版本，无需重新传入镜像环境变量。

有覆盖文件时，后续 `config`、`logs`、`up` 和下文的重建命令都必须追加原顺序的每个 `-f`。`/opt/multica/compose-command.txt` 保存本次完整、供 Bash 使用的命令前缀，可核对后复制并追加子命令；它不自动执行，也不会让下一次升级自动选择覆盖文件。下文无覆盖文件的示例不应直接用于有覆盖文件的部署。

默认日志目录为 `/opt/multica/changelog`；已配置目录会继续使用。Compose 挂载整个目录，容器内的日志路径为 `/app/data/changelog/changelog.json`。已有非空且不兼容的 `CHANGELOG_FILE` 会使升级停止，需先核对配置。

不加 `--yes` 时脚本会在执行前显示版本、镜像和备份目录并要求确认：

```bash
./offline-upgrade.sh --deployment-dir /opt/multica
```

如果服务器使用内网镜像名或需要强制指定标签，可以覆盖镜像参数：

```bash
./offline-upgrade.sh \
  --deployment-dir /opt/multica \
  --backend-image registry.intra.example.com/multica-backend \
  --web-image registry.intra.example.com/multica-web \
  --image-tag v1.0.0 \
  --yes
```

## 三、升级后检查

```bash
cd /opt/multica
docker compose -f docker-compose.selfhost.yml config --images
docker compose -f docker-compose.selfhost.yml ps
docker compose -f docker-compose.selfhost.yml logs --tail=200 backend
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/healthz
```

确认镜像列表中的后端和前端标签是本次升级版本。如果后端端口不是 `8080`，使用现有 `.env` 中配置的端口。

除标签外，按发布记录核对镜像 ID、`linux/amd64` 平台、应用版本及完整源码提交。比较升级前后的 `schema_migrations` 导出，确认原有 921 条记录和时间戳一致，新增 `934` 至 `964` 共 31 条记录，并核对相应对象。

| 迁移范围 | 验收对象 |
| --- | --- |
| `934`～`936` | `task_code_review` 审阅状态列、`task_code_review_comment` / `task_code_review_submission` 表及 2 个并发索引 |
| `937`～`939` | `agent_task_queue` 分叉与采纳列及 2 个并发索引 |
| `940`～`942` | `task_checkpoint` 表及 2 个并发索引 |
| `943`～`951` | `knowledge_folder`、`knowledge_document`、`knowledge_distillation_job` 表及 8 个并发索引 |
| `952`～`955` | `task_code_review` 多轮/远端列、`task_code_review_file.diff_scope`、`daemon_git_push_request` 表及 2 个并发索引 |
| `956`～`963` | `knowledge_folder.description`、`knowledge_document.kind` 列及 6 个并发索引（含 `gin_trgm_ops` 索引） |
| `964` | `idx_installation_daemon_binding_ws_daemon` 并发索引 |

检查全部 23 个新建并发索引的 `indisvalid` 和 `indisready` 均为 `true`。并发建索引中断后可能残留同名无效索引，先保持停写并让数据库管理员核对定义和状态，再修复并复验。

使用原认证方式验证原账号、工作空间、任务、评论、附件、通知（含置顶、延后与关注分组）、协作、交接说明、个人任务提醒及 AI 对话；验证已有草稿和偏好。完成一次沿用原覆盖文件的普通 Compose 重启，确认版本、认证配置和数据仍保留。以上检查成功后才开放普通写入和桌面更新。

在客户端打开“帮助 → 变更说明”，核对本次版本、来源和具体更新。已经打开的页面每 60 秒检查新内容，也可以点“刷新”。首次安装这项功能需要正常升级客户端；之后单独发布新说明无需重新安装或重启客户端。

需要只更新说明而不升级镜像时，先确保新包中的镜像已导入，再运行：

```bash
bash /opt/multica-upgrade/install-changelog.sh --deployment-dir /opt/multica
```

如果使用了覆盖文件，此命令也要逐项追加 `--compose-file`，尤其是覆盖了变更说明挂载目录的部署。

记录必须先通过现有内网交付方式到达服务器。不要直接编辑正在使用的 JSON，不要将单个文件以 bind mount 或 Kubernetes `subPath` 挂载。文件无效或不可读时，页面会保留最近可用内容并提示尚未同步；重新发布有效文件即可恢复。

## 四、失败处理

配置写入阶段失败时，脚本不会开始重建服务；如果 `.env` 写入失败，发布器会尝试恢复此前的变更说明，并报告恢复失败的情况。只有发布器成功后才替换主 Compose；文件替换失败时仍可能已有部分配置更新，应核对实际文件。原 `.env`、主 Compose 和数据库导出保留在备份目录。覆盖文件依传入顺序保存为 `compose-overlay-1.yml`、`compose-overlay-2.yml` 等，恢复时核对原路径和顺序。

开始重建容器后，如果启动或健康检查失败，脚本会以非零状态退出，保留已保存的新版本镜像选择和变更说明。容器、数据库迁移与配置写入不是一个原子事务，脚本不会自动回退容器或数据库。此时可能已有部分服务更新，恢复前应检查实际运行状态与迁移结果。

先查看日志和备份：

```bash
docker compose -f docker-compose.selfhost.yml logs --tail=300 backend
ls -lh /opt/multica/backups/
```

保留旧镜像和旧 Compose 文件，不要立即删除。不能只改 `MULTICA_IMAGE_TAG` 就认定完成回滚，也不能凭“up 只加了一列”认定旧版本可以继续写入。

**生产回退须恢复协调备份。** v1.0.0 的 `934` 至 `964` 逆向脚本会删除个人知识库、代码审阅评论/提交/多轮范围、检查点、分叉血缘和受控推送记录。此前 v0.9.9 的 `933`/`929` 与更早 `928`、`920`、`926`、`925`、`916`、`917`、`918`、`909`、`907` 的历史回退限制仍适用。请保留全部迁移记录和业务数据。

以下为早于 v0.9.0 的历史迁移保护，本次不会重新执行这些迁移。V0.6.5 新增的 568—570 down migration 会拒绝删除已有平台管理员初始化记录；567 的 down 仅恢复列默认值，不改写已保存的工作空间选择。此前 P1/I1 的 down migration 也会保护已使用的历史、进展、请求、通知、版本、规划时区和迭代安排。关闭功能开关不会清空这些数据。

迁移 744 的 down 只把新建协作任务开关的字段默认值改回关闭，迁移 925 的 down 不改写当前开关状态。要停止新建协作任务，应在平台管理后台关闭，不要依赖回退迁移。

迁移 745 的 down 只重建两个空的等候名单字段，不恢复已删除的数据；需要原数据时从升级前的 `database.sql` 取回。

生产环境优先向前修复。必须恢复 v0.9.9 时，按以下流程执行；任一步未通过都不能切换回旧版本：

1. 停止所有 API、副本、daemon 派发及其他写入方，保留当前失败现场和升级后的独立备份。盘点升级前备份点之后的写入，确认恢复会舍弃哪些任务、评论、文件及其他变更，并安排补录；不得把新快照或回执直接拼接进旧结构。
2. 找到第二节所述的同一时间点完整备份，校验数据库、附件/资源、配置、密钥引用和旧镜像的摘要。缺少实际业务数据库或关联文件时，先补足恢复方案。
3. 在与生产隔离、没有其他写入方的全新目标库和卷中恢复，先准备恢复所需的角色、扩展、表空间和空库。脚本生成的 `database.sql` 是普通 SQL dump，使用与原 PostgreSQL/扩展匹配的工具并让 SQL 错误立即终止；不能直接导入已经迁移的非空数据库作为“降级”。外部数据库遵循该实例已验证的完整恢复流程。
4. 恢复同一备份点的配置、覆盖文件及顺序、附件/资源、变更说明、固定部署 UUID 和必要客户端配置。沿用原认证模式、`JWT_SECRET` 和密钥，密码部署不能靠开启设备登录恢复。初始化凭据文件应与恢复后的数据库状态一致；数据库恢复到初始化前时，妥善隔离升级后产生的文件，避免意图冲突。
5. 用原始 v0.9.9 镜像在隔离环境启动，验证完整迁移账本（921 条）和旧对象、原账号登录、任务/评论/附件读取、通知与协作历史，以及普通重启。记录结果；“导入无报错”或 `/health` 成功不足以通过恢复验收。
6. 全部验证通过后，在持续停写的维护窗口切换到已验证的恢复目标，使用同一套旧版本和匹配客户端重新验收，再开放写入。保留故障现场、备份和恢复证据，不删除生产卷作为清理手段。

不要手工删表、删迁移记录或删数据卷绕过保护。并发索引迁移不能包在总事务中；失败后核对索引的 `indisvalid`、`indisready`，由同版本迁移工具按实际状态恢复，不要仅凭迁移记录或 `IF NOT EXISTS` 判断索引有效。

## 五、重要注意事项

- 现有 `JWT_SECRET` 必须保持不变，否则已有登录会话会失效。
- `POSTGRES_PASSWORD` 必须保持与现有 `.env` 一致。
- 不要执行 `docker compose down -v`。
- 附件不在 PostgreSQL dump 中；重要附件还需要单独备份 `backend_uploads` 数据卷。
- 手工投放的 skill/MCP 目录、使用中的覆盖文件也需备份；启用资源发布时同时备份整个 `managed_resources` 卷，不能只备份其中的索引或部分修订。
- 本次后端、Web、桌面端和 CLI 必须绑定同一完整源码提交及版本，避免 API、页面和守护进程不匹配。
- 内网完全无外网时，Agent 仍需要能够访问内网 LLM 网关，否则任务不会真正执行。

## 六、选择 Windows 桌面端架构

桌面端的首次部署和每次发包操作，按桌面下载服务单独交付的《桌面端内网部署与升级操作手册》执行。其中包含固定 `updates.env`、离线镜像导出脚本、产物收集发布、自动 HTTP 校验和客户端配置。服务端升级包本身不包含桌面下载服务。

桌面端安装器单独提供，不在服务端升级归档中。按客户端架构选择文件：

| 客户端架构 | 安装器文件名 | 自动更新元数据 |
| --- | --- | --- |
| Windows x86，32 位 | `multica-desktop-<版本>-windows-ia32.exe` | `latest-ia32.yml` |
| Windows x64，64 位 | `multica-desktop-<版本>-windows-x64.exe` | `latest.yml` |
| Windows ARM64 | `multica-desktop-<版本>-windows-arm64.exe` | `latest-arm64.yml` |

ia32 安装器中的桌面程序和 CLI 均为 32 位；x64 安装器用于 x86-64。Linux 服务端的 `linux/amd64` 与 Windows 客户端架构独立选择。

内网更新目录应保留原始安装器文件名、对应的 `.exe.blockmap` 和各自的元数据文件。先放入安装器及 blockmap，再替换 `latest*.yml`，不要用 ia32 的元数据覆盖 x64 的 `latest.yml`。客户端继续使用 `%USERPROFILE%\.multica\desktop.json` 中配置的 `updateUrl`。

<a id="authentication-mode"></a>

## 七、认证方式配置与迁移

### 7.1 当前支持范围

两种方式由服务端统一选择，同一部署不能同时启用。桌面端启动时读取服务端配置，显示对应的登录方式；客户端没有自由切换两种注册方式的按钮。

| 方式 | 行为 | 平台管理后台 |
| --- | --- | --- |
| 设备自动注册、登录 | 桌面端首次生成随机设备身份，服务端据此创建账号；以后复用该身份 | 不支持 |
| 用户名和密码注册、登录 | 用户注册密码账号，之后输入用户名和密码登录 | 支持，但必须另行启用并初始化管理员 |

设备身份保存在 Electron 用户数据目录的 `device-identity.json`，不是硬件序列号，也不是每次启动重新生成。升级时保留该目录；删除、损坏该文件或更换用户数据目录可能产生新账号。设备模式允许能访问 API 的客户端自行创建身份，只适用于允许这种访问方式的内网部署。

### 7.2 保存到业务服务的配置文件

以下设置写入现有部署的 `/opt/multica/.env`。修改已有同名项，缺少时再补充，不要重复添加，也不要用升级包的 `.env.example` 覆盖现有文件。桌面下载服务的 `updates.env` 和客户端的 `desktop.json` 都不能设置业务认证模式。

保留设备自动注册方式，或为新的设备模式部署配置：

```dotenv
MULTICA_AUTH_MODE=legacy
MULTICA_DEVICE_AUTH_ENABLED=true
MULTICA_CLOUD_URL=
```

设备模式不使用密码限流。`ALLOW_SIGNUP=false` 不能关闭设备自动创建账号；关闭设备入口要设置 `MULTICA_DEVICE_AUTH_ENABLED=false`。如部署另行开启了 `MULTICA_MANAGED_INSTALLATIONS_ENABLED` 或 `MULTICA_PLATFORM_ADMIN_ENABLED`，设备模式下必须关闭；受管安装要求密码模式，平台后台也不支持设备模式。

选择用户名和密码注册、登录，单个 API 进程使用：

```dotenv
ALLOW_SIGNUP=true
MULTICA_AUTH_MODE=password
MULTICA_DEVICE_AUTH_ENABLED=false
MULTICA_CLOUD_URL=
MULTICA_PASSWORD_LIMITER_MODE=single
```

`ALLOW_SIGNUP=true` 允许密码账号自行注册；改为 `false` 会关闭新账号注册，已有密码账号仍可登录。密码注册不使用邮箱白名单。密码模式不能同时开启设备自动认证，也不会退回邮箱或设备登录。

多个 API 进程或副本必须统一使用 `MULTICA_PASSWORD_LIMITER_MODE=shared`，并设置连接同一个 Redis 的 `REDIS_URL`；Redis 不可用时密码请求会被拒绝。不要用 `single` 代替多副本的共享限流。

### 7.3 旧设备账号转为密码账号

需要保留旧账号的工作空间、任务和成员关系时，使用账号绑定流程。直接在密码页面重新注册会创建另一个账号，不会自动合并旧账号的数据。

1. 先完成服务端升级并保持原认证模式，准备兼容密码登录的客户端，确认数据库备份可用。备份现有 `.env`，保持 `JWT_SECRET` 和已有固定 `MULTICA_DEPLOYMENT_ID` 不变。
2. 切换前让需要迁移的用户保留有效旧登录会话，不要退出登录或清空客户端数据。记录旧账号 UUID，便于迁移失败时恢复访问。
3. 在密码模式配置中额外设置下面两个时间。占位值必须替换成实际的 UTC RFC3339 时间，以 `Z` 结尾；`CUTOFF` 是接纳旧会话签发时间的截止点，`DEADLINE` 是绑定完成期限，必须晚于 `CUTOFF`。

```dotenv
MULTICA_PASSWORD_MIGRATION_CUTOFF=<旧会话签发截止时间，UTC RFC3339>
MULTICA_PASSWORD_MIGRATION_DEADLINE=<完成绑定的截止时间，UTC RFC3339>
```

4. 按下一节重建后端，再让用户完整退出桌面程序并重新打开，保留登录数据。只有在 `CUTOFF` 之前签发、尚未过期且符合账号状态要求的旧会话，才能在 `DEADLINE` 之前进入账号设置页面。该会话只能完成账号设置，不能继续执行业务操作。
5. 用户为原账号设置用户名和密码后，核对账号 UUID、原工作空间和任务仍然一致，并重新登录需要更新凭据的客户端或运行时。绑定会撤销旧凭据。
6. 迁移结束后将两个迁移变量同时清空，再重建后端，关闭旧会话绑定入口。两项必须同时设置或同时为空。

绑定完成后，如果桌面端可以进入原工作空间，但本机守护进程提示 `the server rejected your login token`，打开“设置 → 守护进程 → 重新连接此设备”，使用当前账号重新连接本机运行环境。该操作会刷新运行凭据并重启守护进程；若桌面登录会话也已失效，再使用刚绑定的用户名和密码登录原账号。无需重新注册账号或清空客户端数据。此恢复步骤适用于已经完成密码绑定的账号，尚未绑定的旧会话仍须按前述迁移窗口处理。

旧会话已过期、已退出登录或错过迁移期限时，由部署维护人员核实账号 UUID 后，使用服务端 `server password-recover --user USER_UUID --username USERNAME --reason "Recover legacy account access"` 恢复原账号。沿用该部署的数据库和密码模式配置；`--username` 只用于尚无密码凭据的历史账号。临时密码从受保护的标准输入读取，不写入命令参数或环境变量，用户下次登录必须改密。

已建立密码凭据或启用平台管理的部署，不得把切回 `legacy` 加设备自动登录当作常规回退。它会改变原有认证约束，也不能自动把密码账号变回原设备身份。登录故障应优先通过账号恢复或修复密码配置处理。

### 7.4 应用配置并验收

以下沿用本手册的部署目录和升级包解压目录，使用与升级脚本相同的 Compose 文件。已有额外 Compose 覆盖文件的部署，应保留原来的完整文件列表。

```bash
docker compose --project-directory /opt/multica \
  --env-file /opt/multica/.env \
  -f /opt/multica/docker-compose.selfhost.yml \
  up -d --pull never --no-deps --force-recreate backend

curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/config
```

使用实际后端端口替换 `8080`。修改 `.env` 后只执行 `docker compose restart` 不会更新容器环境变量，必须重建后端。执行命令的 Shell 中如有同名环境变量，会优先于 Compose 的 `.env`；应清理过期的临时覆盖，并以实际 `/api/config` 返回为准。

| 验收字段 | 设备模式 | 开放注册的密码模式 |
| --- | --- | --- |
| `auth_mode` | `legacy` | `password` |
| `device_auth_available` | `true` | `false` 或不返回该字段 |
| `password_auth_available` | `false` | `true` |
| `password_signup_available` | `false` | `true` |

刷新 Web 登录页，完整退出并重新打开桌面端，检查登录入口与配置一致。迁移中的客户端不要清理旧会话。用测试账号验证目标模式的注册、登录和原数据访问；`/healthz` 成功只证明服务就绪，不能代替登录验收。

源码开发环境把配置写入启动时实际读取的 `.env` 或 `.env.worktree`，然后重新启动 API。认证方式由运行中的 API 决定，不需要仅为切换配置重新打桌面安装包；已安装客户端仍须具备对应功能。

<a id="platform-administration"></a>

### 7.5 旧环境首次开启平台管理后台

**升级包不会自动开启后台或改变认证模式。** 当业务部署已经使用密码模式并开启后台时，新版升级脚本会在迁移和健康检查成功后自动初始化专用管理员。没有既有平台角色或管理员初始化历史时，创建用户名 `platform_admin`，生成本部署独立的随机初始密码，保存到业务部署目录的 `admin-initial-password.txt`。没有所有部署通用的默认密码。

已有管理员、观察者或保留的成功初始化记录时，脚本保留现状，不重置密码、不重复创建。后台入口位于 Web 的 `/admin`；新账号必须先完成强制改密，才能执行管理操作。

如果仍使用设备自动登录，先按 7.3 节安排原账号迁移，再切换密码模式；不要为了开启后台直接跳过迁移。已使用密码登录的环境保留原有认证设置，补齐缺少的管理配置即可。

#### 7.5.1 补齐服务端 ENV 配置

先备份业务部署的 `/opt/multica/.env`，修改已有同名项，缺少时再增加。以下为单个 API 进程的完整配置：

```dotenv
MULTICA_AUTH_MODE=password
MULTICA_DEVICE_AUTH_ENABLED=false
MULTICA_CLOUD_URL=
MULTICA_PASSWORD_LIMITER_MODE=single
MULTICA_PLATFORM_ADMIN_ENABLED=true
MULTICA_MANAGED_INSTALLATIONS_ENABLED=true
MULTICA_DEPLOYMENT_ID=<本部署固定的UUID>
```

多个 API 副本继续使用 `shared` 限流和同一个 `REDIS_URL`，不要照抄 `single`。保留现有 `JWT_SECRET`、数据库密码、集成密钥及账号迁移窗口设置。

| 配置 | 用途 |
| --- | --- |
| `MULTICA_PLATFORM_ADMIN_ENABLED` | 开启平台管理后台；不会提升已有普通账号权限，符合条件的离线升级会初始化专用管理员 |
| `MULTICA_MANAGED_INSTALLATIONS_ENABLED` | 开启受管终端注册与上报能力；需要兼容的桌面端和守护进程 |
| `MULTICA_DEPLOYMENT_ID` | 标识这一套部署，总览和安装查询也需要它；只开启后台开关仍可能返回 `installation_unavailable` |

**已有部署 UUID 必须沿用。** 仅当该部署从未配置过 UUID 时，在目标 Linux 服务器执行一次：

```bash
cat /proc/sys/kernel/random/uuid
```

把输出填写到 `MULTICA_DEPLOYMENT_ID`，替换上面的占位值，并随部署配置一起备份。之后升级、重启或新增副本都使用同一个值。不要复制开发机或其他部署的 UUID；也不要把开发机的管理员密码、账号 UUID 写入交付文档。

`.env` 中不需要填写管理员用户名或密码。初始化通过服务器上的部署维护命令完成，`ALLOW_SIGNUP=false` 时同样可用，无需临时开放普通注册。账号、密码哈希、平台角色和永久初始化记录保存在数据库中，初始明文密码仅写入宿主机的受限文件。

#### 7.5.2 重建后端并确认配置生效

以下命令在 Bash 中执行。若部署使用 Compose 覆盖文件，将原来的每个 `-f /实际路径/覆盖文件.yml` 按原顺序加入数组，保持与 `compose-command.txt` 一致；后面的重建、查询和初始化都使用同一数组。

```bash
cd /opt/multica
compose=(docker compose
  --project-directory /opt/multica
  --env-file /opt/multica/.env
  -f /opt/multica/docker-compose.selfhost.yml
)

"${compose[@]}" up -d --pull never --no-deps --force-recreate backend

curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/config
```

使用实际后端端口替换 `8080`。等待 `/healthz` 成功后再进行账号初始化；它尚未就绪时查看后端日志，确认迁移是否成功。只执行 `restart` 不会读取新的容器环境变量；Shell 中残留的同名 `export` 也可能覆盖 `.env`，应按 7.4 节核对。

`/api/config` 应返回：

| 字段 | 预期 |
| --- | --- |
| `auth_mode` | `password` |
| `password_auth_available` | `true` |
| `platform_admin_available` | `true` |
| `managed_installation_supported` | `true` |
| `deployment_id` | 与该部署 `.env` 中保存的 UUID 一致 |

#### 7.5.3 创建专用账号并初始化超级管理员

如果执行升级时上述配置已经生效，`offline-upgrade.sh` 会自动完成这一步。若升级后才开启后台，或初始化阶段失败后需要重试，在服务器使用同一个升级包执行：

```bash
bash /opt/multica-upgrade/initialize-platform-admin.sh \
  --deployment-dir /opt/multica
```

已有 Compose 覆盖文件时，与升级命令一样，按原顺序追加每个 `--compose-file`。脚本使用部署目录里已安装的主 Compose 和实际镜像，不重新构建或从公网拉取，也不需要宿主机安装 Node.js 或 Go。

查看非秘密回执：`initialized` 表示首次账号已创建且密码文件可用；`already_initialized` 表示永久记录已存在；`preserved_existing_admin` 表示保留原有平台管理配置。仅在回执确认初始凭据文件可用时，按提示读取该文件；账号已改密后，旧文件中的初始密码不再有效。

在运行升级脚本的同一操作系统账号下读取初始密码：

```bash
cat /opt/multica/admin-initial-password.txt
```

文件为 JSON，登录使用其中的 `username` 和 `initial_password`。文件权限为 `0600`，其他系统账号不能直接读取；不要将内容粘贴到普通日志、工单、仓库或升级包中。路径跟随 `--deployment-dir`，不是升级包解压目录。

初始化先同步密码文件，再提交账号、角色和记录。重复执行会核对原有意图，不生成另一密码；普通 API 重启也不会创建账号。初始化失败时，服务可能已升级，但脚本不会报告整次升级成功。保留回执和原文件，修复原因后重试上述维护脚本，不必重复导入镜像。

V0.6.6 修复了密码文件发布后、进程意外退出时的重试恢复。首次发布使用 Linux `renameat2(RENAME_NOREPLACE)`，要求宿主机内核（主线 Linux 3.15 起）和部署目录所在文件系统支持该操作；仅更换容器镜像不能补足宿主机能力。不支持时返回 `credentials_file_publish_failed`，应由运维调整到支持的宿主机/文件系统后重试。不会覆盖已有密码文件，也不会退回先创建硬链接再删除暂存文件的流程。

中断后留下的有效单链接、`0600` 私有文件可在重试时复用。旧版若已留下多硬链接文件并报告 `credentials_file_unsafe`，先保留现场，核对文件链接、归属、部署 UUID 和数据库初始化状态；不要自动删除链接、放宽权限或删除永久初始化记录。凭据确已丢失时，按下表中的受控恢复流程处理。

#### 7.5.4 首次改密与登录验收

使用文件中的初始密码登录 **实际 Web 地址的 `/login?next=%2Fadmin`**，按提示设置与初始密码不同的新密码。完成改密前不能访问后台或业务数据；完成后进入 `/admin`，初始密码和此前受限会话均失效。

不要填写 API 端口；从其他电脑访问时使用服务器的实际 IP 或域名，`127.0.0.1` 指向访问者自己。没有生成新账号的既有部署继续使用原来的管理员登录。

- 在浏览器开发者工具的网络面板中确认已登录请求 `/api/admin/me` 返回 `200`，`role` 为 `super_admin`。
- 确认总览和账号列表正常加载，对应 `/api/admin/overview`、`/api/admin/users` 返回 `200`。没有受管终端时数量可以为零，但不应出现数据加载失败。
- 验证初始密码已不能再次登录；妥善保存新密码。完成改密后可删除失效的初始密码文件，再次升级不会重新创建它。
- 保存本次配置变更、非秘密初始化回执和验收结果。后续升级保留数据库、`JWT_SECRET`、固定部署 UUID 和永久初始化记录；停用或撤销管理员后也不会自动重建。

| 现象 | 处理 |
| --- | --- |
| `platform_admin_available=false` 或跳过初始化 | 核对密码模式、后台开关、Compose 变量传入及实际容器是否已重建 |
| 已登录，但总览返回 `installation_unavailable` | 检查固定 `MULTICA_DEPLOYMENT_ID` 是否有效并已进入后端容器；不要重新生成已有 UUID |
| 保留已有管理员，未生成密码文件 | 使用既有管理员；观察者或历史管理员也不会被自动替换 |
| `platform_admin` 已被普通账号占用 | 不会自动提权或改密。核实账号后按 7.5.5 节显式授权，或由已有超级管理员处理 |
| 密码文件权限、内容、部署标识或意图不匹配 | 保留原文件，核对实际部署和文件归属；不要覆盖文件来强行重试 |
| `credentials_unavailable` | 已创建的待改密账号没有匹配的本地密码文件；先核对原初始化主机。确已丢失时，对回执中的账号 UUID 执行现有密码恢复流程，不会自动重置；最后一位管理员的恢复仍需 `--break-glass` |
| 首次改密被拒绝 | 新密码必须与初始密码不同；保留当前页面并重新提交符合要求的新密码 |
| 升级提示管理员初始化未完成 | 先核对服务健康和回执，修复后单独重试初始化脚本；不要删除初始化记录或重新建账号 |

#### 7.5.5 保留人工授权方式

需要明确选择已有账号作为管理员时，仍可使用原来的人工 `bootstrap`。先通过 Web 建立密码账号并完成必要改密；该命令不创建用户、不设置密码，仅在没有有效超级管理员时向指定账号授权。已有超级管理员时优先在后台授予权限。

在服务器查询刚注册账号的 UUID。下面使用随部署运行的 `postgres` 容器，只读取账号标识，不读取密码；将 SQL 中的 `platform_admin` 换成实际注册的用户名：

```bash
"${compose[@]}" exec -T postgres sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL'
BEGIN READ ONLY;
SELECT u.id, c.username, u.name
FROM "user" AS u
JOIN user_password_credential AS c ON c.user_id = u.id
WHERE c.username = 'platform_admin';
COMMIT;
SQL
```

核对结果恰好对应目标账号，再把 `USER_UUID` 替换成查询到的完整 UUID。若后端使用外部数据库，应在后端实际连接的数据库中执行上述只读查询，不要查询另一套本地数据库。

```bash
"${compose[@]}" exec -T backend /app/server platform-admin bootstrap \
  --user USER_UUID \
  --reason "Initialize deployment administration"
```

人工授权会撤销目标账号的旧凭据，之后重新输入其密码登录。首个注册用户、工作空间 owner/admin 都不会自动获得平台权限。人工授权也会保留永久初始化记录，后续自动升级不会再生成一个额外管理员。

### 7.6 每次打包升级必须核对

- [ ] 本次交付说明写明：保持原认证模式，还是计划从设备模式迁移到密码模式。
- [ ] 升级文档包含两组配置、限流选择、旧账号迁移、应用配置和验收步骤；首次开启后台时，按 7.5 节验证自动初始化、私有密码文件、首次改密和后台访问。
- [ ] 使用 `scripts/build-offline-upgrade.sh` 或 `make offline-upgrade-bundle` 打包。脚本会把本文件复制为包内的 `README.md` 和 `操作文档.md`；解包确认两份均与源文档一致，包含认证迁移及“旧环境首次开启平台管理后台”完整步骤。
- [ ] 管理配置使用目标部署已有或首次生成的固定 UUID；示例中没有开发机的真实 UUID、账号凭据或数据库密码。从 v0.9.9 普通升级仍保持原认证方式和后台开关；如需维持禁止桌面端访问外部模型，已在升级前显式设置 `MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS=false`。
- [ ] 交付说明写明：升级执行迁移 `925_collaboration_creation_enable` 后“新建协作任务”默认开放、共享 AI 执行已永久移除；部署需要关闭新建时，在升级完成后按 8.3 节关闭，并把结果写入交付记录。
- [ ] 升级包包含独立初始化脚本及其辅助文件，不包含 `admin-initial-password.txt` 或 `.admin-initial-password.*` 暂存文件；验证重复升级保留既有凭据。
- [ ] 仅发布桌面安装包时，随交付说明附上本节或对应服务端升级手册，并明确桌面升级不会自行切换认证模式。
- [ ] 记录切换前后 `/api/config`、实际登录验收和需要迁移的账号处理结果。迁移窗口使用本次部署确定的时间，不沿用过期示例。
- [ ] `MULTICA_KNOWLEDGE_CONTEXT_ENABLED` 默认 `true`；保留部署已有的显式 `false`，记录实际容器配置，分别在隔离环境验收开/关。保留知识候选、来源与交付历史，不用 down migration 清除数据或冒充版本回退。v0.9.9 → v1.0.0 新增 `934` 至 `964` 共 31 条迁移，检查个人知识库、代码审阅评论/多轮范围/受控推送、检查点与分叉表、列及全部 23 个并发索引；既有 `929`～`933`、`920`～`927`、`916`/`917`、`909`、`907` 保护继续生效。按第四节验证完整备份恢复方案。
- [ ] 最终升级包中的 `README.md` 与 `操作文档.md` 均与本文件逐字节一致；记录两份指南、镜像、内置 CLI 及外层包的哈希。服务端完成迁移检查、健康与原认证登录验收后，再升级 daemon；更早的 daemon 接新 API 可能持续返回 `knowledge_context_changed`，应升级 daemon，不能反复重试同一输入绕过拒绝。

## 八、可选功能配置

### 8.1 项目与迭代

P1 的项目概览和进展默认可用。V0.6.5 中，没有保存过设置的工作空间默认启用分拣和迭代；已有显式关闭的记录保持关闭。迁移 567 只修改新设置记录的列默认值，不改写已有选择。迭代由每个工作空间独立管理，不再需要设置服务器环境变量或为启停功能重启服务。

1. 完成版本升级后，由工作空间所有者或管理员在 Web 或桌面端进入 **设置 → 工作空间 → 迭代**。普通成员可以查看，不能修改启停和规划时区。
2. 核对页面显示的规划时区；需要修改时，通过链接进入 **设置 → 工作空间 → 常规** 保存。当前空间确实需要迭代且仍关闭时，再回到迭代设置打开 **启用迭代**。启用只对当前工作空间生效，不创建周期，也不启动任务执行。
3. 返回 **迭代** 页面，手动创建周期、安排任务并开始；用完整的结束预览验证任务去向和历史快照。
4. 需要关闭时，在同一设置页关闭开关，核对进行中迭代、计划迭代和任务的影响范围，填写原因后确认。进行中迭代结束并保留快照，计划迭代取消，任务当前迭代归属清除；任务状态、项目、负责人和正在运行的执行保持不变。再次启用不会恢复旧安排。
5. `GET /api/workspaces/{id}/iteration-capabilities` 中 `supported=true` 表示该服务实现迭代能力，`enabled` 表示当前工作空间的真实启用状态。接口仍需成员权限；健康检查不能替代实际操作验收。

**升级保留已保存的工作空间启用状态；没有设置记录时采用新版默认启用。** 过去已启用但被部署总开关隐藏的空间，升级后会恢复可用，已有通知可能继续投递。升级前应盘点依靠 `FF_ITERATIONS_I1=false` 隐藏功能的空间，升级后在工作空间设置中逐一核对；需要关闭时先确认下述历史和任务安排影响。旧 `.env` 或操作人员的 Compose 覆盖文件里残留的 `FF_ITERATIONS_I1` 不再控制迭代，可以自行移除；升级工具仍保留这些操作人员文件。旧客户端可继续使用原有接口，新客户端连接不支持迭代的旧后端时会明确提示升级。

关闭后仍可从设置中的 **查看历史** 或已有链接访问历史。若关闭请求因网络中断而结果不明，使用页面的恢复入口确认原操作，不重复创建关闭请求。

`FF_PROJECTS_P1=false` 仍只停止新项目进展入口/写入，已有进展历史和描述并发版本校验保留；旧 CLI 的无版本描述写入可能返回 428，须升级 CLI 并使用实际读到的版本号。

### 8.2 MCP 模板与资源发布

从 v0.5.5 升级后，主 Compose 默认把宿主 `${MCP_TEMPLATE_DIRECTORY:-./mcp-templates}` 只读挂到 `/app/data/mcp-templates`。不使用部署模板时可以保持空目录。自定义宿主目录用 `MCP_TEMPLATE_DIRECTORY`；容器内的 `MULTICA_MCP_TEMPLATE_DIR` 保持默认路径。`MULTICA_MCP_TEMPLATE_ALLOW_HTTP=false` 默认拒绝明文 HTTP，仅在部署确实需要时改成 `true` 并重建后端。模板本身不要保存真实凭据。详见同包的 [MCP 目录发布规范](mcp-catalog-publishing.md) 和 [内网 MCP 准备说明](mcp-intranet-setup.md)。

后台资源发布保持关闭，包内 `docker-compose.resource-publishing.yml` 仅供选择启用。已有密码模式且已初始化超级管理员、确实要启用时，将此文件保存到部署目录（已有文件先备份并核对，勿覆盖定制），然后在所有 Compose 命令中追加 `-f /opt/multica/docker-compose.resource-publishing.yml`，在以后升级时追加对应 `--compose-file`。它设置 `MULTICA_RESOURCE_PUBLISH_DIR=/app/data/resources` 并挂载专用 `managed_resources` 卷；只在 `.env` 设置目录不会创建挂载。详见同包的 [后台资源发布说明](admin-resource-publishing.zh-CN.md)。

保留现有认证时，不要为了启用资源发布直接切换旧设备账号；需要切换的部署必须先完成第七节账号迁移。首次启用平台管理按 [7.5 节](#platform-administration)完成配置、账号授权和登录验收。部署管理开关和资源发布卷都不会在普通升级中自动打开。

<a id="collaboration-gates"></a>

### 8.3 人工协作与旧执行退役

协作任务只管理人的工作交付。平台管理后台保留“新建协作任务”开关和人员交接；共享 AI 执行、资源授权、恢复及管理员重新开启入口已移除。修改旧配置不能重新启用执行。

迁移 `925_collaboration_creation_enable` 会确保新建协作任务在全新部署和版本升级后均为开放状态，同时保留共享 AI 执行的永久退役边界。需要关闭时，超级管理员在升级完成后进入 **设置 → 部署设置 → 协作** 填写原因并关闭；设备认证模式不提供平台管理后台，升级后默认开放新建。关闭创建不影响现有人工任务。

以下是早于 v0.9.0、仍有旧共享执行的部署退役步骤。v0.9.9 → v1.0.0 的迁移 `934` 至 `964` 不重新执行退役，保留共享 AI 执行关闭状态；若仍有等待退出证明的历史运行，继续按原身份收尾。需要从更早版本升级时，在同一维护窗口完成以下步骤：

1. 停止所有旧 API 和后台派发进程，确认没有其他旧版本写入同一数据库。
2. 备份并盘点等待、准备、已领取、已许可、运行中及终止未知的旧协作运行和有效授权。
3. 应用前向迁移并启动新版后端，取消尚未派发的共享工作、撤销新执行权，向在途执行请求停止。保留评论、文件、结果、作者来源及旧执行证据。
4. 区分“已请求停止”和“已证明退出”。拿到过启动许可或状态未知的运行保持容量占用；离线 daemon 重连后仅按原身份收尾。每个后代运行分别确认，不能删除本地 ledger 或清空 reservation 来视为结束。
5. 验证新客户端能完成人工交付，旧 AI 接口被拒绝，服务重启、旧配置和旧客户端均不会恢复共享执行，再交付客户端更新。

新版客户端连接旧服务器时，协作任务只读且保留草稿。后端先完成升级，再更新 Web/Desktop。旧客户端的人工请求仍按原身份恢复；旧 manual 任务及旧 manual 草稿首次提交保留原有的知识自动整理排除意图。

以下查询只检查服务器级历史状态，不能单独证明所有进程已退出。沿用 7.5.2 节的 `compose` 数组；外部数据库应查询后端实际连接的实例。

```bash
"${compose[@]}" exec -T postgres sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL'
BEGIN READ ONLY;
SELECT creation_enabled, enabled AS legacy_execution_enabled, host_execution_enabled, epoch
FROM collaboration_execution_gate
WHERE id = 1;
COMMIT;
SQL
```

在交付记录中分别列出已终止和仍无有效退出证明的运行。保留证明回收所需的服务协议和 daemon 本地证据，不增加历史运行管理页面，不清理历史业务数据。

早于退役边界的旧版本可能重新发放执行权，禁止直接带现有数据库降级。出现问题时使用保持退役边界的修复版本。普通工作空间智能体/AI小队、描述辅助和独立项目知识整理继续按各自规则验证。
