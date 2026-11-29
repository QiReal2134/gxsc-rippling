# UI 的三条硬规矩（以及怎么机器验）

这三条都不是"风格偏好"，是**同一件事有两个真相**或**跨页割裂**导致的 bug 类。
每次改 UI 或前端样式之后跑一遍静态检查与全栈验收，比肉眼看截图更可靠：

```bash
npm run check   # 等价于 node scripts/check.mjs（JS/MJS 语法与规范检查）
npm test        # 等价于 node scripts/verify-fullstack.mjs（全链路契约 + 无头浏览器端到端验收）
```

## 一、默认头像只有一份实现

样式与颜色令牌统一定义在 `ds.css` 与 `components/avatar.css`（所有页面共用这一个文件）：

以前每个页面各写一遍"没头像就显示首字圆圈"，于是同一件事有四种写法：

| 位置 | 原来的样子 |
| --- | --- |
| 帖子卡片 / 帖子详情 | 主色 12% 淡底 + 主色字（有名字颜色时换成 14%） |
| 「我的」页那种大号 | **白字 + 实心主色** |
| 评论区 | 什么都没写（背景透明，像缺了一块） |
| 搜索页 / 关注列表 / 板块成员 | 又各抄了一遍 |

同一个人：首页是小蓝圈，进「我的」变成实心蓝，进评论区变成没底色。

现在所有页面都复用 `components/avatar.css` 的 `.av` 类，规则只有一份：

- 有 `nameColor`（后端在 `src/shared/permissions.js` 按等级/角色稳定算出）→ 使用 `.av[data-tone]` 并设置 `--av-color`，字色 = 名字颜色，底色 = 该色 14%
- 匿名内容 → 使用 `.av--anon`（中性灰，不透露主色信息）
- 无资料 / 骨架占位 → 使用 `.av--ghost`
- 都没有 → 兜底主色 12%

尺寸只用预定义修饰类（`.av--xs` / `.av--sm` / `.av--md` / `.av--lg` / `.av--xl`），不要在各页面手写内联宽高覆盖，保证全站所有页面的头像渲染与配色完全一致。

## 二、卡片行与侧栏导航要跟容器一样宽

`<a class="ds-card ...">` 会撑满容器，但同样的行样式写在 `<button>` 上如果不显式声明宽度，
在浏览器默认行内块行为下可能收缩变窄（例如「申请认证」按钮夹在卡片列中间）。

规矩：
- `ds.css` 中卡片列表、列表项及操作按钮若使用 `<button>` 承载整行交互，必须显式设置 `width: 100%`（或复用对应的全宽组件类）。
- 后台侧栏统一复用 `components/sidebar.css` 与 `components/sidebar.js`：`.sb-item` 显式设置 `width: 100%`，折叠态 `64px`、展开态 `240px`，图标固定 `40px` 轨道实现展开零位移。

## 三、前台主导航模块统一在 `index.html` 内用 `?nav=` 原地切换

前台主侧边栏（`.rail`）的一级模块（如广场 `home`、版块 `boards`、收藏 `saved`、我的 `me`、聊天室 `chat`）**不得拆成独立的完整 HTML 页面通过 `<a href="...">` 硬跳转**：

- **为什么**：跨 HTML 跳转会卸载文档、重置侧栏展开态、重新请求 `/api/bootstrap`（容易触发 IP 限流）并导致切页卡顿，还会因为多份 HTML 各自维护 `<aside class="rail">` 而出现侧边栏模块遗漏。
- **规矩**：
  1. 在 `index.html` 中使用 `<button class="rail-btn" type="button" data-nav="<id>">` 切换主区面板，并通过 `syncUrlState()` 同步 `?nav=<id>` 参数（支持直接刷新与外链直达）。
  2. 独立详情页（如 `post.html`）的 `.rail-nav` 必须补齐全部一级模块链接（`/index.html`、`/index.html?nav=boards`、`/index.html?nav=saved`、`/index.html?nav=me`、`/index.html?nav=chat`），避免从详情页失去入口。
  3. 历史入口路由（如 `chat.html` / `/chat`）仅保留轻量 `location.replace('/index.html?nav=chat...')` 重定向，不再维护第二套页面 UI（详见 [performance.md](./performance.md)）。

## 四、主题与设计令牌规范：腾讯 TDesign 官方体系驱动

全站颜色阶梯、字体字阶、圆角阴影、动效曲线与 SVG 图标资源均源自腾讯 **TDesign** 官方设计体系（`https://tdesign.tencent.com`）：

- **资源来源与分层**：
  - `vendor/tdesign-tokens.css` 与 `ds.css`：内置 TDesign 官方原始与语义令牌（`--td-brand-color-1..10` 腾讯蓝 `#0052D9`、`--td-gray-color-1..14`、`--td-success-color-*`、`--td-warning-color-*`、`--td-error-color-*`、`--td-radius-*`、`--td-shadow-1..3`），并映射至站内 `--ds-*` 语义层；组件中严禁硬编码色值。
  - `vendor/tdesign-icons.js` 与全站内联图标：统一采用 `tdesign-icons-svg` 官方 24×24 图标网格（2px 标准描边与面性激活态切换），可在 `/tokens` 页面实时检索与复制。
- **主题优先级（本地自定义 > 全站默认 > 兜底明亮）**：

| 层级 | 存储位置 | 修改方 | 影响范围 |
| --- | --- | --- | --- |
| 全站默认 | D1 / SQLite `site_config.theme` | 超管（`admin.html` 站点配置） | 所有“跟随全站”的设备 |
| 本地自定义 | `localStorage['rippling.theme.v1']` | 用户自己（`js/prefs.js`） | 仅当前设备 |

- 最终生效：`localTheme ?? siteTheme ?? DEFAULT_THEME`（不可把本地主题写回 `config.theme`）。
- `/api/bootstrap` 同步只更新 `siteTheme`，不覆盖用户已自定义的 `localTheme`。
- 页面 `<head>` 内联早期脚本在渲染前同步设置 `.dark`、`data-theme` 与 TDesign 标准 `theme-mode="light|dark"` 属性，保证首帧零闪烁。

## 五、动效规范：统一令牌与减少动态效果

- **属性约束**：优先仅对 `transform`、`opacity`、颜色及 `grid-template-rows` 做过渡，避免动画化会触发重排的 `width` / `height` / `top` / `left` 或高开销的 `box-shadow` / `filter`（侧栏 `position: fixed` 宽度展开除外）。
- **令牌统一**：时长与曲线统一使用 `ds.css` 中的 `--dur-*` 与 `--ease-out` 令牌，可点击交互复用 `.ds-pressable`。
- **尊重偏好**：同时支持系统 `prefers-reduced-motion: reduce` 与站内动效开关（`js/prefs.js` 管理，本地优先）。

改完界面后运行 `npm run check` 与 `npm test` 验证规范与端到端表现。
