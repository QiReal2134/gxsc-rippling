# Rippling (西街口) 零基础部署向导

本仓库采用**零构建、零第三方服务端依赖**的原生 JavaScript 架构：
- **本地运行**：Node.js `>=22.5.0`（内置 `node:sqlite`）+ `server.mjs`
- **线上部署**：Cloudflare Worker (`src/worker.js`) + Static Assets + Cloudflare D1 (`wrangler.worker.jsonc`)

## 1. 环境准备

1. **Node.js `>=22.5.0`**（推荐 Node 24 LTS，用于本地 `node:sqlite` 与全栈验收）。
2. **Cloudflare 账号**（用于部署 Worker 与 D1 数据库）。
3. **Git**（用于克隆或管理仓库）。

> 注意：不要把 `.env`、`.env.*`、`.dev.vars`、本地 `.data/` 数据库或密钥文件提交到 Git（已配置 `.gitignore` 与 `.assetsignore`）。

## 2. 本地一键启动与验收

```bash
# 1. 初始化本地 SQLite 数据库并写入演示数据
npm run db:migrate

# 2. 启动本地全栈服务（默认 http://127.0.0.1:8788）
npm start

# 3. 运行全栈自动化验收测试
npm test
```

本地演示默认管理员账号：`20240001`（演示模式下也支持 `admin`）/ 密码：`admin123456`。

## 3. 创建 Cloudflare D1 数据库

1. 登录 Cloudflare Dashboard → **Workers & Pages → D1 SQL Database → Create database**。
2. 数据库名称填写 `rippling`，创建后复制 **Database ID**。
3. 打开 [wrangler.worker.jsonc](../wrangler.worker.jsonc)，将 `d1_databases[0].database_id` 替换为你的真实 Database ID。

> 绑定名必须是 `DB`（与 `src/app.js` 读取的 `env.DB` 一致）。

## 4. 执行远程 D1 数据库迁移

```bash
npx wrangler login
npx wrangler d1 migrations apply rippling --remote --config wrangler.worker.jsonc
```

当前迁移文件位于 `migrations/`：
- `001_initial_schema.sql`：核心业务表结构
- `002_indexes.sql`：核心查询索引
- `003_audit_indexes.sql`：后台统计、板块信息流与评论复合索引
- `004_forbidden_words.sql`：违禁词库表结构与索引
- `005_chatroom.sql`：公共聊天室消息表与索引
- `006_ip_access_log.sql`：IP 访问日志表与索引

## 5. 配置环境变量并部署 Worker

在 `wrangler.worker.jsonc` 或 Cloudflare Dashboard 的 **Settings → Variables and Secrets** 中确认变量：

| 变量 | 说明 | 生产推荐值 |
| --- | --- | --- |
| `AUTO_SEED` | 是否自动写入演示账号和演示帖子 | `"false"`（生产务必关闭） |
| `TRUSTED_ORIGINS` | 额外允许的跨站 `Origin`（逗号分隔）；同源请求已自动放行 | `""`（仅在独立前端域名时填写） |

执行部署：

```bash
npx wrangler deploy --config wrangler.worker.jsonc
```

## 6. 生产首次初始化站长账号

当 `AUTO_SEED="false"` 且数据库为空时，调用一次初始化接口创建站长账号：

```bash
curl -X POST https://你的域名/api/setup/initialize \
  -H "Content-Type: application/json" \
  -d '{"adminStudentId":"20260001","adminPassword":"请替换为强密码","siteName":"西街口","loginWall":"none"}'
```

初始化完成后，打开 `https://你的域名/admin` 使用站长账号登录管理后台。

## 7. Linux 服务器一键部署与升级（Node.js + systemd）

如果你希望部署到自己的 Linux VPS（Debian / Ubuntu / CentOS / Rocky），可使用 [deploy-linux.sh](../scripts/deploy-linux.sh)：

```bash
# 1. 首次安装（自动安装 Node 24、配置 systemd 与 Nginx/Caddy，并可选交互式初始化站长）
sudo bash scripts/deploy-linux.sh setup --domain 你的域名

# 2. 非交互式一键安装并自动初始化站长
sudo bash scripts/deploy-linux.sh setup --domain 你的域名 --admin-id 20260001 --admin-password "请替换为强密码" -y

# 3. 安全升级到最新 Release（自动停服备份 SQLite、同步代码、执行迁移、健康检查，失败自动回滚）
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh update

# 4. 指定版本升级 / 查看状态 / 手动回滚
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh update --version v1.0.2
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh status
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh rollback
```
