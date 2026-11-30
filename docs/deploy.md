# Rippling 部署指南

> 本文档说明如何将当前版本的 Rippling 部署到 **Cloudflare Worker + D1** 或 **本地 / Linux Node.js 环境**。

本仓库采用**零构建、零第三方服务端依赖**架构，无需运行任何前端打包命令：

- **静态前端**：根目录 `index.html`、`post.html`、`admin.html`、`chat.html`、`tokens.html`、`ds.css` 及 `js/`、`components/`
- **统一后端**：`src/app.js`
- **Cloudflare Worker 线上入口**：`src/worker.js` + `wrangler.worker.jsonc` + Cloudflare D1
- **Node.js 本地 / VPS 入口**：`server.mjs`（Node `>=22.5.0` 内置 `node:sqlite`）

---

## 一、本地启动与验证

### 1. 环境要求

- **Node.js `>=22.5.0`**（推荐 Node 24 LTS，提供稳定的内置 `node:sqlite`）

### 2. 初始化与启动

```bash
# 1. 执行本地 SQLite 迁移（自动创建 .data/ 目录并执行 migrations/001..009）
npm run db:migrate

# 2. 启动本地全栈服务（默认 http://127.0.0.1:8788）
npm start

# 3. 静态语法与规范检查
npm run check

# 4. 运行全栈自动化验收（接口契约 + 无头浏览器端到端）
npm test
```

本地演示模式下默认管理员账号为 `20240001`（密码 `admin123456`）。

---

## 二、部署到 Cloudflare Worker + D1

