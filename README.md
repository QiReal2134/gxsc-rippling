# Rippling（西街口）

面向校园场景的全栈社区论坛系统，采用**零构建、零第三方服务端依赖**的原生 JavaScript 架构。前端使用原生 HTML / CSS / JavaScript 多页应用，后端通过统一的 `src/app.js` 同时兼容本地 Node.js（`server.mjs` + `node:sqlite`）与线上 Cloudflare Worker（`src/worker.js` + Static Assets + Cloudflare D1）。

## 核心特性

- **零构建多页前端**
  - `index.html`：首页推荐流、置顶区、板块切换、搜索、发帖与表白/投票/大事记/提问箱交互
  - `post.html`：单条帖子详情与评论区
  - `chat.html`：公共聊天室（内置公共大厅、学习互助、校园生活频道，支持增量轮询、引用回复与撤回）
  - `admin.html`：管理后台（内容审核、违禁词库管理、用户与权限管理、站点配置与日志）
  - `tokens.html`：设计令牌与基础组件预览页
- **统一后端与双运行时兼容**
  - 本地开发：`server.mjs` + `src/db/node-d1.js`（基于 Node.js 内置 `node:sqlite` 模拟 D1 API）
  - 线上部署：`src/worker.js` + Cloudflare Static Assets + Cloudflare D1
- **安全与权限体系**
  - 基于原生 `crypto` 的密码哈希与 `HttpOnly` Cookie 会话管理
  - 38 位 `BigInt` 全局权限位掩码与板块级权限控制（`src/shared/permissions.js`）
  - 三档登录墙：`none`（无墙）/ `soft`（软墙）/ `hard`（硬墙）
  - 违禁词检测引擎（`src/shared/moderation.js`）：支持 NFKC 规范化、零宽字符清理及 `block` / `review` / `replace` 三种策略
  - 速率限制、CSRF 防护、账号锁定与 IP 访问日志（`migrations/006_ip_access_log.sql`）

## 环境要求

- **Node.js `>= 22.5.0`**（推荐 Node 24 LTS，提供内置 `node:sqlite` 与原生测试运行器）
- （可选）**Cloudflare 账号**与 `wrangler` CLI，用于部署到 Cloudflare Worker + D1

## 快速开始（本地运行）

```bash
# 1. 初始化本地 SQLite 数据库并写入演示数据
npm run db:migrate

# 2. 启动本地全栈服务（默认监听 http://127.0.0.1:8788）
npm start
```

本地演示默认管理员账号：`20240001`（演示模式下也支持 `admin`）/ 密码：`admin123456`。

如使用环境变量，可参考 `.env.example` 创建 `.env`（`npm start` 会自动加载 `--env-file-if-exists=.env`）。

## 常用脚本与测试

```bash
# 语法与规范检查（JS/MJS 与 HTML 内联脚本）
npm run check

# 运行单元测试
npm run test:unit

# 运行单元测试并输出覆盖率
npm run test:coverage

# 运行全栈自动化验收测试
npm test

# 运行 CDN 校验脚本
npm run test:cdn
```

## 部署方式

### 1. Cloudflare Worker + D1

1. 在 Cloudflare Dashboard 创建名为 `rippling` 的 D1 数据库，并将 Database ID 填入 `wrangler.worker.jsonc` 的 `d1_databases[0].database_id`。
2. 执行远程数据库迁移并部署：

```bash
npx wrangler login
npx wrangler d1 migrations apply rippling --remote --config wrangler.worker.jsonc
npx wrangler deploy --config wrangler.worker.jsonc
```

3. 当 `AUTO_SEED="false"` 且数据库为空时，调用初始化接口创建站长账号：

```bash
curl -X POST https://你的域名/api/setup/initialize \
  -H "Content-Type: application/json" \
  -d '{"adminStudentId":"20260001","adminPassword":"请替换为强密码","siteName":"西街口","loginWall":"none"}'
```

### 2. Linux 服务器一键部署（Node.js + systemd）

仓库提供 `scripts/deploy-linux.sh`，支持 Debian / Ubuntu / CentOS / Rocky 一键部署与版本升级：

```bash
# 首次安装
sudo bash scripts/deploy-linux.sh setup --domain 你的域名

# 升级到最新 Release（自动备份 SQLite 并执行迁移，失败自动回滚）
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh update

# 查看状态 / 手动回滚
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh status
sudo bash /opt/gxsc-rippling/scripts/deploy-linux.sh rollback
```

## 目录结构

```text
.
├── index.html / post.html / chat.html / admin.html / tokens.html  # 原生多页前端
├── ds.css                     # 设计系统变量与基础样式
├── components/                # 前端共享组件（登录弹窗、侧边栏、头像样式等）
├── js/                        # 前端偏好同步与 Markdown 渲染
├── server.mjs                 # 本地 Node.js 服务入口
├── src/
│   ├── app.js                 # 统一 API 路由分发入口
│   ├── worker.js              # Cloudflare Worker 入口
│   ├── db/                    # 数据库适配、配置、推荐与种子数据
│   ├── middleware/            # 会话、登录墙、缓存中间件
│   ├── routes/                # system / auth / recommend / blocks / posts / chat / admin
│   └── shared/                # 加密、HTTP 工具、权限位掩码、违禁词引擎、CDN 工具
├── migrations/                # SQLite / D1 数据库迁移文件（001 ~ 006）
├── scripts/                   # 迁移、检查、全栈验收与 Linux 部署脚本
├── test/                      # 单元测试
└── docs/                      # 详细文档
```

## 相关文档

- [零基础部署向导](docs/beginner-deployment.md)
- [部署说明](docs/deploy.md)
- [产品实现原理](docs/product-implementation.md)
- [登录墙说明](docs/login-wall.md)
- [置顶机制说明](docs/pinning.md)
- [推荐流说明](docs/recommend.md)
- [UI 设计说明](docs/ui.md)
