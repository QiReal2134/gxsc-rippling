# 性能与缓存架构

> 目标：**让每次打开页面的请求往返尽可能少、切页零刷新，并把可缓存的数据都缓存住。**

## 一、首屏合并：`GET /api/bootstrap`

以前启动需分别请求 `/api/setup/status`、`/api/config`、`/api/auth/get-session`、`/api/permissions/me`。现在通过 `GET /api/bootstrap`（`src/routes/system.js`）一次返回：

```json
{ "initialized": true, "config": {...}, "session": {...}, "permissions": "85701697087" }
```

## 二、前端快照与切页零卡顿

1. **首屏状态快照（`js/prefs.js`）**：
   - `localStorage["rippling.bootstrap.v1"]`：在页面渲染前应用站名、主题、登录态与权限，避免首帧闪烁。
   - `localStorage["rippling.feed.v1"]`：缓存首页第一页推荐流，先渲染界面再后台拉取最新数据覆盖；登出时自动清理（含 `rippling.chat.v1.*`），符合登录墙安全规范。
2. **一级模块原地切换（`index.html?nav=`）**：
   - 广场（`home`）、版块（`boards`）、收藏（`saved`）、我的（`me`）与聊天室（`chat`）均在 `index.html` 内通过 `<button class="rail-btn" data-nav="...">` 原地切换面板，不卸载 DOM、不重置侧边栏展开态、不重复请求 `/api/bootstrap`（避免触碰 IP 限流）。
   - 切入聊天室时开启自适应轮询与本地快照秒开；切出或标签页隐藏时立即停止轮询。
   - 历史路由 `chat.html`（及 `/chat`）仅保留 `<head>` 轻量 `location.replace('/index.html?nav=chat...')` 重定向。

## 三、服务端与边缘缓存（`src/middleware/cache.js`）

只对安全的 `GET` 请求启用缓存与 ETag（`304 Not Modified`）协商：

| 路径 | TTL | 共享方式 |
| --- | --- | --- |
| `/api/config` | 60s | 所有人共享 |
| `/api/setup/status` | 60s | 所有人共享 |
| `/api/recommend` | 30s | **按用户分桶**（key 含会话摘要与 `site_config.updatedAt` 版本） |
| `/api/image` | 1 年 | 所有人共享（不可变资源） |

关键实现约束：
- 写入 Cloudflare Cache API 前需去掉 `Cache-Control: private` / `Set-Cookie`；回传给浏览器的 `perUser` 响应头必须设为 `private, max-age=15`，防止代理串流。
- 读取响应体前必须先 `response.clone()`，避免 `Response body is already used`。
- 缓存层任何异常都必须降级为“不缓存、照常返回”，绝不阻断业务请求。
- 管理后台保存站点配置时自动失效 `/api/config` 与 `/api/setup/status` 缓存；`recommend` 缓存 key 携带配置版本，改权重后自然失效。

## 四、静态资源 CDN 缓存

`src/shared/cdn.js` 统一管理静态资源（`.css` / `.js` / `.svg` / `.png` 等）的 `CDN-Cache-Control` 与 `Cache-Control` 策略（默认 `CDN_STATIC_TTL=300`，可通过环境变量调整）。

## 五、验证命令

```bash
npm run check     # 静态语法与规范检查
npm run test:unit # 单元测试
npm run test:cdn  # CDN 与缓存策略校验
npm test          # 全栈自动化验收
```