### 1. 创建 Cloudflare D1 数据库

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com) → **Workers & Pages → D1 SQL Database → Create database**。
2. 数据库名称填写 `rippling`，创建后复制 **Database ID**。
3. 打开仓库根目录的 [wrangler.worker.jsonc](../wrangler.worker.jsonc)，将 `d1_databases[0].database_id` 替换为你的真实 Database ID：

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "rippling",
    "database_id": "替换为你的真实-database-id",
    "migrations_dir": "migrations"
  }
]
```

> 绑定名（`binding`）必须保持为 `DB`，与 `src/app.js` 读取的 `env.DB` 一致。

### 2. 执行远程 D1 数据库迁移

`migrations/*.sql` 使用 **MySQL 方言**书写（本地 Node 运行时会在内存中转译）。`wrangler d1 migrations apply` 不做任何方言转译，因此必须使用由脚本生成的 **SQLite 方言**副本 `migrations/sqlite/`（`wrangler.worker.jsonc` 的 `migrations_dir` 已指向该目录）。

源迁移文件：

- `001_initial_schema.sql`：核心业务表（用户、会话、帖子、评论、板块、投票、大事记、表白墙、提问箱、站点配置等）
- `002_indexes.sql`：核心业务查询索引
- `003_audit_indexes.sql`：后台统计、板块信息流与评论复合索引
- `004_forbidden_words.sql`：违禁词库表（`forbidden_word`）与索引
- `005_chatroom.sql`：公共聊天室消息表（`chat_message`）与索引
- `006_ip_access_log.sql`：IP 访问日志表（`ip_access_log`）与索引
- `007_level_title_checkin.sql`：等级经验、特殊称号与每日签到表（`user_checkin`）
- `008_checkin_quote_luck.sql`：每日签到幸运值与每日一言字段扩展
- `009_remove_event_rename_discussion.sql`：版块收敛与存量帖子外键安全迁移
- `010_auth_lockout.sql`：登录失败锁定表（`auth_lockout`）与索引
- `011_extra_indexes.sql`：点赞、关注、收藏补充索引

在仓库根目录执行（**每次修改 `migrations/*.sql` 后都要重新生成**，`npm run check` 会校验两者是否同步）：

```bash
npm run db:gen-sqlite          # 生成 migrations/sqlite/*.sql（SQLite / D1 方言）
npx wrangler login
npx wrangler d1 migrations apply rippling --remote --config wrangler.worker.jsonc
```

### 3. 配置环境变量与部署

检查 `wrangler.worker.jsonc` 中的 `vars`（或在 Cloudflare Dashboard → Worker → **Settings → Variables and Secrets** 中配置）：

| 变量名 | 说明 | 生产推荐值 |
| --- | --- | --- |
| `AUTO_SEED` | 是否自动写入演示账号与演示帖子 | `"false"`（生产环境务必关闭） |
| `TRUSTED_ORIGINS` | 额外允许的跨站 `Origin`（逗号分隔）；同源请求已自动放行 | `""`（仅独立前端域名时填写） |

直接部署 Worker 与 Static Assets（无需构建步骤）：

```bash
npx wrangler deploy --config wrangler.worker.jsonc
```

> `wrangler.worker.jsonc` 中的 `assets.run_worker_first` 已配置 `/admin`、`/tokens`、`/chat`、`/post`、`/post/*` 与 `/api/*` 路由，Worker 入口 `src/worker.js` 会自动完成静态页面重写、安全响应头注入及 API 分发。

### 4. 首次初始化站长账号

当 `AUTO_SEED="false"` 且数据库为空时，调用一次初始化接口创建站长账号。生产模式必须携带 `SETUP_TOKEN`（在 Worker → **Settings → Variables and Secrets** 中配置，值为随机字符串，例如 `openssl rand -hex 24` 的输出）：

```bash
# 未配置 SETUP_TOKEN 时，生产模式的初始化接口会固定返回 403 SETUP_TOKEN_REQUIRED
curl -X POST https://你的域名/api/setup/initialize \
  -H "Content-Type: application/json" \
  -H "x-setup-token: 你的_SETUP_TOKEN" \
  -d '{"adminStudentId":"20260001","adminPassword":"请替换为强密码","siteName":"三初校园墙","loginWall":"hard"}'
```

> 若服务启动后无法初始化，先访问 `GET /api/setup/status` 查看 `setupTokenConfigured` 字段：为 `false` 说明 Worker 环境变量里缺少 `SETUP_TOKEN`。

初始化完成后：
- 访问 `https://你的域名/` 浏览社区；
- 访问 `https://你的域名/chat` 使用公共聊天室；
- 访问 `https://你的域名/admin` 登录管理后台配置站点参数、审核内容与管理违禁词库。

---

## 三、部署到 Linux VPS（Node.js + systemd）

仓库提供了 [scripts/deploy-linux.sh](../scripts/deploy-linux.sh) 用于在 Debian / Ubuntu / CentOS / Rocky 上部署：

```bash
# 首次安装（自动配置 Node 24、systemd、Nginx/Caddy 与初始化）
sudo bash scripts/deploy-linux.sh setup --domain 你的域名 --admin-id 20260001 --admin-password "请替换为强密码" -y

# 日常升级（自动备份 SQLite、同步代码、执行迁移、健康检查，失败自动回滚）
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh update

# 查看状态 / 手动回滚
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh status
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh rollback

# 一键配置 / 切换 CDN（支持 cloudflare / aliyun / tencent / edgeone / qiniu / custom / none）
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh cdn --provider cloudflare
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh cdn --provider aliyun --cdn-domain cdn.example.com
```

### CDN 便捷配置说明

已内置 `src/shared/cdn.js` 统一处理 CDN 真实 IP 提取、Host 白名单、CSRF 来源放行、CSP 策略与 `CDN-Cache-Control` 缓存头，无需逐项手改 `TRUST_PROXY` / `TRUST_CF_PROXY` / `TRUSTED_ORIGINS` / `ALLOWED_HOSTS`：

| 环境变量 | 说明 | 示例 |
| --- | --- | --- |
| `CDN_PROVIDER` | CDN 服务商预设：`none` / `cloudflare` / `aliyun` / `tencent` / `edgeone` / `qiniu` / `custom` | `aliyun` |
| `CDN_DOMAIN` | CDN 加速域名或 Origin（多个用逗号分隔），自动放行 Host、CSRF 与 CSP | `cdn.example.com` |
| `CDN_IP_HEADER` | 可选，覆盖预设的真实客户端 IP 请求头 | `x-real-ip` |
| `CDN_STATIC_TTL` | 可选，静态资源（css/js/svg/png）缓存秒数（默认 `300`） | `3600` |

> Linux 节点也可直接运行 `sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh cdn` 进入交互式选择，或参考根目录 `.env.example`。

---

## 四、升级与日常维护注意事项

1. **数据库结构变更不会自动执行**：每次拉取新代码若包含新的 `migrations/*.sql`，务必先执行迁移再上线：
   - Worker：`npx wrangler d1 migrations apply rippling --remote --config wrangler.worker.jsonc`
   - 本地 / Node：`npm run db:migrate`
2. **站点配置保存在数据库中**：初始化完成后，站名、主题、登录墙档位（`none` / `soft` / `hard`）、推荐流权重等均存储在 `site_config` 表中，在管理后台 `admin.html` 修改后即可生效，无需重新部署代码。
3. **敏感文件勿提交**：`.env`、`.env.*`、`.dev.vars`、`.data/` 等本地配置与数据库文件已被 `.gitignore` 和 `.assetsignore` 排除，切勿手动提交到仓库。
