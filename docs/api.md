# Rippling API 参考文档

所有 `/api/*` 请求均通过 `src/app.js` 的 `handleApiRequest` 统一处理，支持 Cloudflare Worker 与 Node 24（`server.mjs`）。

## 全局中间件管线

1. **IP 限流与访问审计**（`src/shared/http.js`）：默认每 IP 每秒 `5` 次（可通过 `IP_RATE_LIMIT` 配置），超限返回 `429 RATE_LIMITED`。
2. **CSRF 来源校验**（`src/app.js`）：写请求校检 `Sec-Fetch-Site`、`Origin` / `Referer` 与当前站点或 `TRUSTED_ORIGINS` / CDN 域名是否匹配。
3. **JSON Content-Type 门禁**（`src/app.js`）：`POST` / `PUT` / `PATCH` / `DELETE` 仅允许 `application/json` 或空请求体。
4. **会话解析**（`src/middleware/auth.js`）：解析 HttpOnly Cookie `rippling_session`，校验过期时间与封禁状态。
5. **三档登录墙**（`src/middleware/loginWall.js`）：
   - `none`：游客可读全部公开接口；
   - `soft`：游客仅允许 `GET` 访问单帖、评论、用户资料、单板块详情、聊天室及白名单接口；
   - `hard`：游客仅允许访问白名单（`/api/auth/*`、`/api/image*`、`/api/config`、`/api/setup/*`、`/api/bootstrap`、`/api/health`、`/api/permissions/me`）。
6. **响应缓存与 ETag**（`src/middleware/cache.js` & `src/app.js`）：
   - 共享缓存 60s：`/api/config`、`/api/setup/status`；
   - 按用户分桶缓存 30s：`/api/recommend`、`/api/block/list`；
   - 所有 `GET`/`HEAD` `200` 响应自动附带弱 `ETag`，支持 `If-None-Match` 返回 `304`。

## 统一响应格式

除 `GET /api/bootstrap` 返回裸对象外，其余接口均遵循统一信封：

- 成功：`{ "success": true, "data": ... }`
- 失败：`{ "success": false, "error": { "code": "...", "message": "..." } }`

---

## 接口清单

### 1. 系统与初始化（`src/routes/system.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 / 缓存 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | 公开（白名单） | 全局 IP 限流 | 健康检查 |
| `GET` | `/api/setup/status` | 公开（白名单） | 共享缓存 60s | 查询是否已完成初始化 |
| `POST` | `/api/setup/initialize` | 公开（白名单）；非本机需 `SETUP_TOKEN` | 30 次/分 | 首次初始化站点配置、默认板块与站长账号 |
| `GET` | `/api/config` | 公开（白名单） | 共享缓存 60s | 获取站点配置 |
| `GET` | `/api/permissions/me` | 公开（白名单） | 无 | 获取当前用户 38 位 BigInt 权限字符串 |
| `GET` | `/api/bootstrap` | 公开（白名单） | 无 | 首屏 4 合 1 聚合接口 |

### 2. 认证与会话（`src/routes/auth.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 / 锁定 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/get-session` | 公开（白名单） | 无 | 获取当前会话 |
| `POST` | `/api/auth/login` | 公开（白名单） | IP 60 次/分 + 账号锁定 | 学号/邮箱登录并签发会话 Cookie |
| `POST` | `/api/auth/register` | 公开（白名单）；可选 `REGISTER_INVITE_CODE` | IP 30 次/分 | 注册新账号并自动登录 |
| `POST` | `/api/auth/password` | 需登录 | IP 20 次/分 + 账号锁定 | 修改密码并轮换所有会话令牌 |
| `POST` | `/api/auth/logout` | 公开（白名单） | 无 | 清除当前会话与 Cookie |

### 3. 板块（`src/routes/blocks.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 / 缓存 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/block/list` | `none` 可读；私密板块需成员或 `MANAGE_BLOCK` | 按用户缓存 30s | 板块列表及 `post_count` |
| `GET` | `/api/block` | `none`/`soft` 可读；私密板块需成员或 `MANAGE_BLOCK` | 无 | 按 `id` 或 `slug` 获取单个板块详情 |

### 4. 推荐流与置顶（`src/routes/recommend.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 / 缓存 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/recommend` | `none` 可读 | 按用户缓存 30s | 推荐流游标分页（`cursor`、`limit`、`block`） |
| `POST` | `/api/recommend/pin` | 需登录 + `PERM.PIN_POST` | 清缓存 | 置顶 `timeline` / `vote` |
| `DELETE` | `/api/recommend/pin` | 需登录 + `PERM.PIN_POST` | 清缓存 | 取消置顶（支持 Query 或 Body 传 `targetType` + `targetId`） |

