# 生产环境运维文档（nameless-worksheet）

本文档记录「无名字幕组在线工作台（`nameless-worksheet`）」生产环境的架构总览、跨项目共享用户库约定、反向代理与证书维护、Cloudflare DNS / R2 CORS 管理，以及日常排查、发布与回滚流程。

> **安全提醒**：本文档及仓库内任何配置文件均**严禁**写入明文密钥、数据库密码、API Token 或 R2 Secret。生产机密统一保存在服务器的 `/srv/storage/nameless-worksheet/.env`（权限 `600`）以及本地安全的 CLI 配置中。

---

## 1. 生产环境总览

| 项目 | 配置 |
| --- | --- |
| 公网域名 | `https://worksheet.nameless.moe`（原临时域名 `worksheet.45.207.215.102.sslip.io` 已切换） |
| 宿主机 | `bot-hk`（`45.207.215.102`） |
| 部署目录 | `/srv/storage/nameless-worksheet` |
| 环境变量文件 | `/srv/storage/nameless-worksheet/.env`（权限 `600`，参考 `deploy/.env.example`） |
| 应用监听端口 | `172.19.0.1:18610 -> 3000`（仅绑定 Docker 网桥网关，由 Caddy 反向代理对外提供 HTTPS） |
| 容器镜像 | `ghcr.io/1zero224/nameless-worksheet:<tag>` |
| 数据库 | PostgreSQL 18，容器名 `nameless-worksheet-db-1`，数据卷 `./pgdata:/var/lib/postgresql` |
| Docker 网络 | `nameless-worksheet_default` |
| 反向代理 | 复用 `gotify-caddy`，配置文件 `/opt/gotify/Caddyfile` |
| 对象存储 | Cloudflare R2，桶名 `nameless-worksheet` |

---

## 2. 共享用户库重要约定（与 `nameless-interline` 联动）

本项目的 PostgreSQL 18（容器 `nameless-worksheet-db-1`，网络 `nameless-worksheet_default`）不仅服务于 `nameless-worksheet`，还被 **`nameless-interline`（`https://interline.nameless.moe`）共享作为唯一用户源**。

### 2.1 被共享的核心表与字段

`nameless-interline` 通过内部 Docker 网络直连本库，直接读写以下三张表：

1. **`public.users`**
   - 读取：`id`（UUID）、`login_name`、`display_name`、`password_hash`、`claimed_at`、`created_at`
   - 写入：`display_name`、`password_hash`、`updated_at`（在 `nameless-interline` 修改昵称或密码时同步更新本表）
   - 有效账号判定条件：`login_name IS NOT NULL AND password_hash IS NOT NULL AND claimed_at IS NOT NULL`
2. **`public.memberships`**
   - 读取：`user_id`、`role`（通过 `EXISTS (SELECT 1 FROM public.memberships WHERE user_id = u.id AND role = 'admin')` 判定管理员身份）
3. **`public.sessions`**
   - 删除：`DELETE FROM public.sessions WHERE user_id = $1::uuid`（用户在 `nameless-interline` 修改密码时，会同步吊销本库中的既有会话）

### 2.2 密码哈希算法约定

两套系统共享密码校验与更新逻辑，当前统一采用 **Argon2id**（`@node-rs/argon2`）：

- `algorithm = 2`（Argon2id）
- `memoryCost = 19456`
- `timeCost = 2`
- `parallelism = 1`

### 2.3 变更联动红线

后续如需对以下任意一项进行变更，**必须先同步评估并更新 `nameless-interline` 的 `apps/server/src/auth/shared-pg.ts`（以及必要的部署连接配置）**：

- `public.users`、`public.memberships`、`public.sessions` 三张表的核心字段名、类型、约束或软删除/认领语义
- 密码哈希算法或 Argon2 参数
- PostgreSQL 容器名（`nameless-worksheet-db-1`）或 Docker Compose 网络名（`nameless-worksheet_default`）
- 数据库用户名、库名或连接凭据（需同步更新 `nameless-interline` 的 `SHARED_AUTH_DATABASE_URL`）

