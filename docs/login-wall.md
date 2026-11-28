# 登录墙（三档）

一句话：**`site_config.loginWall` 决定"没登录的人能看到什么"**，一个字段三档：

| 档位 | 值 | 没登录的人能看到 | 适合 |
| --- | --- | --- | --- |
| 无墙 | `"none"` | 跟登录后一样（推荐流、搜索、板块、帖子、聊天室都能看） | 想让人先看看再决定注册 |
| 软墙 | `"soft"` | **只能看单条帖子详情与公共聊天室只读消息**，其余全部拦截并提示登录 | 群里转发链接（点开能看那条，想刷别的再注册） |
| 硬墙 | `"hard"` | 只有登录/注册/初始化页 | 只想让本校的人用 |

默认 `hard`。老配置里没有这个字段时也按 `hard` 处理，不需要迁移。
管理面板（`admin.html`）→ 站点配置 → 访问控制，改完最多 10 秒生效（见下面缓存那条）。

## 为什么后端也要拦

**只在前端（如 `js/prefs.js`、`components/auth-modal.js`）拦截或弹出登录框是假墙。** 实测过：游客直接 `curl`

```text
游客 GET /api/recommend   200   ← 推荐流整段可读
游客 GET /api/block/list  200
游客 GET /api/search?q=   200
```

所以墙做在 `src/middleware/loginWall.js`：挂在 `resolveSession` 之后，
**默认拒绝，白名单放行**，拒了就是 `401 UNAUTHORIZED`。

## 白名单（就是全部规则）

永远放行的（没登录也要能用，否则登录弹窗和首屏状态都画不出来）：

- `/api/auth/*` —— 登录 / 注册 / 登出接口
- `/api/config` —— 站名、学号规则、主题；首屏要用
- `/api/setup/status`、`/api/setup/initialize` —— 首次初始化
- `/api/bootstrap` —— 判断"我登录了没有"
- `/api/health`、`/api/image*` —— 探活；图片是随机 key，公开不泄露内容
- `/api/permissions/me` —— 游客返回 `"0"`，没有信息量

软墙额外放行（**只放 GET**，写操作一律要登录）：

- `GET /api/post`（需带 `?id=` 单条）、`GET /api/post/comments`
- `GET /api/user/profile`（作者资料）
- `GET /api/block`（需带 `?id=` 或 `?slug=` 板块详情，帖子页要显示板块名）
- `GET /api/chat/rooms`、`GET /api/chat/messages`（公共聊天室房间列表与消息只读拉取；发送消息、撤回等写操作仍需登录）

`post.html` 打开单条帖子以及 `chat.html` 展示公共聊天室只读消息时依赖这些接口，缺少其中任意一条会导致匿名浏览时报错。

站点**未初始化**时豁免整面墙（`initialized !== true` → 当作 `none`）：
否则初始化向导还没跑完，你自己都进不去。

## 两处容易忘的地方

1. **墙的档位有 10 秒进程内缓存**。每个 API 请求都去 D1/SQLite 读一次配置太浪费，
   所以 `src/middleware/loginWall.js` 里带 `WALL_TTL_MS = 10_000` 缓存（管理面板保存配置时会调用 `invalidateLoginWallCache()` 失效当前进程/isolate 的缓存，其它 isolate 靠 TTL）。文档写在这里，就是提醒"改完不是瞬间全网生效"。
2. **登出必须清本地缓存**。`js/prefs.js` 中的 `rippling.bootstrap.v1` 存着 session + permissions，
   `rippling.feed.v1` 是首页第一页的本地缓存。
   有了墙以后这就不再是"体验问题"：同一台设备上，下一个人打开会先闪一下
   上一个登录者的状态，还能看到他刷出来的那页帖子。现在登出会清掉这些快照，
   首页缓存也与用户状态绑定，对不上就作废。

## 验收

运行全栈自动化验收脚本（覆盖三档登录墙、聊天室、搜索与端到端行为）：

```bash
npm test
# 或直接运行：
node scripts/verify-fullstack.mjs
```

不是"试一下能拦就行"，而是每一档都验：
- **无墙**：匿名把内容接口全打通（这是对照组 —— 证明墙确实关了，不是一直坏着）
- **软墙**：`GET /api/post?id=`、`GET /api/chat/rooms`、`GET /api/chat/messages` 返回 200，`/api/recommend`、`/api/search`、`/api/block/list` 逐条 401；浏览器里游客打开 `index.html` 触发登录引导，打开 `/post/<id>` 能正常渲染
- **硬墙**：`/api/post?id=` 与 `/api/chat/rooms` 也返回 401；游客访问需要登录引导并原地通过 `components/auth-modal.js` 弹窗登录
- 登出后再打开首页又被挡回登录态，且本地缓存已清空

## 一个连带影响：自动化校验使用独立测试账号

`scripts/verify-fullstack.mjs` 里的可见性断言（私密帖搜不到、匿名帖不露真名、分页不重复）
需要一个**看不到私密内容的人**当对照。开了登录墙之后游客连 `/api/search` 都是 401，
因此全栈验收脚本会自动创建普通学生测试账号与管理员账号分别验证三档墙与可见性规则。
