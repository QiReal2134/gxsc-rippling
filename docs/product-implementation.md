# Rippling 产品实现原理

Rippling（三初校园墙）是一个面向校园场景的社区论坛系统。当前架构采用**零构建、零第三方服务端依赖**的原生全栈方案：前端使用原生 HTML / CSS / JavaScript 多页应用，后端通过统一的 `src/app.js` 同时兼容本地 Node.js（`server.mjs` + `node:sqlite`）与线上 Cloudflare Worker（`src/worker.js` + Static Assets + Cloudflare D1）。

## 一、整体结构

```text
浏览器
  │
  ├── 原生 HTML / CSS / JS 页面（index.html / post.html / admin.html / chat.html / tokens.html）
  │
  └── /api/* 请求
          │
          ▼
    统一 API 入口（src/app.js）
    ├── 本地运行：server.mjs（Node >=22.5.0 + node:sqlite 适配器 src/db/node-d1.js）
    └── 线上运行：src/worker.js（Cloudflare Worker + Static Assets + D1）
          │
          ├── 认证、登录墙、缓存、CSRF 与速率限制中间件
          ├── 业务路由（system / auth / recommend / blocks / posts / chat / admin）
          ├── 共享引擎（BigInt 权限、违禁词检测 src/shared/moderation.js、加密）
          └── SQLite / Cloudflare D1 数据库（migrations/001..006）
```

前端和后端托管在同一域名下，浏览器通过同源 `/api/*` 调用接口，无需额外构建步骤即可直接运行或部署。

## 二、前端如何工作

前端位于仓库根目录的 HTML 页面以及 `js/`、`components/`、`ds.css` 中，无需打包工具：

- **页面入口**：
  - `index.html`：首页推荐流、置顶内容区、板块切换、搜索、发帖与表白/投票/大事记交互。
  - `post.html`：单条帖子详情与评论区（Worker 下 `/post` 与 `/post/*` 会重写至此）。
  - `chat.html`：公共聊天室历史入口（自动无感重定向至 `index.html?nav=chat`，聊天室面板已整合至首页原地切换）。
  - `admin.html`：管理后台（Worker 下 `/admin` 会重写至此），包含内容审核、违禁词库管理、用户与权限管理、站点配置等。
  - `tokens.html`：设计令牌与基础组件预览页。
- **共享脚本与样式**：
  - `ds.css`：设计系统变量、明暗主题令牌与基础组件样式。
  - `js/prefs.js`：主题/动效偏好管理、`/api/bootstrap` 首屏状态同步及登出缓存清理。
  - `js/markdown.js`：安全的 Markdown 渲染。
  - `components/auth-modal.js`：原地登录/注册弹窗组件（`<dialog>`）。
  - `components/avatar.css`：全站统一的默认头像渲染规则（按等级 `nameColor` / 匿名 / 占位）。
  - `components/sidebar.css` 与 `components/sidebar.js`：后台可折叠侧边栏导航。

用户打开页面后，前端通过 `/api/bootstrap` 一次性获取站点配置、初始化状态、当前会话与权限位掩码，减少首屏请求次数。真正的权限与访问控制均在后端完成校验。

## 三、后端如何工作

后端统一入口为 `src/app.js`（`handleApiRequest`），挂载 `src/routes/` 下的功能模块：

- `src/routes/system.js`：`/api/health`、`/api/config`、`/api/setup/*`、`/api/bootstrap`、`/api/permissions/me`、`/api/user/*`
- `src/routes/auth.js`：`/api/auth/*`（登录、注册、登出、会话）
- `src/routes/recommend.js`：`/api/recommend`、`/api/recommend/pin`、`/api/search`
- `src/routes/blocks.js`：`/api/block*`（板块列表、详情、成员与权限）
- `src/routes/posts.js`：`/api/post*`、`/api/like`、`/api/bookmark`、`/api/vote*`、`/api/timeline*`、`/api/confession*`、`/api/question*`
- `src/routes/chat.js`：`/api/chat/rooms`、`/api/chat/messages`、`/api/chat/send`、`/api/chat/recall`（公共聊天室）
- `src/routes/admin.js`：`/api/admin/*`（站点配置、用户管理、内容审核、违禁词库 CRUD、日志与统计）

分层约定如下：

1. `src/routes/` 处理 HTTP 请求解析、参数校验、权限检查与响应封装。
2. `src/db/` 封装 D1 / SQLite 查询逻辑（如 `config.js`、`pinned.js`、`recommend.js`、`seed.js`、`node-d1.js`）。
3. `src/shared/` 提供跨模块共享逻辑（`crypto.js`、`http.js`、`moderation.js`、`permissions.js`）。

## 四、认证与会话原理

项目使用原生密码学工具（`src/shared/crypto.js`）与数据库会话表管理用户认证：

- 用户使用学号/校园账号和密码登录，密码哈希与会话令牌均在后端生成与校验。
- 登录成功后通过 `HttpOnly` Cookie 维持会话。
- 请求进入 `src/app.js` 后，先经过 `resolveSession`（`src/middleware/auth.js`）解析当前用户及其权限，再进入登录墙和业务路由。