---

## 3. 反向代理与证书（Caddy）

生产环境复用宿主机已有的 `gotify-caddy` 容器，统一管理反代与 Let's Encrypt 自动证书。站点片段模板见 [`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet)。

### 3.1 修改 `/opt/gotify/Caddyfile` 的关键要求

> **重要：严禁改变文件 inode！**
> `/opt/gotify/Caddyfile` 以单文件 bind mount 挂载进入 `gotify-caddy` 容器。若通过 `mv` 替换、覆盖重建等方式导致宿主机文件 inode 变化，容器内将无法看到最新配置。

- 必须使用**原地编辑 / 原地追加**（如 `vim` / `nano` / 原地重定向 `cat <<'EOF' >> /opt/gotify/Caddyfile`）。
- 编辑前后可用 `stat -c '%i %n' /opt/gotify/Caddyfile` 核对 inode 未发生变化。

### 3.2 校验与热重载

修改配置后，在 `bot-hk` 上执行校验并热重载（不中断现有连接）：

```bash
# 校验配置语法
docker exec gotify-caddy caddy validate --config /etc/caddy/Caddyfile

# 热重载配置
docker exec gotify-caddy caddy reload --config /etc/caddy/Caddyfile
```

### 3.3 证书签发与续期

- Caddy 会自动向 Let's Encrypt 申请并续期 `worksheet.nameless.moe` 的 TLS 证书，无需手动维护 cron。
- 自动签发与续期依赖 DNS 为 **DNS Only（灰云）** 且宿主机 `80`/`443` 端口对公网可达。
- 如遇证书异常，可检查 `docker logs --tail=100 gotify-caddy`。

---

## 4. Cloudflare DNS 与 R2 CORS 运维

### 4.1 DNS 配置

- 域名：`worksheet.nameless.moe`
- 记录类型：`A`
- 目标地址：`45.207.215.102`
- 代理状态：**DNS Only（灰云）**（禁止开启橙云代理，避免影响 Caddy 证书校验、SSE 实时连接和大文件上传链路）

### 4.2 R2 CORS 配置

- R2 桶名：`nameless-worksheet`
- 生产允许源：`https://worksheet.nameless.moe`
- 模板文件：[`deploy/r2-cors.example.json`](../deploy/r2-cors.example.json)（当前保留了原 `https://worksheet.45.207.215.102.sslip.io` 作为过渡双源示例；确认旧域名彻底下线后，可仅保留 `https://worksheet.nameless.moe`）。

### 4.3 使用 `cf --mode nameless` 管理

日常通过 Cloudflare 官方 `cf` CLI，配合双项目（`nameless-worksheet` / `nameless-interline`）专用的最小权限 API Token Profile **`nameless-ops`**（对应 `--mode nameless`）执行 DNS 与 R2 CORS 管理，避免使用高权限全局凭据。

常用操作示例（执行前确认本地已配置 `nameless` 模式对应的 `nameless-ops` Token，切勿将 Token 写入脚本或仓库）：

```bash
# 1. 确认当前 profile / 账号状态
cf --mode nameless whoami

# 2. 查询 nameless.moe 区域下的 worksheet DNS 记录
cf --mode nameless dns records list --zone-id <ZONE_ID> --name worksheet.nameless.moe

# 3. 更新 DNS A 记录（保持 --proxied=false 灰云）
cf --mode nameless dns records edit <RECORD_ID> \
  --zone-id <ZONE_ID> \
  --type A \
  --name worksheet.nameless.moe \
  --content 45.207.215.102 \
  --proxied=false

# 4. 查看 R2 桶当前 CORS 策略
cf --mode nameless r2 bucket cors get nameless-worksheet --account-id <ACCOUNT_ID>

# 5. 应用新的 R2 CORS 策略（先核对 JSON 中的 AllowedOrigins）
cf --mode nameless r2 bucket cors set nameless-worksheet \
  --account-id <ACCOUNT_ID> \
  --file deploy/r2-cors.example.json
```