### 5. 帖子、评论、互动、搜索与资料（`src/routes/posts.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/post` | `?id=` 支持 `soft`；`?saved=1`/`?mine=1` 需登录 | 无 | 获取单帖详情或列表（最多 50 条） |
| `POST` | `/api/post` | 需登录 + `PERM.CREATE_POST` | 10 次/分 | 发帖（含违禁词审核与投票） |
| `POST` | `/api/post/pin` | 需登录 + `PERM.PIN_POST` 或 `BLOCK_PERM.PIN_POST` | 30 次/分 | 切换帖子置顶（无权/不存在统一 404） |
| `GET` | `/api/post/comments` | `none`/`soft` 可读 | 无 | 分页获取评论（过滤封禁用户） |
| `POST` | `/api/post/comments` | 需登录 + `PERM.CREATE_COMMENT` | 20 次/分 | 发表评论并奖励经验 |
| `POST` | `/api/like` | 需登录 + `PERM.LIKE_CONTENT` | 60 次/分 | 切换点赞状态 |
| `POST` | `/api/bookmark` | 需登录 | 60 次/分 | 切换收藏状态 |
| `POST` | `/api/vote/cast` | 需登录 + `PERM.CREATE_VOTE` | 60 次/分 | 帖子内嵌投票 |
| `GET` | `/api/search` | `none` 可读 | 无 | 关键词与板块搜索 |
| `GET` | `/api/user/profile` | `none`/`soft` 可读 | 无 | 查询用户资料、等级与称号 |

### 6. 公共聊天室（`src/routes/chat.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/chat/rooms` | `none`/`soft` 可读 | 无 | 获取频道列表与活跃统计 |
| `GET` | `/api/chat/messages` | `none`/`soft` 可读 | 无 | 增量拉取/翻页消息 |
| `POST` | `/api/chat/messages` | 需登录 + `PERM.CREATE_COMMENT` | 20 次/分 | 发送消息（支持 `replyToId`） |
| `DELETE` | `/api/chat/messages` | 本人或 `PERM.MODERATE_POST` | 30 次/分 | 撤回/删除消息 |

### 7. 每日签到（`src/routes/checkin.js`）

| 方法 | 路径 | 权限 / 登录墙 | 限流 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/checkin/status` | 需登录 | 无 | 查询今日签到状态、连签与近 14 天记录 |
| `POST` | `/api/checkin` | 需登录 | 10 次/分 | 执行每日签到并结算 EXP 与等级 |

### 8. 后台管理（`src/routes/admin.js`）

| 方法 | 路径 | 权限要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/overview` | `ACCESS_ADMIN` | 后台 KPI、趋势、日志、IP 统计与审核队列 |
| `GET` | `/api/admin/ip-logs` | `ACCESS_ADMIN` | IP 访问与拦截明细 |
| `POST` | `/api/admin/post-status` | `ACCESS_ADMIN` + `MODERATE_POST` | 帖子审核（`approve` 通过时补发发帖 EXP） |
| `PUT` / `POST` | `/api/admin/config` | `ACCESS_ADMIN` + `MANAGE_CONFIG` | 更新站点配置 |
| `GET` | `/api/admin/forbidden-words` | `ACCESS_ADMIN` | 违禁词列表 |
| `POST` | `/api/admin/forbidden-words` | `ACCESS_ADMIN` + `MODERATE_POST` | 批量新增/覆盖违禁词 |
| `PATCH` / `PUT` | `/api/admin/forbidden-words` | `ACCESS_ADMIN` + `MODERATE_POST` | 调整违禁词状态与策略 |
| `DELETE` | `/api/admin/forbidden-words` | `ACCESS_ADMIN` + `MODERATE_POST` | 删除违禁词 |
| `POST` | `/api/admin/forbidden-words/test` | `ACCESS_ADMIN` | 测试违禁词命中 |
| `GET` | `/api/admin/users` | `ACCESS_ADMIN` + `MANAGE_USER` | 用户列表与搜索 |
| `PATCH` / `PUT` | `/api/admin/users` | `ACCESS_ADMIN` + `MANAGE_USER` | 调整称号、封禁状态、EXP 与等级 |