## 五、权限系统原理

Rippling 使用 38 位 `BigInt` 权限位掩码，定义在 `src/shared/permissions.js`：

```text
第 0 位：进入站点（ENTER_SITE）
第 1 位：发帖（CREATE_POST）
第 2 位：评论（CREATE_COMMENT）
第 3 位：点赞（LIKE_CONTENT）
第 4 位：发起投票（CREATE_VOTE）
第 8 位：置顶（PIN_POST）
第 12 位：内容审核（MODERATE_POST）
第 16 位：板块管理（MANAGE_BLOCK）
第 20 位：用户管理（MANAGE_USER）
第 24 位：进入后台（ACCESS_ADMIN）
第 28 位：站点配置（MANAGE_CONFIG）
```

同时支持板块级权限（`BLOCK_PERM`：查看、发帖、管理成员、板块置顶）。用户名字颜色（`nameColor`）也由 `src/shared/permissions.js` 按等级/角色稳定计算，前后端保持一致。

## 六、登录墙与内容审核（违禁词）

1. **三档登录墙（`src/middleware/loginWall.js`）**：
   - 支持 `none`（无墙）、`soft`（软墙：游客仅可读单条帖子、评论、作者资料、单板块详情及公共聊天室房间与消息）、`hard`（硬墙：游客仅可访问白名单接口）。
   - 未初始化时自动豁免；带 10 秒进程内缓存，保存配置后立即失效。
2. **违禁词检测引擎（`src/shared/moderation.js`）**：
   - 发帖、评论、聊天室发言等写操作统一调用 `loadEnabledForbiddenWords` 与 `evaluateForbiddenWords`。
   - 对文本进行 NFKC 规范化、零宽字符清理及分隔符变形检测，支持三种策略：`block`（直接拦截）、`review`（转入人工审核 `pending`）和 `replace`（替换为 `***` 后放行）。
   - 违禁词库可在管理后台 `admin.html` 动态增删改启停。

## 七、公共聊天室模块

公共聊天室由 `chat.html` 与 `src/routes/chat.js` 实现，数据存储在 `chat_message` 表：

- 内置频道：`public`（公共大厅）、`study`（学习互助）、`life`（校园生活）。
- `GET /api/chat/rooms` 返回各频道信息及近 10 分钟活跃人数与消息数。
- `GET /api/chat/messages` 支持基于 `after`/`afterId` 的增量轮询和 `before` 的历史分页。
- 发送与撤回均受登录态、权限、写频率限制与违禁词引擎约束，支持引用回复与消息撤回。

## 八、数据库设计（SQLite / D1）

本地开发通过 `src/db/node-d1.js` 用 Node 内置 `node:sqlite` 模拟 D1 API；线上直接使用 Cloudflare D1。迁移文件位于 `migrations/`：

- `001_initial_schema.sql`：用户、会话、帖子、评论、点赞、收藏、表白墙、大事记、投票、关注、提问箱、板块、成员、通知、工单与站点配置等核心表。
- `002_indexes.sql`：核心业务查询索引。
- `003_audit_indexes.sql`：后台统计、板块信息流与评论复合索引。
- `004_forbidden_words.sql`：违禁词库表（`forbidden_word`）与索引。
- `005_chatroom.sql`：公共聊天室消息表（`chat_message`）与索引。
- `006_ip_access_log.sql`：IP 访问日志表（`ip_access_log`）与索引。

## 九、推荐流与缓存

- **推荐流（`src/db/recommend.js`）**：综合点赞、评论、关注、同板块、时间衰减、稳定随机哈希与类型基础分进行评分排序，采用快照时间戳 + 分数 + ID 游标分页，首页第一页额外合并置顶区（`src/db/pinned.js`），翻页时剔除置顶帖避免重复。
- **边缘/响应缓存（`src/middleware/cache.js` 与 `src/app.js`）**：只对安全的 `GET` 请求（如 `/api/config`、`/api/bootstrap`、`/api/recommend`）启用缓存与 ETag（`304 Not Modified`）协商，用户个性化结果按会话隔离。

## 十、运行与部署原理

- **本地开发与验收**：
  - `npm run db:migrate` 执行本地 SQLite 迁移。
  - `npm start` 启动 `server.mjs`（默认监听 `http://127.0.0.1:8788`）。
  - `npm run check` 运行 `scripts/check.mjs` 静态语法与规范检查。
  - `npm test` 运行 `scripts/verify-fullstack.mjs` 全链路接口契约与无头浏览器端到端验收。
- **线上部署**：
  - **Cloudflare Worker**：通过 `wrangler.worker.jsonc` 将 `src/worker.js`、静态资源（`ASSETS`）和 D1 数据库（绑定名 `DB`）统一部署，无需任何构建命令。
  - **Linux VPS**：可使用 `scripts/deploy-linux.sh` 部署为 Node.js + systemd + Nginx/Caddy 服务。