> 注：若 `cf` CLI 子命令参数随版本微调，可通过 `cf --mode nameless <子命令> --help` 或 `cf cli search` 核对精确参数名。

---

## 5. 日常排查、发布与回滚

### 5.1 健康检查

```bash
# 宿主机内网健康检查（与 deploy.sh 一致）
curl -fsS http://172.19.0.1:18610/api/health

# 公网 HTTPS 健康检查
curl -fsS https://worksheet.nameless.moe/api/health

# PostgreSQL 就绪检查
docker exec nameless-worksheet-db-1 pg_isready -U worksheet -d nameless_worksheet
```

### 5.2 日志与容器状态

在 `bot-hk` 上执行：

```bash
cd /srv/storage/nameless-worksheet

# 查看服务运行状态与健康状态
docker compose ps

# 查看应用日志
docker compose logs -f --tail=200 app

# 查看数据库日志
docker compose logs -f --tail=100 db

# 查看 Caddy 反代与证书日志
docker logs --tail=100 gotify-caddy
```

### 5.3 发布流程（`deploy/deploy.sh`）

在本地仓库根目录执行：

```bash
./deploy/deploy.sh <镜像标签>
```

脚本默认连接 `root@45.207.215.102`（可通过 `SSH_HOST`、`SSH_KEY` 环境变量覆盖），会自动完成以下步骤：

1. 校验服务器 `/srv/storage/nameless-worksheet` 与 `.env` 存在，并同步本地 `deploy/compose.yaml`。
2. 检查系统盘 `/` 剩余空间（要求 `>= 2 GB`）。
3. 更新 `.env` 中的 `APP_IMAGE_TAG`，拉取 `ghcr.io/1zero224/nameless-worksheet:<tag>`。
4. 启动 `db`，执行数据库迁移 `docker compose run --rm -T app node dist/cli.js migrate`。
5. 启动 `app` 并轮询 `http://172.19.0.1:18610/api/health`（最多 60 秒）。
6. 健康检查通过后清理本地多余旧镜像（保留最近 3 个）。

### 5.4 回滚流程

- **自动回滚**：使用 `./deploy/deploy.sh` 发布时，若健康检查未通过，脚本会自动将 `.env` 中的 `APP_IMAGE_TAG` 恢复为发布前的 `OLD_TAG` 并重启 `app`。
- **手动回滚（推荐）**：直接指定上一个稳定标签重新执行：
  ```bash
  ./deploy/deploy.sh <上一个稳定镜像标签>
  ```
- **服务器原地回滚**：若仅需紧急回退容器版本，可在 `/srv/storage/nameless-worksheet` 修改 `.env` 的 `APP_IMAGE_TAG` 后执行：
  ```bash
  cd /srv/storage/nameless-worksheet
  docker compose up -d app
  ```
- **迁移注意**：如果新版本包含破坏性/不可逆的数据库结构变更，仅回退应用镜像无法还原 Schema，需结合数据库备份进行恢复。

### 5.5 数据库备份提醒

`nameless-worksheet-db-1` 同时承载本项目业务数据与 `nameless-interline` 的共享用户数据，**在执行重大版本升级、数据库迁移、字段变更或宿主机维护前，务必先做逻辑备份**：

```bash
# 在 bot-hk 上执行自定义格式逻辑备份（不暴露密码到命令行参数）
mkdir -p /srv/storage/backups/nameless-worksheet
BACKUP_FILE="/srv/storage/backups/nameless-worksheet/nameless_worksheet_$(date +%Y%m%d_%H%M%S).dump"
docker exec nameless-worksheet-db-1 pg_dump -U worksheet -Fc nameless_worksheet > "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"
```

建议定期将备份文件同步至异地存储，并定期抽检 `pg_restore --list "$BACKUP_FILE"` 验证备份可用性。
