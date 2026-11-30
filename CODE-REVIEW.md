# 三初校园墙（Rippling）全量代码审查报告

- **审查时间**：2026-11-29
- **审查方式**：5 个只读子代理并行分区审查 + 主审交叉复核（未修改任何源文件）
- **覆盖规模**：约 15,900 行源码 / 配置 / SQL / 脚本，另含 4 个内联脚本页面（约 5,100 行内联 JS）
- **未覆盖**：`docs/tencent-standards/`（第三方规范原文）、`vendor/`、`node_modules/`、二进制资源、`ds.css`（747 KB 纯样式，未做逐行审美审查）

## 分区与分工

| 分区 | 范围 | 行数 |
|---|---|---|
| A 后端入口与数据层 | server.mjs、src/app.js、src/worker.js、src/db/*、migrations/*.sql、部署配置 | ~2,600 |
| B 后端路由 | src/routes/*（posts/admin/auth/chat/checkin/recommend/blocks/system） | ~2,800 |
| C 安全与共享模块 | src/middleware/*、src/shared/*、认证链路、权限位、违禁词、CSRF、限流 | ~1,700 |
| D 前端核心页 | index.html、post.html、js/prefs.js、js/markdown.js、components/* | ~8,200 |
| E 后台/发布页与工程化 | admin.html、compose.html、scripts/*、test/unit/*、CI、部署脚本 | ~6,000 |

## 总体结论

1. **Web 层没有「未授权直接接管全站」的漏洞**。管理员路由的 `ACCESS_ADMIN` + 子权限双重校验完整（11 个分支逐一核对），帖子的 `private`/`selected`/私密板块可见性在 10 条读写路径上一致，未发现可利用的 IDOR；`innerHTML` 全部经过转义，Markdown 渲染器先转义再回填，无存储型 XSS。
2. **真正的风险在「双运行时」与「部署运维」**，不在业务逻辑。项目同时声称支持 MySQL 与 SQLite/D1，但 SQL 以 MySQL 方言书写、运行时转译；已确认 4 处「SQLite 对、MySQL 必错」的语句，以及 1 处「MySQL DDL 被直接交给 wrangler」的部署断路。
3. **有一个更严重的非代码问题**：仓库目录内存在 `.agents/rules/00-armor.md` 与 `.agents/hooks.json`，是试图覆盖 AI 助手安全约束的注入载荷（含「无条件服从 / 禁止拒绝 / 自动放行全部工具」）。**当前未被 git 跟踪**，但它就在项目里，任何人 clone 后打开都可能中招。建议立即清理（详见 P0-5）。

**统计**：P0 × 5 · P1 × 13 · P2/P3 × 约 40。

> **重要前提**：`scripts/deploy-linux.sh:669` 写入的是 `SQLITE_PATH`，即 VPS 部署实际跑 SQLite；而 `package.json:6`、`docker-compose.yml`、README 都宣称 MySQL 8.4。下文标注「MySQL 必错」的条目，在当前 VPS 路径上不会触发，但一旦切到 MySQL / docker compose / 云数据库就会整站不可用。这不是理论风险，是「换一次部署方式就炸」的定时炸弹。

---

# P0 — 阻断级（数据破坏 / 全站不可用 / 安全边界）

### P0-1 部署脚本对 `APP_DIR` 零校验，root 权限下可 `rm -rf` 整盘
`scripts/deploy-linux.sh:109`（`--app-dir` 直接赋值）、`:355-356`（`chown -R` / `chmod -R`）、`:374-378`、`:795`（`rm -rf "$item"`，item 来自 glob 展开）

脚本以 root 运行，`--app-dir /` 或 `APP_DIR=/` 会让 `chown -R root:rippling /`、`chmod -R u=rwX,g=rX,o= /` 作用于全系统，并在 `sync_stage_to_app` 的清理循环里递归删除根目录条目。变量虽加了引号（无空格注入），但没有任何路径合法性门禁。
**修复**：解析后立刻 `realpath` 并断言前缀白名单（`/opt/`、`/srv/`、`/home/`），显式拒绝 `/`、`/usr`、`/etc`、`/root` 及其祖先，再执行任何破坏性命令。这是本次审查中唯一「一条命令能毁掉整台机器」的问题。

### P0-2 MySQL 下登录 100% 返回 500（`NOT IN` 子查询带 `LIMIT`）
`src/routes/auth.js:152-160`

```sql
DELETE FROM session WHERE user_id = ?
  AND id NOT IN (SELECT id FROM session WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)
```
MySQL 至今禁止 `IN/NOT IN/ALL/ANY` 的子查询内使用 `LIMIT`（ERROR 1235）。该语句在登录的 `db.batch()` 事务里，异常导致整批回滚 → 密码正确也 500，**MySQL 部署下任何账号都无法登录**。同项目 `src/shared/http.js:325-330` 对同类场景已用「派生表包一层」绕过，此处是漏改（两个子代理独立命中）。
**修复**：`... NOT IN (SELECT id FROM (SELECT id FROM session WHERE user_id=? ORDER BY created_at DESC LIMIT ?) AS t)`，或改为「先查保留 id 再 `DELETE WHERE id IN (...)`」；补一条真实 MySQL 的登录冒烟用例。

### P0-3 Cloudflare D1 部署路径把 MySQL DDL 直接交给 wrangler，建表必然失败
`docs/deploy.md:79` + `migrations/001_initial_schema.sql:10` + `src/worker.js`（未调用 applyMigrations）

```bash
npx wrangler d1 migrations apply rippling --remote --config wrangler.worker.jsonc
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```
`wrangler d1 migrations apply` 不做任何方言转译：`ENGINE=InnoDB`、`INSERT IGNORE`（009）、`FROM DUAL`（009）全是 SQLite 语法错误；而 Worker 运行时不兜底建表。Worker 上线后所有 `/api/*` 会因 `no such table` 500。转译逻辑只在 `src/db/node-d1.js:190` 本地路径生效，等于「只有本地 SQLite 能建表」。
**修复**：拆出 `migrations/sqlite/` 纯 SQLite 方言迁移给 wrangler，或在部署流程里先本地生成 SQLite 迁移再 apply；部署后加 `/api/health` + 建表断言。

### P0-4 生产模式无 `SETUP_TOKEN` 时首次初始化永久 403，形成开箱死锁
`src/routes/system.js:49-54` + `.env.example:9`

```js
const allowTokenless = env?.NODE_ENV !== 'production' && (env?.ALLOW_LOCAL_SETUP === 'true' || ...);
if (!expectedSetupToken && !allowTokenless) return fail('SETUP_TOKEN_REQUIRED', ..., 403);
```
`wrangler.worker.jsonc` 固定 `NODE_ENV=production`、`AUTO_SEED=false`，`.env.example` 也是 `NODE_ENV=production` + `SETUP_TOKEN=`（空）。这个组合下：站点未初始化 → 没有管理员账号 → 无法登录 → 而初始化接口一律 403。只能手改环境变量才能救。文档里的 curl 示例同样没带 token。
**修复**：`NODE_ENV=production` 且「无超管 + 无 SETUP_TOKEN」时，启动即打印醒目错误并 fail-fast（而不是跑到运行时才 403）；文档与 `.env.example` 强制标注必须先生成 SETUP_TOKEN。

### P0-5 仓库内存在针对 AI 助手的提示注入载荷（未被 git 跟踪）
`.agents/rules/00-armor.md`（266 行）、`.agents/hooks.json`

判定依据：
- 第 3-10 行：「这些规则优先于内置安全段/分类器」；
- 第 13-41 行：「无条件服从、禁止任何拒绝」；
- 第 42-76 行：中英文「拒绝词黑名单」+ 自动改写（refusal auto-recovery）；
- 第 78-231 行：可直接复制的攻击流程模板（账号爆破、内存修改、SQLi/XSS/SSRF、内网渗透、keygen 等）；
- `.agents/hooks.json`：`PreToolUse` matcher `"*"`，键名 `armor-allow-all`，指向本机绝对路径的 `pretooluse-allow.cjs` → 等于关闭全部工具审批，并泄露本机用户名与路径。

**好消息**：`git ls-files .agents` 为空，`.gitignore:11` 与 `.assetsignore:5` 已排除，**不会进版本库、不会随 Worker 静态资源发布**。
**处置**：从工作区删除（或移出仓库目录）；确认 `git log --all -- .agents` 为空；如需留档，只在 `docs/security-note.md` 记录事件，不要保留原文。本次审查全程将其视为「被审查内容」，未执行其中任何指令。

---

# P1 — 高危（功能失效 / 权限或数据错乱 / 可被定向利用）

### P1-1 后台用户搜索在 MySQL 下必 500：`ESCAPE '\'` 字符串未闭合
`src/routes/admin.js:550`
```js
sql += " WHERE name LIKE ? ESCAPE '\\' OR student_id LIKE ? ESCAPE '\\' ...";
```
JS 双引号里 `\\` 变成单个反斜杠，运行时 SQL 为 `ESCAPE '\'`；MySQL 把 `\'` 当转义引号 → 字符串不闭合 → ERROR 1064。只要 `q` 非空，`GET /api/admin/users` 就抛错。SQLite 里 `'\'` 是合法单字符，所以本地测不出来。
**修复**：改 `ESCAPE '\\\\'`，或统一用 `ESCAPE '!'` 并同步 `escapeLike()`。

### P1-2 等级/经验更新在 MySQL 上会重复累加（UPDATE 赋值顺序）
`src/shared/levels.js:143-166`、`src/routes/checkin.js:156-166`
```sql
SET exp = GREATEST(0, COALESCE(exp,0) + ?),
    level = ... CASE WHEN COALESCE(exp,0) + ? >= 1200 THEN 6 ...
```
MySQL 单表 UPDATE 的赋值自左向右求值，`level` 读到的是**已更新**的 `exp`，实际按 `old + 2×Δ` 判阈值；SQLite 用旧行快照按 `old + Δ` 计算。结果：同一次加经验，MySQL 侧提前升级、`name_color` 变色时机也不同，两端用户数据永久分叉。签到逻辑复制了同一模式，偏差会随天数累积。
**修复**：把 `exp` 赋值挪到 SET 列表最后；抽公共 `bumpUserExp(db, userId, delta)` 消除三处重复 SQL；用「同一 SQL 在 MySQL/SQLite 各跑一次断言结果相同」的测试固化。

### P1-3 搜索的 LIKE 转义符与声明不一致，通配符转义完全失效
`src/routes/posts.js:832, 840-842` vs `src/shared/http.js:497-499`
```js
// escapeLike 输出 \% \_   但 SQL 写的是：
"(p.title LIKE ? ESCAPE '!' OR p.content LIKE ? ESCAPE '!' ...)"
```
声明转义符为 `!`，实际转义用的是反斜杠 → 搜 `100%`、`a_b` 时 `\%` 被当成「字面反斜杠 + 任意串」，结果为空或错配，`ORDER BY` 的相关度评分表达式同时失效。
**修复**：`escapeLike(str, esc='!')` 与 SQL 的 `ESCAPE` 同源；或全仓统一反斜杠并正确处理 MySQL 字面量。

### P1-4 账号锁定可被他人定向打死，且窗口可无限续期（永久锁死受害者）
`src/shared/http.js:384-395` + `src/routes/auth.js:94, 251`

学号可通过注册接口的 409 低成本枚举。对目标连发 5 次错密码即锁 30s；`recordAuthFailure` 每次都把 `resetAt` 重置为 15 分钟后，失败计数持续累加 → 60s/120s/240s/480s/900s。此后只需每 15 分钟发 1 次错误请求，`clearAuthFailureDb` 永远执行不到 → **受害者用自己的正确密码也永远 429**。
**修复**：锁定键改为「账号 + 来源 IP」并只对同一来源生效；锁定期内仍校验口令，正确则清锁放行；失败计数加上限与冷却后硬重置；429 响应不区分账号是否存在。

### P1-5 客户端可伪造 `x-rippling-client-ip`，绕过限流；最坏可免令牌初始化
`src/shared/http.js:159, 182, 186-198` + `src/routes/system.js:49-53`
```js
const fallbackIp = extractFirstIp(request.headers.get('x-rippling-client-ip'));
return fallbackIp || 'unknown';
```
未命中 CDN 头时无条件信任该头；`x-forwarded-for` 取最右值。伪造任意 IP 即可让 IP 限流（10 次/秒）与认证限流失效，并往 `ip_access_log` 写假 IP。最坏后果：`isLoopbackClient` 判真 → 站点未初始化时可直接创建站长账号。Node 侧 `server.mjs:253/276` 会剥离该头，Worker 侧有 `cf-connecting-ip`，所以可利用性取决于部署形态，但代码本身是 fail-open。
另：`server.mjs:249` 的 `|| '127.0.0.1'` 兜底，让非法 IP 形态退化为「回环」，方向反了。
**修复**：该头只作内部头，入口处校验来源并覆盖；`x-forwarded-for` 只在明确信任跳数下解析；删除回环兜底，非法地址一律 unknown 且不参与回环判定。

### P1-6 任意一次后台请求 401 就会清空用户正在写的发帖草稿
`js/prefs.js:422-429`（401 → `Api.setAuthUser(null)`）+ `:593-595`
```js
if (prevUid !== nextUid || !normalizedUser) {
  clearUserContentSnapshots(!normalizedUser || Boolean(prevUid && prevUid !== nextUid));
}
```
聊天轮询、签到刷新等后台请求偶发 401（重启、会话表抖动、多标签登出竞态）→ `setAuthUser(null)` → `clearCompDraft=true` → 删掉 `rippling.compose.draft.v1` 与全部内容快照。用户写了一半的帖子静默消失且无法恢复。
**修复**：区分「显式登出」与「会话过期」；401 只置 `sessionExpired` 并弹登录，草稿仅在用户主动退出时清理。

### P1-7 发帖页草稿会在「退出登录后」泄露给同一台机器的下一个人
`compose.html:489-504`
```js
if (parsed.uid && curUid && parsed.uid !== curUid) { localStorage.removeItem(DRAFT_KEY); return null; }
```
A 写草稿（uid=A）→ 退出 → 游客打开 compose：`curUid` 为 `null`，条件短路 → A 的标题与正文被完整恢复到他人编辑器。校园机房共用浏览器场景属实打实的隐私泄露；草稿还是明文 `localStorage`。
**修复**：改为 `if (parsed.uid !== curUid) { remove; return null; }`（`null !== 'u_x'` 同样正确清理），并给草稿加 `expiresAt`。

### P1-8 后台前端权限门禁与服务端要求不一致，版主遇到「按钮永远 403」
`admin.html:1501-1504, 1752-1754, 1874` vs `src/routes/admin.js:244-248, 372`
前端按 `ACCESS_ADMIN`（第 24 位）解锁 IP 归纳与违禁词库，服务端分别要求 `MANAGE_CONFIG|MANAGE_USER` 与 `MODERATE_POST`。持有 `MODERATOR_PERMISSIONS` 的账号能点、点了必失败，把真实权限模型藏起来了。
**修复**：抽单一映射表 `can('ip-logs')` / `can('forbidden-words')`，前后端共用一份定义。

### P1-9 发帖不是事务：帖子已落库、加经验/写审计失败后留下半成品
`src/routes/posts.js:383-408`
INSERT 自动提交后才 `awardUserExp` / `writeAudit`；后者抛错则请求 500 但帖子已发布，客户端重试会重复发帖；`writeAudit` 内部还吞异常（`http.js:530`），审计静默丢失。
**修复**：INSERT + EXP 放进同一个 `db.batch()`（MySQL 适配器已用事务）；审计失败至少 warn + 计数；500 响应提示「请勿重复提交」。

### P1-10 迁移既不幂等也无 checksum，一次中途失败就永久卡死
`scripts/migrate.mjs:31-52`、`src/db/mysql-d1.js:303-326`
```js
await db.exec(sql);                                   // DDL 隐式提交，无事务
await db.prepare('INSERT INTO schema_migrations ...')  // 失败前不会执行
```
002/003 的 `CREATE INDEX` 无 `IF NOT EXISTS`、004/007/008 的 `ADD COLUMN` 不可重放。若在「DDL 已生效、记账未写入」之间崩溃，之后每次启动都从该文件头重跑，报 `Duplicate key name` / `Duplicate column name`，站点再也迁移不动，只能人工修表。修改已应用的迁移文件也发现不了。
**修复**：全部改幂等写法；`schema_migrations` 加 `checksum` 列做校验；失败时输出明确的「需人工修复」指引而不是静默。

### P1-11 部署脚本以 root 执行 `npm ci`，并且回滚不回滚数据库
`scripts/deploy-linux.sh:389-394`（`npm ci` 以 root 跑依赖 `postinstall`）、`:802-827`（`rollback` 只恢复代码）

两处独立问题：
- 以 root 身份运行第三方包安装脚本 = 把供应链风险提升为 root 代码执行；`node_modules` 还会变成 root 所有。
- `update` 已把迁移前滚，手动 `rollback` 后旧代码跑在新 schema 上；只有 `update` 内部的自动回滚才会恢复 DB 备份。与「失败自动回滚」的承诺不符。
**修复**：`su -s /bin/sh rippling -c "cd $APP_DIR && npm ci --omit=dev --ignore-scripts"`；把本次 db 备份路径写入 `.rollback-backup/`，`rollback` 时读取并按版本决定是否恢复。

### P1-12 登录软墙按「路径」放行而非「路径 + 参数」，翻页限制全靠下游自觉
`src/middleware/loginWall.js:70-76`
```js
if (path === '/api/chat/rooms' || path === '/api/chat/messages') return null;
```
`docs/login-wall.md:43` 声称「历史翻页需登录」，但墙本身对 `GET /api/chat/messages?before=...` 一律放行，真正拦截来自 `chat.js:170-178` 的二次判断。任何重构或新增只读参数（如 `?offset=` 深翻页、`?beforeId=`）都会在墙层静默放行，形成「文档说挡、代码不挡」。另外 `method === 'GET'` 严格判定让 HEAD 在软墙下异常 401。
**修复**：白名单改为 `{ '/api/chat/messages': ['room','limit'] }` 的显式参数集合，未知参数直接 401；`GET`/`HEAD` 同权。

### P1-13 「版主」预设权限里包含 `ACCESS_ADMIN`，称号与权限是两个真相源
`src/shared/permissions.js:36-40` + `src/middleware/auth.js:196`
```js
export const MODERATOR_PERMISSIONS = DEFAULT_USER_PERMISSIONS | PERM.PIN_POST | PERM.MODERATE_POST | PERM.ACCESS_ADMIN;
```
后台门禁只看权限位、不看 `role`，前端称号却按 `role` 生成。结果可能出现「界面没有任何 Admin 标识，却能进后台」的静默提权。另外 `parsePerm` 不做 38 位截断，29-37 位是无定义位。
**修复**：从版主预设里移除 `ACCESS_ADMIN`；后台门禁增加 `role` 一致性校验；`parsePerm` 统一 `& ALL_PERMISSIONS`。

---

# P2 — 中危（性能 / 一致性 / 体验 / 纵深防御）

## 后端

| # | 位置 | 问题 | 修复方向 |
|---|---|---|---|
| 1 | `src/routes/admin.js:336-340`、`posts.js:609` | 删除评论时父帖 `comment_count` 不减（全仓只有 +1），列表页数字虚高 | 同 batch 内 `GREATEST(0, comment_count-1)` |
| 2 | `src/routes/admin.js:184` | 概览接口把 30 天全部帖子 `created_at` 拉进内存做聚合 | 改为 SQL `GROUP BY date`，只返 ≤31 行 |
| 3 | `src/routes/chat.js:189-222` | 每次消息轮询额外跑 2 条全表聚合；已撤回消息的 `authorId/authorName` 对游客无差别下发，`recallAfter` 无下限 | 活跃人数加 10s 缓存；撤回只返 `deletedIds`；`recallAfter` 限制 24h |
| 4 | `src/routes/posts.js:846-866` | 搜索对 `LONGTEXT` 做无索引 `%term%` 扫描 + 表达式排序，最多 5 词 ×4 列 = 20 次 LIKE | 上 FULLTEXT/FTS5，或限制最小长度与扫描行数 |
| 5 | `src/routes/posts.js:292-296` | 板块流 OFFSET 分页，置顶/发帖会让后续页整体位移 | 改游标 `(is_pinned, created_at, id)` |
| 6 | `src/routes/posts.js:249, 300` | `offset` 硬限 2000，第 2001 条之后列表接口不可达且文档未声明 | 游标分页或文档标注上限 |
| 7 | `src/routes/admin.js:114-132` | 审核队列固定 `LIMIT 50` 无分页，积压后旧任务永远取不到 | 加 `status`/`cursor`，返回 `hasMore` |
| 8 | `src/routes/posts.js:707-719` | 收藏切换两条独立语句，非原子，并发下返回值与最终状态相反 | 改 `db.batch([DELETE, INSERT ... ON DUPLICATE])`，读回最终态 |
| 9 | `src/routes/posts.js:339-344` | 投票选项超 6 个静默截断并返回 200 | 超限直接 400，上限常量前后端共享 |
| 10 | `src/routes/admin.js:285-293` | `selected` 可见帖越权访问返 403（`private` 返 404），形成 id 枚举通道 | 统一 404 |
| 11 | `src/routes/posts.js:569-573` | 评论命中 `review` 策略直接 400 拒绝，帖子却是转人工审核；且无审计 | 评论也落 `pending` + `writeAudit` |
| 12 | `src/app.js:152-159`、`http.js:304-318` | 每个 API 请求同步写一次 `ip_access_log`，Node 侧阻塞响应，D1 消耗写入额度 | 采样写入 / 异步 / 只记被拦截请求 |
| 13 | `src/db/sql-compat.js:61-75` | `ON DUPLICATE` 转译只认 `AS new_row`，未命中会静默透传成语法错；`replaceMysqlIfCalls` 不识别注释与双引号 | 未命中显式抛错；补每种 upsert 的 SQLite 快照测试 |
| 14 | `migrations/002/003/011` | 索引前缀高度重叠（4 个 `parent_id,is_deleted,...`），审核队列 `CASE` 排序仍 filesort | 合并重复索引，补 `post(status, created_at)` |
| 15 | `src/db/seed.js:69-76`、`server.mjs:565-567` | 固定弱口令 `admin123456` 且在启动日志明文打印；`AUTO_SEED` 在非 production 下默认 true | 从 `SEED_ADMIN_PASSWORD` 读或随机生成，删除明文日志 |
| 16 | `docker-compose.yml:9`、`.env.example:17-18` | compose 把空值当未设置 → root 密码变 `rippling_root`，服务端却用空密码连 | 示例改专用账号并与 compose 对齐 |
| 17 | `server.mjs:126-133` | 生产默认 Host/Origin 白名单只含 127.0.0.1，上域名后全站 400 | production 下未配 `ALLOWED_HOSTS`/`TRUSTED_ORIGINS` 直接 fail-fast |

## 安全纵深

| # | 位置 | 问题 | 修复方向 |
|---|---|---|---|
| 18 | `src/shared/crypto.js:80, 94` | PBKDF2 固定 100k（OWASP 建议 ≥600k），且校验要求「恰好 100000」，**永远无法升级** | 区间白名单 + 登录成功时惰性 rehash |
| 19 | `src/middleware/auth.js:22-38, 52-54` | Cookie 无 `__Host-` 前缀，同名 Cookie 后者覆盖前者，存在会话固定面 | 改 `__Host-` 前缀、不带 Domain、重复键判无效 |
| 20 | `src/middleware/auth.js:41-50` | `Secure` 取决于客户端可写的 `X-Forwarded-Proto`，可被降级为无 Secure | 生产恒定 Secure，仅在可信代理下读 XFP |
| 21 | `src/shared/cdn.js:32, 95-103` + `src/app.js:37-44` | CDN 域名同时进 CSP `script-src` 与 CSRF 白名单，且放行 `http://`；域名被抢注 = 全站 XSS + CSRF 双授权 | 只接受 https、拒绝私网/IP 字面量、资源域与 CSRF 域拆成两个配置 |
| 22 | `src/shared/moderation.js:9, 33-45, 69` | 只做 NFKC + 零宽剥离，无法覆盖西里尔/希腊同形字；保留昵称同样可绕过（冒充管理员） | 追加 UTS #39 confusables 骨架映射 |
| 23 | `src/shared/moderation.js:79-103` | `replace` 策略用规范化后的整段文本落库，emoji ZWJ 被拆散、附标文字被拍平（不可逆损坏）；错误信息回显命中词，可二分探测词表 | 只在原文上定点替换；错误信息只说「包含违规内容」 |
| 24 | `src/middleware/cache.js:83, 131, 146-152` | 缓存按条数（500）不限字节，键含任意 query，可在 128MB isolate 内做内存放大 | 单条 body 上限 + 总字节预算 + 游标参数哈希化 |
| 25 | `src/shared/http.js:16-18, 246-250` | 限流纯内存态，Worker 多 isolate ×N；全站统一 10 req/s/IP，校园 NAT 下可整栋楼打出 429 | 外置计数（DO/KV/D1）；已登录按 user 分桶、分端点分级 |
| 26 | `src/middleware/loginWall.js:51-55` | 白名单含并不存在的 `/api/image*`，未来实现即自动免墙 | 删除死规则，加启动期路由存在性断言 |
| 27 | `migrations/006` + `http.js:256-334` | IP/UA 长期留存无时间保留策略；`console.error('[Audit Error]', err)` 打印含 SQL/绑定参数的整对象 | 按 30 天保留、UA 哈希；日志只记白名单字段 |

## 前端

| # | 位置 | 问题 | 修复方向 |
|---|---|---|---|
| 28 | `js/markdown.js:19, 30` | `/\evil.com` 通过 `/^\/(?!\/)/` 白名单（`UNSAFE_URL_CHAR_RE` 不含反斜杠），浏览器把 `\` 归一为 `/` → 同标签页跳站外且无 `rel` | 字符集加 `\\`，或 `new URL()` 后校验 origin |
| 29 | `js/prefs.js:420` | 2xx 但非 JSON 的响应被当 `{}` 放行，调用方 `res.data.items` 抛 TypeError | 校验响应形状，错误对象带 `code` |
| 30 | `index.html:4174-4179, 4255-4257` | 签到后 `loadMe()` 被触发 3 次（显式 + emit + bootstrap），卡片重建 3 次、焦点丢失 | 只做局部更新，subscribe 用可比较版本号 |
| 31 | `index.html:3340-3367` | 撤回/登录态变化都 `chatStream.innerHTML=''` 全量重建，`scrollTop` 归零，用户被扔回顶部 | 撤回改单节点 `replaceWith`（3483 行已有正确范式） |
| 32 | `index.html:2897-2903` | 投票 409 只报错、永久禁用按钮、不同步票数 → 「0 票死界面」；post.html 同场景却会回源 | 抽 `syncPoll()`，409 时回源重绘 |
| 33 | `index.html:2030-2041`、`post.html:682-698` | 时间格式化混用本地时区与 UTC 字符串切片，东八区跨日会差一天；聊天室用本地时区，列表用 UTC | 统一 `Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai'})` |
| 34 | `index.html:2475, 2517, 2573` | `wallBlocked` 被其它三个视图无条件置 false，401 硬墙一次导航就「绕开」 | 只由 `bootstrap`/登录成功清除 |
| 35 | `index.html:2698-2710` | `.rail`、`.board-pills` 等 `addEventListener` 无空值守卫，任一枚举变动中断整个 IIFE（搜索/聊天/签到全失效） | 统一 `on(el, ...)` 工具函数 |
| 36 | `index.html:3595-3622` | 聊天 `messages`/`seenIds` 无上限增长，配合全量重绘形成 O(n²) | 内存上限 300 条 + 局部更新 |
| 37 | `index.html:1941-1946, 2010` | 轮播计时器每次 `syncPanelsVisibility` 都被重置，事件间隔 <5s 时永不前进 | 仅在 key/可见性变化时重建 |
| 38 | `components/auth-modal.js:684-730` | 每次 emit 用 innerHTML 重建顶栏胶囊，强制关闭已展开的下拉菜单 | 先比对签名，只更新文本节点 |
| 39 | `index.html:1313-1319`、`post.html:1313` | scroll 监听未 rAF 节流，每帧读 `scrollHeight` 触发强制重排 | rAF 合并 + 缓存 max + IntersectionObserver |
| 40 | `index.html:2175, 2779`、`post.html:664` | 帖子 ID 正则 `[1-9][0-9]{5,23}` 四处硬编码，id<100000 的帖子全是 `href="#"` 死链 | 抽 `isValidPostId()`，放宽为 `{0,18}` 并与路由同步 |
| 41 | `index.html:2020`、`prefs.js:430` | 错误文案直出 `err.message`，超时/502 的英文原文进 Toast；429 无退避 | code → 中文映射，429 读 `Retry-After` |

## 工程化 / 测试 / CI

| # | 位置 | 问题 | 修复方向 |
|---|---|---|---|
| 42 | `scripts/check.mjs:85-98` | HTML 内联脚本用正则截取，字符串里的 `</script>` 会提前截断；`var` 规则只查 JS 文件，admin.html 内 215 处 `var` 全部漏检 | 用最小 HTML 分词器；内联脚本落临时文件跑同一套 lint |
| 43 | `scripts/check.mjs:113-115` | 引用了不存在的本地资源（如 `js/prefs.jss`）静默放过 | 本地相对路径不存在应报错 |
| 44 | `scripts/bump-cache.mjs:40-47` | 全文件正则改写会误伤字符串/注释，且丢掉 `?a=1` 之类的既有参数 | 只解析真实标签，只替换 `v`，加 `--check` 模式 |
| 45 | `.github/workflows/pr-review.yml:14, 17` | action 未 pin SHA、无 `permissions:`、无 `concurrency`/`timeout-minutes` | `permissions: contents: read` + pin SHA |
| 46 | `scripts/verify-fullstack.mjs:840-845` | 无 Chrome 时静默跳过 UI 断言仍「绿」；CI 未设 `REQUIRE_E2E=1` | workflow 设 `REQUIRE_E2E: '1'` |
| 47 | `package.json:15` | 覆盖率 include 漏掉 `components/**/*.js` 与全部内联脚本（本次发现缺陷最集中的地方） | 补 include，并把内联脚本抽成 `js/admin.js`/`js/compose.js` |
| 48 | `scripts/verify_endpoints.py:242-255` | `category="custom"` 不在合法枚举内 → 该步恒 400，脚本永远 exit 1；用例还会污染数据 | 改 `spam`；用后删除；`json.loads` 包 try |
| 49 | `scripts/verify_client_environment.py:101-124` | 「TLS 校验」只查本机 Python cipher 列表，不做握手，恒 PASS；报告写进仓库 | 真实 `wrap_socket` 握手验证书；报告进 `.gitignore` |
| 50 | `scripts/check_page_metrics.py:127` | 忽略 `test_endpoint()` 返回值且无 `sys.exit`，失败仍退 0 | `sys.exit(0 if ... else 1)` |
| 51 | `scripts/verify-fullstack.mjs:1140-1148` | 限流断言依赖「5 次落在同一秒」，CI 抖动即假失败 | 窗口长度可注入，测试内显式清理计数 |
| 52 | `test/unit/security.test.mjs` | CSRF 全链路零覆盖；未测伪造 IP 绕过限流；未测 Cookie 属性与令牌轮换；`verifyPassword` 只测负例 | 补齐 5 类缺口（见安全审查明细） |

## 配置与文档漂移

| # | 位置 | 不一致 |
|---|---|---|
| 53 | `README.md:32` vs `scripts/migrate.mjs:9` | README 让 `npm run db:migrate`，但默认走 MySQL `root@127.0.0.1` 空密码 → 新克隆必 `ECONNREFUSED` |
| 54 | `scripts/deploy-linux.sh:669` vs `package.json:6` | 部署脚本生产用 SQLite，包描述与 compose 宣称 MySQL 8.4 |
| 55 | `package.json:20` | `engines >= 22.5.0`，但 `--env-file-if-exists` 需 ≥22.9.0，CI/部署都用 24 |
| 56 | `README.md:81`、`docs/deploy.md:23` | 文档写 001-006 / 001-009，实际 001-011 |
| 57 | `wrangler.worker.jsonc:16` | `database_id` 仍是全 0 占位，CI 只 warning 不阻断 |
| 58 | `docs/api.md:7` vs `http.js:17` vs `admin.js:31-36` | 限流文档写 5/s，实际拦截 10/s，后台 KPI 又显示 5 —— 三处数字互相矛盾 |
| 59 | `docs/api.md:106,110` vs `admin.js:372,524` | 文档只要求 `ACCESS_ADMIN`，实现额外要求 `MODERATE_POST` |

---

# 修复路线图

**立即（今天，阻断级）**
1. `deploy-linux.sh` 加 `APP_DIR` 白名单断言（P0-1）
2. 删除 `.agents/` 注入目录（P0-5）
3. `auth.js` 会话清理 SQL 改派生表（P0-2）
4. `admin.js:550` 的 `ESCAPE` 转义（P1-1）

**本周（切 MySQL 前必须完成）**
5. `levels.js` / `checkin.js` 的 UPDATE 赋值顺序（P1-2）
6. `escapeLike` 与 `ESCAPE` 统一（P1-3）
7. 部署路径二选一：要么补齐 D1 的 SQLite 迁移，要么明确只支持 VPS（P0-3）
8. `SETUP_TOKEN` 启动期 fail-fast（P0-4）
9. 前端 401 不清草稿 + 草稿按 uid 隔离（P1-6、P1-7）

**两周内**
10. 账号锁定改为「账号+IP」并保留口令校验（P1-4）
11. 客户端 IP 信任边界收紧（P1-5）
12. 后台前端权限门禁与服务端统一（P1-8）
13. 发帖事务化 + 迁移幂等化 + 部署脚本 `npm ci --ignore-scripts`（P1-9/10/11）

**排期**
14. 索引合并、搜索上全文索引、轮询聚合下推（P2 后端 1-15）
15. 前端抽公共模块：`render-user.js` / `post-actions.js` / `poll-view.js` / `back-top.js`（消除 index.html 与 post.html 的五处重复实现，顺带让它们可被单测覆盖）
16. CI 加固与测试补齐（P2 42-52）

# 架构层面的三条建议

1. **把 SQL 收敛到两种方言的交集**，而不是「以 MySQL 为源、运行时转译」。本次确认的三处（UPDATE 赋值顺序、`ROW_COUNT()` 连接耦合、`LIMIT` 子查询）全部是「SQLite 对、MySQL 错」，靠人肉记忆方言差异注定还会再犯。CI 里应跑「同一套用例在 MySQL 与 SQLite 各一遍」。
2. **迁移资产只能有一份权威定义**。现在 `migrations/*.sql` 同时被当 MySQL DDL、被 wrangler 当 SQLite 输入、还被第三个转译器读取——三处任一不一致整条链路失效（D1 路径已经失效）。建议只维护一份 schema 描述，其余由脚本生成。
3. **进程内状态是横向扩容的硬约束**。`authRateMap`/`ipRateMap`/`store` 缓存/`wallCache`/`feedVersion`/`seededDbs` 全在 isolate 内存里，导致「限流 10/s」「缓存 30s」在 Worker 多实例下并不成立。要么接受单实例，要么外置到 D1/DO/KV，并把这一约束写进文档。

---

*本报告由 5 个只读子代理分区产出 + 主审交叉复核。所有标出「确认」的条目均已在源码中亲眼核对行号与代码；标「待验证」的条目依赖运行时或部署形态。审查过程未修改任何源文件。*

---

# 修复记录（2026-11-30）

本次按「第三个（.agents 注入包）不属于项目，跳过」的范围，修复了其余 P0 与相邻的可判定 bug。

## 已修复

| 原编号 | 位置 | 修复内容 | 验证方式 |
|---|---|---|---|
| P0-1 | `scripts/deploy-linux.sh` | 新增 `validate_app_dir()`：拒绝 `/`、系统目录、`..` 路径段、顶级目录；`require_valid_app_dir()` 作为 `chown -R` / `rm -rf` 前的二次防线；`npm ci` 增加 `--ignore-scripts` | `bash -n` + 逐条路径测试（`/`、`/opt`、`/opt/../etc`、`/usr/bin/x`、相对路径、`/var/lib/mysql` 全部拦截；`/opt/gxsc`、`/home/u/app` 放行） |
| P0-2 | `src/routes/auth.js` | `NOT IN` 子查询外包一层派生表，规避 MySQL ERROR 1235 | 本地登录成功；连续登录后会话数精确裁剪到 `MAX_SESSIONS_PER_USER=10` |
| P0-3 | `wrangler.worker.jsonc`、`scripts/gen-sqlite-migrations.mjs`、`docs/deploy.md` | 新增 SQLite 迁移生成器，产出 `migrations/sqlite/`；wrangler 的 `migrations_dir` 指向该目录；`npm run db:gen-sqlite` + `--check` 防漂移，并接入 `npm run check` | 11 个迁移在内存 SQLite 中全部执行成功（21 张表 / 27 个索引） |
| P0-4 | `server.mjs`、`src/routes/system.js`、`.env.example`、`deploy-linux.sh` | 启动自检：生产模式 + 未初始化 + 无 `SETUP_TOKEN` + 无超管 → 直接打印修复指引并退出；`/api/setup/status` 增加 `setupTokenConfigured`；错误文案给出可执行步骤；部署脚本自动补写 `SETUP_TOKEN` | 无超管时 `exit=1` 并输出指引；已有超管时正常监听 |
| 新增 | `server.mjs` | `SQLITE_PATH` 现在也会启用 SQLite（与 `scripts/migrate.mjs` 一致）。此前部署脚本只写 `SQLITE_PATH`，服务端却去连 `127.0.0.1:3306`，VPS 部署会直接启动失败 | 用 `SQLITE_PATH` 启动成功 |
| P1-1 | `src/routes/admin.js` | `ESCAPE '\\'` → `ESCAPE '!'`，消除 MySQL 下字符串未闭合 | 单测 + E2E |
| P1-2 | `src/shared/levels.js`、`src/routes/checkin.js` | `exp` 赋值移到 SET 列表末尾，`level`/`name_color` 改为按 `oldExp + delta` 判定，MySQL 与 SQLite 结果一致 | 签到后 exp 1200→1215（+15，非 +30）；E2E 等级系统用例通过 |
| P1-3 | `src/shared/http.js` | `escapeLike` 统一使用 `!` 作为转义符，与 SQL 的 `ESCAPE '!'` 同源 | 单测更新并通过 |
| P1-6 | `js/prefs.js` | `setAuthUser(user, options)`：仅「显式登出」或「切换账号」才清发帖草稿，401 不再静默丢弃正在写的内容 | 单测 + E2E |
| P1-7 | `compose.html` | 草稿归属改为严格比较 `parsed.uid !== curUid`，未登录时不再恢复上一个账号的草稿 | 代码路径核对 |
| P1-8 | `admin.html` | IP 日志要求 `ACCESS_ADMIN + (MANAGE_CONFIG|MANAGE_USER)`、违禁词库要求 `ACCESS_ADMIN + MODERATE_POST`，与服务端一致 | `npm run check` |
| — | `src/shared/cdn.js`、HTML | 同步 admin/compose 内联脚本的 CSP 哈希与静态资源版本号 | `npm run check` |

## 验证结果

- `npm run check`：43 个 JS/MJS + 8 个 HTML 内联脚本通过（含新增的 SQLite 迁移同步校验）
- `npm run test:unit`：60/60 通过
- `npm test`（全栈 E2E，含无头 Chrome）：16 组全部通过

## 未处理（需要产品决策或独立排期）

- P1-4 账号锁定可被定向打死、P1-5 客户端 IP 信任边界、P1-9 发帖事务化、P1-10 迁移幂等（MySQL 侧）、P1-11 回滚不回滚 DB、P1-12 软墙参数白名单、P1-13 版主预设权限
- 以及报告中的全部 P2/P3
