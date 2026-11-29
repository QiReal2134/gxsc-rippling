/* ==========================================================================
   Full-Stack Verification · 全链路后端契约断言 + 无头 Chrome 端到端 UI 验收
   覆盖：Bootstrap / 注册登录会话 / 发帖评论点赞投票 / 置顶契约 / 三档登录墙 / 边缘缓存 / 原地弹窗
   ========================================================================== */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createCampusServer } from '../server.mjs';

const tmpDb = path.join(os.tmpdir(), `rippling-verify-${Date.now()}.sqlite`);
let server;
let db;
let BASE = '';

function cookieHeader(setCookieHeader) {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0];
}

async function api(pathname, { method = 'GET', body, cookie = '' } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, json, setCookie: cookieHeader(res.headers.get('set-cookie')) };
}

const checks = [];
function pass(name) {
  checks.push(name);
}

try {
  ({ server, db } = createCampusServer({ dbPath: tmpDb, ipRateLimit: 0 }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}`;
  /* 1. Bootstrap & 缓存命中测试 */
  const boot = await api('/api/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(boot.json.initialized, true);
  assert.equal(boot.json.permissions, '0');
  pass('GET /api/bootstrap 单次返回配置与会话状态');

  const rec1 = await api('/api/recommend');
  assert.equal(rec1.status, 200);
  assert.equal(rec1.headers.get('x-edge-cache'), 'MISS');
  assert.ok(rec1.json.data.pinned.length >= 1, '首页第一页包含置顶帖');
  const pinnedIds = new Set(rec1.json.data.pinned.map((p) => p.id));
  for (const item of rec1.json.data.items) {
    assert.ok(!pinnedIds.has(item.id), '推荐流正文剔除了置顶项，不重复出现');
  }
  const anonPost = rec1.json.data.items.find((p) => p.id === '627193845012');
  assert.ok(anonPost && anonPost.author.isAnonymous === true && anonPost.author.id === null && anonPost.author.nameColor === null);
  pass('GET /api/recommend 置顶去重与表白墙匿名隐私抹除');

  const blockList = await api('/api/block/list');
  const slugs = (blockList.json.data.items || []).map((b) => b.slug);
  assert.deepEqual(slugs, ['discussion', 'confession'], '仅保留讨论 / 表白墙两大版块');
  pass('GET /api/block/list 仅保留 讨论 / 表白墙');

  const rec2 = await api('/api/recommend');
  assert.equal(rec2.headers.get('x-edge-cache'), 'HIT');
  pass('边缘缓存 X-Edge-Cache: MISS -> HIT 正常生效');

  /* 2. 新学生注册、发讨论、点赞、收藏、评论 + 命中转审词必须经管理员审核 */
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '陈星河', account: '20240999', password: 'password123' }
  });
  assert.equal(reg.status, 200);
  const stuCookie = reg.setCookie;
  assert.ok(stuCookie.startsWith('rippling_session='));
  pass('POST /api/auth/register 注册并签发 HttpOnly 会话 Cookie');

  const newPost = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'discussion', title: '线性代数期末真题整理分享', content: '附近三年大题详细推导过程。', isAnonymous: false }
  });
  assert.equal(newPost.status, 200);
  assert.equal(newPost.json.data.status, 'published');
  const createdId = newPost.json.data.id;

  const pendingPost = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'discussion', title: '校园科技节开幕式时间变更通知', content: '包含违禁测试词，等待管理员审核。', isAnonymous: false }
  });
  assert.equal(pendingPost.status, 200);
  assert.equal(pendingPost.json.data.status, 'pending', '普通用户命中转审词必须进入 pending 待审核');
  assert.equal(pendingPost.json.data.needsReview, true);
  const pendingPostId = pendingPost.json.data.id;

  const recBeforeApprove = await api('/api/recommend');
  const visibleBefore = [...recBeforeApprove.json.data.pinned, ...recBeforeApprove.json.data.items].some((p) => p.id === pendingPostId);
  assert.equal(visibleBefore, false, '未审核通过的待审帖子不得出现在公开广场');

  const likeRes = await api('/api/like', { method: 'POST', cookie: stuCookie, body: { id: createdId } });
  assert.equal(likeRes.json.data.liked, true);
  assert.equal(likeRes.json.data.likeCount, 1);

  const bmRes = await api('/api/bookmark', { method: 'POST', cookie: stuCookie, body: { id: createdId } });
  assert.equal(bmRes.json.data.bookmarked, true);

  const cmtRes = await api('/api/post/comments', {
    method: 'POST',
    cookie: stuCookie,
    body: { postId: createdId, content: '自己补一楼勘误说明', isAnonymous: false }
  });
  assert.equal(cmtRes.status, 200);
  pass('讨论发布、点赞、收藏、评论及待审拦截通过');

  /* 3. 管理员审核待审帖子 + 置顶安全契约 */
  const unauthPin = await api('/api/post/pin', { method: 'POST', cookie: stuCookie, body: { id: createdId } });
  assert.equal(unauthPin.status, 404, '普通学生无置顶权统一返回 404');

  const adminLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { account: '20240001', password: 'admin123456' }
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.setCookie;

  const approveRes = await api('/api/admin/post-status', {
    method: 'POST',
    cookie: adminCookie,
    body: { id: pendingPostId, action: 'approve' }
  });
  assert.equal(approveRes.status, 200);
  const recAfterApprove = await api('/api/recommend');
  const visibleAfter = [...recAfterApprove.json.data.pinned, ...recAfterApprove.json.data.items].some((p) => p.id === pendingPostId);
  assert.equal(visibleAfter, true, '管理员审核通过后待审帖子立即公开显示');
  pass('管理员审核通过待审帖子后公开展示');

  const adminPin = await api('/api/post/pin', { method: 'POST', cookie: adminCookie, body: { id: createdId } });
  assert.equal(adminPin.status, 200);
  assert.equal(adminPin.json.data.pinned, true);

  const wrongPinEndpoint = await api('/api/recommend/pin', {
    method: 'POST',
    cookie: adminCookie,
    body: { targetType: 'post', targetId: createdId }
  });
  assert.equal(wrongPinEndpoint.status, 400);

  const ghostVotePin = await api('/api/recommend/pin', {
    method: 'POST',
    cookie: adminCookie,
    body: { targetType: 'vote', targetId: 'nonexistent_vote' }
  });
  assert.equal(ghostVotePin.status, 404);
  pass('置顶接口权限与目标存在性校验完全符合 docs/pinning.md');

  /* 4. 三档登录墙契约（docs/login-wall.md） */
  await api('/api/admin/config', { method: 'PUT', cookie: adminCookie, body: { loginWall: 'soft' } });
  assert.equal((await api('/api/post?id=849201736451')).status, 200, '软墙放行单帖详情');
  assert.equal((await api('/api/recommend')).status, 401, '软墙拦截游客推荐流');
  assert.equal((await api('/api/search?q=北馆')).status, 401, '软墙拦截游客搜索');
  assert.equal((await api('/api/recommend', { cookie: stuCookie })).status, 200, '软墙放行已登录学生');

  await api('/api/admin/config', { method: 'PUT', cookie: adminCookie, body: { loginWall: 'hard' } });
  assert.equal((await api('/api/post?id=849201736451')).status, 401, '硬墙拦截游客单帖详情');
  assert.equal((await api('/api/bootstrap')).status, 200, '硬墙放行白名单 bootstrap');

  await api('/api/admin/config', { method: 'PUT', cookie: adminCookie, body: { loginWall: 'none' } });
  assert.equal((await api('/api/recommend')).status, 200, '无墙恢复游客公开访问');
  pass('三档登录墙 none / soft / hard 后端强制拦截全部通过');

  /* 4.5 安全与边界回归验收（静态隔离 / CSRF / 越权 / 缓存一致性 / block=all 去重） */
  for (const blockedPath of ['/.DATA/rippling.sqlite', '/SRC/app.js', '/server.mjs', '/package.json', '/wrangler.worker.jsonc']) {
    const r = await fetch(`${BASE}${blockedPath}`);
    assert.equal(r.status, 403, `静态服务必须拦截 ${blockedPath}`);
  }
  const badUri = await fetch(`${BASE}/%E0%A4%A`);
  assert.equal(badUri.status, 400, '畸形百分号 URL 返回 400 且不崩溃');

  const csrfRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example', Cookie: stuCookie }
  });
  assert.equal(csrfRes.status, 403, '跨站非法 Origin 写请求必须返回 403');

  const recAll = await api('/api/recommend?block=all');
  const pinnedAllIds = new Set(recAll.json.data.pinned.map((p) => p.id));
  for (const item of recAll.json.data.items) {
    assert.ok(!pinnedAllIds.has(item.id), 'block=all 同样剔除置顶项，避免重复');
  }

  const pendingCommentsGuest = await api('/api/post/comments?postId=518293047162');
  assert.equal(pendingCommentsGuest.status, 404, '游客不得读取待审核帖评论');

  const ghostLike = await api('/api/like', { method: 'POST', cookie: stuCookie, body: { id: '999999999999' } });
  assert.equal(ghostLike.status, 404, '点赞不存在帖子返回 404');
  const ghostBm = await api('/api/bookmark', { method: 'POST', cookie: stuCookie, body: { id: '999999999999' } });
  assert.equal(ghostBm.status, 404, '收藏不存在帖子返回 404');
  const invalidLike = await api('/api/like', { method: 'POST', cookie: stuCookie, body: { id: "1' OR '1'='1" } });
  assert.equal(invalidLike.status, 400, '非数字注入帖子 ID 返回 400');

  const searchAuth = await api('/api/search?q=线性代数', { cookie: stuCookie });
  const matchedPost = (searchAuth.json.data.items || []).find((p) => p.id === createdId);
  assert.ok(matchedPost && matchedPost.liked === true && matchedPost.bookmarked === true, '搜索结果携带当前用户点赞与收藏状态');

  await api('/api/recommend', { cookie: stuCookie }); // warm cache
  await api('/api/bookmark', { method: 'POST', cookie: stuCookie, body: { id: createdId } }); // toggle off
  const recAfterBm = await api('/api/recommend', { cookie: stuCookie });
  assert.equal(recAfterBm.headers.get('x-edge-cache'), 'MISS', '收藏变更后立即失效推荐流缓存');

  /* 4.6 并发与边界修复回归（未知版块 400 / 原子点赞 / 原子投票 / 审核限定主帖） */
  const badBlockPost = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'nonexistent_block', title: '测试未知版块', content: '应当返回 400' }
  });
  assert.equal(badBlockPost.status, 400, '发帖到不存在的版块必须返回 400');

  const pollPost = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'discussion', title: '并发投票回归测试', content: '验证 JSON1 原子计数', pollOptions: ['方案 A', '方案 B'] }
  });
  assert.equal(pollPost.status, 200);
  const pollPostId = pollPost.json.data.id;
  const [v1, v2] = await Promise.all([
    api('/api/vote/cast', { method: 'POST', cookie: stuCookie, body: { postId: pollPostId, optionIndex: 0 } }),
    api('/api/vote/cast', { method: 'POST', cookie: adminCookie, body: { postId: pollPostId, optionIndex: 0 } })
  ]);
  assert.equal(v1.status, 200);
  assert.equal(v2.status, 200);
  const pollDetail = await api(`/api/post?id=${encodeURIComponent(pollPostId)}`);
  assert.equal(pollDetail.json.data.poll.options[0].votes, 2, '多用户并发投票不得丢失计数');

  const dupVote = await api('/api/vote/cast', { method: 'POST', cookie: stuCookie, body: { postId: pollPostId, optionIndex: 1 } });
  assert.equal(dupVote.status, 409, '同一用户重复投票必须返回 409');

  const cmtId = cmtRes.json.data.id;
  const modCommentRes = await api('/api/admin/post-status', {
    method: 'POST',
    cookie: adminCookie,
    body: { id: cmtId, action: 'delete' }
  });
  assert.ok(modCommentRes.status === 400 || modCommentRes.status === 404, '审核接口不得误操作评论 ID');

  /* 4.7 逻辑 Review 回归测试（表白墙实名/并发评论 batch/游标无重复/待审帖禁赞藏/账号大小写归一化） */
  const realConfess = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'confession', title: '表白墙实名测试', content: '显式选择实名发布', isAnonymous: false }
  });
  assert.equal(realConfess.status, 200);
  assert.equal(realConfess.json.data.author.isAnonymous, false, '表白墙显式关闭匿名应保留实名');

  const defaultConfess = await api('/api/post', {
    method: 'POST',
    cookie: stuCookie,
    body: { block: 'confession', title: '表白墙默认匿名测试', content: '未传 isAnonymous 时默认匿名' }
  });
  assert.equal(defaultConfess.status, 200);
  assert.equal(defaultConfess.json.data.author.isAnonymous, true, '表白墙未传匿名参数时默认匿名');

  const [cc1, cc2, cc3] = await Promise.all([
    api('/api/post/comments', { method: 'POST', cookie: stuCookie, body: { postId: createdId, content: '并发评论 1' } }),
    api('/api/post/comments', { method: 'POST', cookie: adminCookie, body: { postId: createdId, content: '并发评论 2' } }),
    api('/api/post/comments', { method: 'POST', cookie: stuCookie, body: { postId: createdId, content: '并发评论 3' } })
  ]);
  assert.equal(cc1.status, 200);
  assert.equal(cc2.status, 200);
  assert.equal(cc3.status, 200);
  const afterCmtPost = await api(`/api/post?id=${encodeURIComponent(createdId)}`, { cookie: adminCookie });
  assert.equal(afterCmtPost.json.data.commentCount, 4, '并发评论 batch 事务不得崩溃且计数准确');
  assert.equal(afterCmtPost.json.data.canPin, true, '管理员查看帖子返回 canPin=true');

  const stuPostView = await api(`/api/post?id=${encodeURIComponent(createdId)}`, { cookie: stuCookie });
  assert.equal(stuPostView.json.data.canPin, false, '普通学生查看帖子返回 canPin=false');

  const cmtPage1 = await api(`/api/post/comments?postId=${encodeURIComponent(createdId)}&limit=2&offset=0`);
  assert.equal(cmtPage1.status, 200);
  assert.equal(cmtPage1.json.data.total, 4);
  assert.equal(cmtPage1.json.data.items.length, 2);
  assert.equal(cmtPage1.json.data.hasMore, true);
  assert.equal(cmtPage1.json.data.nextOffset, 2);
  const cmtPage2 = await api(`/api/post/comments?postId=${encodeURIComponent(createdId)}&limit=2&offset=${cmtPage1.json.data.nextOffset}`);
  assert.equal(cmtPage2.json.data.items.length, 2);
  assert.equal(cmtPage2.json.data.hasMore, false);

  const postHtmlRes = await fetch(`${BASE}/post/${encodeURIComponent(createdId)}`);
  assert.equal(postHtmlRes.status, 200, '独立帖子路由 /post/:id 返回 200 HTML');
  assert.ok((await postHtmlRes.text()).includes('id="postArticle"'), '/post/:id 渲染独立 post.html 页面');

  const page1 = await api('/api/recommend?limit=2');
  assert.equal(page1.status, 200);
  assert.ok(page1.json.data.nextCursor, '推荐流应返回下一页游标');
  await new Promise((r) => setTimeout(r, 120));
  const page2 = await api(`/api/recommend?limit=2&cursor=${encodeURIComponent(page1.json.data.nextCursor)}`);
  assert.equal(page2.status, 200);
  const p1Ids = new Set(page1.json.data.items.map((it) => it.id));
  for (const it of page2.json.data.items) {
    assert.ok(!p1Ids.has(it.id), '游标分页使用快照时间戳，翻页不得出现重复帖子');
  }

  const likePending = await api('/api/like', { method: 'POST', cookie: adminCookie, body: { id: '518293047162' } });
  assert.equal(likePending.status, 404, '待审核帖子不得被点赞');
  const bmPending = await api('/api/bookmark', { method: 'POST', cookie: adminCookie, body: { id: '518293047162' } });
  assert.equal(bmPending.status, 404, '待审核帖子不得被收藏');

  const regCase = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '大小写测试', account: 'Alice2026@school.edu.cn', password: 'password123' }
  });
  assert.equal(regCase.status, 200);
  const loginLower = await api('/api/auth/login', {
    method: 'POST',
    body: { account: 'alice2026', password: 'password123' }
  });
  assert.equal(loginLower.status, 200, '大小写归一化后可用小写学号前缀登录');
  const dupLower = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '重复测试', account: 'alice2026', password: 'password123' }
  });
  assert.equal(dupLower.status, 409, '大小写不同但归一化相同的账号不得重复注册');

  /* 4b. 全量审查回归：D1 undefined 校验、入参边界、登出撤销、封禁拦截、LIKE 转义、Worker 路由与安全头 */
  let threwUndefined = false;
  try {
    db.prepare('SELECT 1 WHERE 1 = ?').bind(undefined);
  } catch (e) {
    threwUndefined = /D1_TYPE_ERROR/.test(String(e && e.message));
  }
  assert.equal(threwUndefined, true, 'node-d1.js 必须与 Cloudflare D1 一致拒绝 undefined 绑定');

  const badModRes = await api('/api/admin/post-status', { method: 'POST', cookie: adminCookie, body: { action: 'approve' } });
  assert.equal(badModRes.status, 400, '/api/admin/post-status 缺少 id 应返回 400 而非 500');
  const badPinRes = await api('/api/recommend/pin', { method: 'POST', cookie: adminCookie, body: { targetType: 'timeline' } });
  assert.equal(badPinRes.status, 400, '/api/recommend/pin 缺少 targetId 应返回 400 而非 500');

  const stuAdminOverview = await api('/api/admin/overview', { cookie: stuCookie });
  assert.equal(stuAdminOverview.status, 403, '普通学生访问 /api/admin/overview 应返回 403');
  const stuAdminCfg = await api('/api/admin/config', { method: 'PUT', cookie: stuCookie, body: { siteName: 'hack' } });
  assert.equal(stuAdminCfg.status, 403, '普通学生修改 /api/admin/config 应返回 403');

  const pctSearch = await api('/api/search?q=%25_%25');
  assert.equal(pctSearch.status, 200);
  assert.equal(pctSearch.json.data.items.length, 0, '/api/search 必须转义 LIKE 通配符 %/_，不得匹配全表');

  /* 搜索优化：多词分词、版块过滤、分页与匿名隐私保护 */
  const multiTermSearch = await api(`/api/search?q=${encodeURIComponent('线性代数 讨论')}`, { cookie: stuCookie });
  assert.equal(multiTermSearch.status, 200);
  assert.ok((multiTermSearch.json.data.items || []).some((p) => p.id === createdId), '多关键词分词（标题/正文+版块）应命中目标帖子');

  const wrongBlockSearch = await api(`/api/search?q=${encodeURIComponent('线性代数')}&block=confession`, { cookie: stuCookie });
  assert.equal(wrongBlockSearch.status, 200);
  assert.ok(!(wrongBlockSearch.json.data.items || []).some((p) => p.id === createdId), '按版块过滤应排除其他版块帖子');

  const pagedSearch = await api(`/api/search?q=${encodeURIComponent('线性代数')}&limit=1&offset=0`, { cookie: stuCookie });
  assert.equal(pagedSearch.status, 200);
  assert.ok((pagedSearch.json.data.items || []).length <= 1, 'limit=1 应限制返回条数');
  assert.equal(typeof pagedSearch.json.data.hasMore, 'boolean', '搜索响应应包含 hasMore 布尔字段');

  /* 验证登出真正撤销数据库会话（含哈希 token） */
  const logoutCookie = cookieHeader(loginLower.setCookie);
  assert.ok(logoutCookie, '登录应签发会话 Cookie');
  const beforeLogout = await api('/api/auth/get-session', { cookie: logoutCookie });
  assert.ok(beforeLogout.json.data.session, '登出前会话应有效');
  const logoutRes = await api('/api/auth/logout', { method: 'POST', cookie: logoutCookie });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await api('/api/auth/get-session', { cookie: logoutCookie });
  assert.equal(afterLogout.json.data.session, null, '登出后旧 Cookie 不得再解析出有效会话');

  /* 验证 soft 登录墙放行 /api/block?slug=... */
  await api('/api/admin/config', { method: 'PUT', cookie: adminCookie, body: { loginWall: 'soft' } });
  const softBlockBySlug = await api('/api/block?slug=discussion');
  assert.equal(softBlockBySlug.status, 200, 'soft 登录墙应放行 GET /api/block?slug=...');
  await api('/api/admin/config', { method: 'PUT', cookie: adminCookie, body: { loginWall: 'none' } });

  /* 验证 Cloudflare Worker 入口路由重写与安全响应头 */
  const { default: workerEntry } = await import('../src/worker.js');
  const mockAssets = {
    async fetch(req) {
      return new Response(`MOCK:${new URL(req.url).pathname}`, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
  };
  const wPostRes = await workerEntry.fetch(new Request('https://example.com/post/849201736451'), { DB: db, ASSETS: mockAssets });
  assert.equal(await wPostRes.text(), 'MOCK:/post.html', 'Worker 入口应将 /post/:id 重写至 /post.html');
  assert.equal(wPostRes.headers.get('x-content-type-options'), 'nosniff', 'Worker 静态响应应附带 X-Content-Type-Options');
  assert.equal(wPostRes.headers.get('x-frame-options'), 'SAMEORIGIN', 'Worker 静态响应应附带 X-Frame-Options');

  /* 验证独立空库 autoSeed=false 下的 /api/setup/initialize 流程 */
  const setupDb = createCampusServer({ dbPath: ':memory:', autoSeed: false });
  try {
    const { handleApiRequest } = await import('../src/app.js');
    const stBefore = await handleApiRequest(new Request('http://127.0.0.1:8788/api/setup/status'), { DB: setupDb.db, AUTO_SEED: 'false' });
    assert.equal((await stBefore.json()).data.initialized, false, '未初始化空库应返回 initialized=false');
    const initRes = await handleApiRequest(
      new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminStudentId: '20260001', adminPassword: 'strongpassword123', siteName: '新校园' })
      }),
      { DB: setupDb.db, AUTO_SEED: 'false' }
    );
    assert.equal(initRes.status, 200, '首次 /api/setup/initialize 应成功');
    const initDup = await handleApiRequest(
      new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminStudentId: '20260002', adminPassword: 'strongpassword123' })
      }),
      { DB: setupDb.db, AUTO_SEED: 'false' }
    );
    assert.equal(initDup.status, 409, '重复 /api/setup/initialize 应返回 409');
  } finally {
    setupDb.db.close();
  }

  pass('静态文件安全拦截、CSRF 校验、越权拦截、并发原子性与安全审计回归通过');

  /* 4c. 安全审计 11 项加固专项回归测试（H-01~H-03、M-01~M-05、L-01~L-03） */
  // H-01: Pass-the-Hash 防护（禁止用数据库中的 session.token 哈希直接作为 Cookie 登录）
  const stuSessRow = await db.prepare('SELECT token FROM session ORDER BY created_at DESC LIMIT 1').first();
  assert.ok(stuSessRow && stuSessRow.token, '数据库应存在已哈希的 session 记录');
  const pthRes = await api('/api/auth/get-session', { cookie: `rippling_session=${stuSessRow.token}` });
  assert.equal(pthRes.json.data.session, null, 'H-01: 数据库哈希值不得直接通过 resolveSession');

  // H-02: Node 模式默认剥离客户端伪造的 CF-Connecting-IP
  const spoofIpLogin = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.99' },
    body: JSON.stringify({ account: '20240001', password: 'admin123456' })
  });
  assert.equal(spoofIpLogin.status, 200);
  const latestSessIp = await db.prepare('SELECT ip_address FROM session ORDER BY created_at DESC LIMIT 1').first();
  assert.notEqual(latestSessIp?.ip_address, '203.0.113.99', 'H-02: Node 模式必须剥离伪造的 CF-Connecting-IP');

  // H-03: SETUP_TOKEN 校验
  const tokenSetupDb = createCampusServer({ dbPath: ':memory:', autoSeed: false, setupToken: 'secret-setup-123' });
  try {
    const { handleApiRequest } = await import('../src/app.js');
    const noTokenRes = await handleApiRequest(
      new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminStudentId: '20260001', adminPassword: 'strongpassword123' })
      }),
      { DB: tokenSetupDb.db, AUTO_SEED: 'false', SETUP_TOKEN: 'secret-setup-123' }
    );
    assert.equal(noTokenRes.status, 403, 'H-03: 配置 SETUP_TOKEN 时未提供令牌必须返回 403');
    const okTokenRes = await handleApiRequest(
      new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-setup-token': 'secret-setup-123' },
        body: JSON.stringify({ adminStudentId: '20260001', adminPassword: 'strongpassword123' })
      }),
      { DB: tokenSetupDb.db, AUTO_SEED: 'false', SETUP_TOKEN: 'secret-setup-123' }
    );
    assert.equal(okTokenRes.status, 200, 'H-03: 提供正确 x-setup-token 应允许初始化');
  } finally {
    tokenSetupDb.db.close();
  }

  // M-01: 公开接口不泄露发帖人与评论者学号
  const pubRec = await api('/api/recommend');
  const pubPost = pubRec.json.data.items.find((p) => !p.author.isAnonymous);
  assert.ok(pubPost && !('studentId' in pubPost.author), 'M-01: /api/recommend 不得暴露 author.studentId');
  const pubDetail = await api(`/api/post?id=${encodeURIComponent(createdId)}`);
  assert.ok(!('studentId' in pubDetail.json.data.author), 'M-01: /api/post 不得暴露 author.studentId');
  const pubCmts = await api(`/api/post/comments?postId=${encodeURIComponent(createdId)}`);
  assert.ok(pubCmts.json.data.items.length > 0 && !('studentId' in pubCmts.json.data.items[0].author), 'M-01: /api/post/comments 不得暴露 author.studentId');

  // M-02: CSRF Sec-Fetch-Site / Referer / JSON Content-Type / TRUST_PROXY HTTPS
  const crossSiteRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site', Cookie: stuCookie }
  });
  assert.equal(crossSiteRes.status, 403, 'M-02: Sec-Fetch-Site: cross-site 必须返回 403');
  const sameSiteRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site', Cookie: stuCookie }
  });
  assert.equal(sameSiteRes.status, 403, 'M-02: 未授信 same-site 必须返回 403');
  const badRefRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'https://evil.example/form', Cookie: stuCookie }
  });
  assert.equal(badRefRes.status, 403, 'M-02: 非法 Referer 必须返回 403');
  const textPlainRes = await fetch(`${BASE}/api/post`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Cookie: stuCookie },
    body: JSON.stringify({ title: 'csrf', content: 'csrf' })
  });
  assert.equal(textPlainRes.status, 415, 'M-02: 非 application/json 写请求必须返回 415');

  const proxySrv = createCampusServer({ dbPath: ':memory:', trustProxy: true });
  await new Promise((r) => proxySrv.server.listen(0, '127.0.0.1', r));
  try {
    const pPort = proxySrv.server.address().port;
    const httpsStatic = await fetch(`http://127.0.0.1:${pPort}/index.html`, {
      headers: { 'X-Forwarded-Proto': 'https' }
    });
    assert.ok(httpsStatic.headers.get('strict-transport-security'), 'M-02/M-05: 反代 HTTPS 静态响应应附带 HSTS');
  } finally {
    await new Promise((r) => proxySrv.server.close(r));
    proxySrv.db.close();
  }

  // M-03: 畸形/过短邮箱校验与不同域名邮箱防碰撞
  const shortEmailReg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '短邮箱', account: 'a@b.c', password: 'password123' }
  });
  assert.equal(shortEmailReg.status, 400, 'M-03: 过短邮箱前缀 a@b.c 必须被拒绝');
  const multiAtReg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '多At', account: 'abcd@ef@gh.edu.cn', password: 'password123' }
  });
  assert.equal(multiAtReg.status, 400, 'M-03: 多 @ 畸形邮箱必须被拒绝');
  const deptReg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '计算机系', account: 'bob2026@cs.edu.cn', password: 'password123' }
  });
  assert.equal(deptReg.status, 200);
  const deptCollisionLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { account: 'bob2026@math.edu.cn', password: 'password123' }
  });
  assert.equal(deptCollisionLogin.status, 401, 'M-03: 不同院系邮箱不得碰撞登录到已有账号');

  // M-05: API Cache-Control: no-store / nosniff 与静态 CSP
  assert.ok((boot.headers.get('cache-control') || '').includes('no-store'), 'M-05: /api/bootstrap 应返回 Cache-Control: no-store');
  assert.equal(boot.headers.get('x-content-type-options'), 'nosniff', 'M-05: API 响应应返回 X-Content-Type-Options: nosniff');
  const indexStatic = await fetch(`${BASE}/index.html`);
  assert.ok((indexStatic.headers.get('content-security-policy') || '').includes("object-src 'none'"), 'M-05: 静态页面应附带 CSP');

  // L-01: sanitizeRegexPattern ReDoS 防护
  const { normalizeConfig } = await import('../src/db/config.js');
  assert.notEqual(normalizeConfig({ studentIdPattern: '((a+))+' }).studentIdPattern, '((a+))+', 'L-01: 嵌套分组 ReDoS 正则必须回退');
  assert.notEqual(normalizeConfig({ studentIdPattern: '(a|a)+' }).studentIdPattern, '(a|a)+', 'L-01: 带量词分组 ReDoS 正则必须回退');

  // L-02 & H-03: 密码长度 >= 8、改密吊销其余会话、单用户并发会话上限 10
  const weakPwdReg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: '弱密码', account: 'weak2026', password: '123456' }
  });
  assert.equal(weakPwdReg.status, 400, 'L-02: 低于 8 位密码注册必须返回 400');

  const bobSess1 = deptReg.setCookie;
  const bobLogin2 = await api('/api/auth/login', { method: 'POST', body: { account: 'bob2026@cs.edu.cn', password: 'password123' } });
  const bobSess2 = bobLogin2.setCookie;
  const badPwdChange = await api('/api/auth/password', {
    method: 'POST',
    cookie: bobSess1,
    body: { oldPassword: 'wrongpassword', newPassword: 'newpassword123' }
  });
  assert.equal(badPwdChange.status, 401, 'H-03: 原密码错误时改密返回 401');
  const okPwdChange = await api('/api/auth/password', {
    method: 'POST',
    cookie: bobSess1,
    body: { oldPassword: 'password123', newPassword: 'newpassword123' }
  });
  assert.equal(okPwdChange.status, 200, 'H-03: 改密成功返回 200');
  const bobSess2Check = await api('/api/auth/get-session', { cookie: bobSess2 });
  assert.equal(bobSess2Check.json.data.session, null, 'H-03: 改密后其余设备会话必须被吊销');
  const bobOldSess1Check = await api('/api/auth/get-session', { cookie: bobSess1 });
  assert.equal(bobOldSess1Check.json.data.session, null, 'H-03: 改密后旧当前会话令牌必须轮换失效');
  assert.ok(okPwdChange.setCookie, 'H-03: 改密后应下发新的轮换会话 Cookie');
  const bobSess1Check = await api('/api/auth/get-session', { cookie: okPwdChange.setCookie });
  assert.ok(bobSess1Check.json.data.session, 'H-03: 改密后新轮换会话保持有效');

  let latestBobCookie = bobSess1;
  for (let i = 0; i < 12; i += 1) {
    const r = await api('/api/auth/login', { method: 'POST', body: { account: 'bob2026@cs.edu.cn', password: 'newpassword123' } });
    assert.equal(r.status, 200);
    latestBobCookie = r.setCookie;
  }
  const bobUserRow = await db.prepare("SELECT id FROM user WHERE email = 'bob2026@cs.edu.cn'").first();
  const bobSessCount = await db.prepare('SELECT COUNT(*) AS c FROM session WHERE user_id = ?').bind(bobUserRow.id).first();
  assert.ok(Number(bobSessCount?.c || 0) <= 10, 'L-02: 单用户活跃会话数不得超过 10');

  // M-04: 写接口限流与账号失败锁定
  let hitWriteLimit = false;
  for (let i = 0; i < 12; i += 1) {
    const pr = await api('/api/post', {
      method: 'POST',
      cookie: latestBobCookie,
      body: { block: 'discussion', title: `限流测试 ${i}`, content: '测试写接口频率限制' }
    });
    if (pr.status === 429) {
      hitWriteLimit = true;
      break;
    }
  }
  assert.equal(hitWriteLimit, true, 'M-04: 发帖接口连续超出阈值应触发 429 限流');

  for (let i = 0; i < 5; i += 1) {
    await api('/api/auth/login', { method: 'POST', body: { account: 'bob2026@cs.edu.cn', password: 'badpassword' } });
  }
  const lockedRes = await api('/api/auth/login', { method: 'POST', body: { account: 'bob2026@cs.edu.cn', password: 'newpassword123' } });
  assert.equal(lockedRes.status, 429, 'M-04: 连续失败 5 次后账号维度应触发 429 退避锁定');

  // L-03: post.html 外链图片仅允许 https:// 且带 referrerpolicy="no-referrer"
  const postHtmlSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'post.html'), 'utf8');
  assert.ok(postHtmlSrc.includes('referrerpolicy="no-referrer"'), 'L-03: post.html 媒体图片必须设置 referrerpolicy="no-referrer"');
  assert.ok(postHtmlSrc.includes('/^(https:\\/\\/|\\/(?!\\/))/'), 'L-03: post.html 媒体图片仅允许 https:// 或站内相对路径');

  pass('安全审计 11 项加固回归测试全部通过');

  /* 4b. Markdown 文章发布与违禁词审核全链路验收 */
  const mdUserReg = await api('/api/auth/register', {
    method: 'POST',
    body: { nickname: 'Markdown作者', account: '20240888', password: 'password123' }
  });
  assert.equal(mdUserReg.status, 200);
  const mdCookie = mdUserReg.setCookie;

  const adminLoginFw = await api('/api/auth/login', {
    method: 'POST',
    body: { account: '20240001', password: 'admin123456' }
  });
  assert.equal(adminLoginFw.status, 200);
  const fwAdminCookie = adminLoginFw.setCookie;

  // 管理员新增脱敏词 & 拦截词 & 转审词
  const fwAddRes = await api('/api/admin/forbidden-words', {
    method: 'POST',
    cookie: fwAdminCookie,
    body: { words: '自动脱敏词, 严禁广告词', category: 'spam', action: 'replace' }
  });
  assert.equal(fwAddRes.status, 200);
  assert.equal(fwAddRes.json.data.added, 2);

  const fwListRes = await api('/api/admin/forbidden-words', { cookie: fwAdminCookie });
  assert.equal(fwListRes.status, 200);
  const maskItem = fwListRes.json.data.items.find((x) => x.word === '严禁广告词');
  assert.ok(maskItem, '违禁词列表应包含新增词条');

  // 将「严禁广告词」策略调整为 block
  const fwPatchRes = await api('/api/admin/forbidden-words', {
    method: 'PATCH',
    cookie: fwAdminCookie,
    body: { id: maskItem.id, action: 'block', isEnabled: true }
  });
  assert.equal(fwPatchRes.status, 200);
  assert.equal(fwPatchRes.json.data.action, 'block');

  // 1) 命中 block 策略（含插空变形 "代 考"）直接拦截 400
  const blockedPost = await api('/api/post', {
    method: 'POST',
    cookie: mdCookie,
    body: { block: 'discussion', title: '测试拦截', content: '这里包含 代 考 变形违禁词' }
  });
  assert.equal(blockedPost.status, 400);
  assert.equal(blockedPost.json.error.code, 'FORBIDDEN_WORD');

  // 2) 命中 review 策略（违禁测试词）自动进入 pending 人工审核
  const reviewPost = await api('/api/post', {
    method: 'POST',
    cookie: mdCookie,
    body: { block: 'discussion', title: '敏感词转审测试', content: '正文触发违禁测试词进入人工审核' }
  });
  assert.equal(reviewPost.status, 200);
  assert.equal(reviewPost.json.data.status, 'pending');
  assert.equal(reviewPost.json.data.needsReview, true);
  assert.ok(String(reviewPost.json.data.reviewReason || '').includes('违禁测试词'));

  // 3) 命中 replace 策略（自动脱敏词）自动替换为 *** 后发布
  const mdContent = [
    '## 实验报告整理',
    '',
    '这里是 **加粗重点** 与 `inlineCode()`，以及 [恶意链接](javascript:alert(1))。',
    '',
    '> 引用提示：自动脱敏词 会被隐藏。',
    '',
    '- 列表项一',
    '- [x] 已完成校对',
    '',
    '```js',
    'console.log("hello markdown");',
    '```'
  ].join('\n');
  const mdPostRes = await api('/api/post', {
    method: 'POST',
    cookie: mdCookie,
    body: { block: 'discussion', title: 'Markdown 文章发布测试', content: mdContent }
  });
  assert.equal(mdPostRes.status, 200);
  assert.equal(mdPostRes.json.data.status, 'published');
  assert.equal(mdPostRes.json.data.sanitized, true);
  assert.ok(!mdPostRes.json.data.content.includes('自动脱敏词'), 'replace 策略应将违禁词替换为 ***');
  assert.ok(mdPostRes.json.data.content.includes('***'));
  const mdPostId = mdPostRes.json.data.id;

  // 4) 评论违禁词拦截
  const badComment = await api('/api/post/comments', {
    method: 'POST',
    cookie: mdCookie,
    body: { postId: mdPostId, content: '评论区也不能发代考信息' }
  });
  assert.equal(badComment.status, 400);
  assert.equal(badComment.json.error.code, 'FORBIDDEN_WORD');

  // 5) 违禁词测试接口 + 删除测试词
  const fwTestRes = await api('/api/admin/forbidden-words/test', {
    method: 'POST',
    cookie: fwAdminCookie,
    body: { content: '包含严禁广告词的文本' }
  });
  assert.equal(fwTestRes.status, 200);
  assert.equal(fwTestRes.json.data.decision, 'block');

  const fwDelRes = await api(`/api/admin/forbidden-words?id=${encodeURIComponent(maskItem.id)}`, {
    method: 'DELETE',
    cookie: fwAdminCookie
  });
  assert.equal(fwDelRes.status, 200);

  pass('Markdown 文章发布与违禁词三态审核（拦截 / 转审 / 脱敏）全链路通过');

  /* 4c. 健康检查与公共聊天室（房间/消息收发/引用/游标分页/违禁词/撤回）全链路验收 */
  const healthRes = await api('/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json.data.status, 'ok');
  assert.ok(healthRes.json.data.time);

  const roomsRes = await api('/api/chat/rooms');
  assert.equal(roomsRes.status, 200);
  const roomIds = (roomsRes.json.data.rooms || []).map((r) => r.id);
  assert.deepEqual(roomIds, ['public', 'study', 'life']);

  const badRoomRes = await api('/api/chat/messages?room=nonexistent');
  assert.equal(badRoomRes.status, 404);

  const unauthChatPost = await api('/api/chat/messages', {
    method: 'POST',
    body: { room: 'public', content: '未登录发言应被拦截' }
  });
  assert.equal(unauthChatPost.status, 401);

  const chatMsg1 = await api('/api/chat/messages', {
    method: 'POST',
    cookie: stuCookie,
    body: { room: 'public', content: '聊天室第一条测试消息' }
  });
  assert.equal(chatMsg1.status, 200);
  const msg1 = chatMsg1.json.data.message;
  assert.equal(msg1.roomId, 'public');

  await new Promise((r) => setTimeout(r, 5));
  const chatMsg2 = await api('/api/chat/messages', {
    method: 'POST',
    cookie: stuCookie,
    body: { room: 'public', content: '引用第一条消息的回复', replyToId: msg1.id }
  });
  assert.equal(chatMsg2.status, 200);
  const msg2 = chatMsg2.json.data.message;
  assert.equal(msg2.replyTo?.id, msg1.id);

  await new Promise((r) => setTimeout(r, 5));
  const chatMsg3 = await api('/api/chat/messages', {
    method: 'POST',
    cookie: stuCookie,
    body: { room: 'public', content: '包含自动脱敏词的聊天内容' }
  });
  assert.equal(chatMsg3.status, 200);
  const msg3 = chatMsg3.json.data.message;
  assert.ok(!msg3.content.includes('自动脱敏词'), '聊天室 replace 策略应将违禁词替换为 ***');
  assert.ok(msg3.content.includes('***'));

  const chatBlocked = await api('/api/chat/messages', {
    method: 'POST',
    cookie: stuCookie,
    body: { room: 'public', content: '聊天室发 代 考 违禁词' }
  });
  assert.equal(chatBlocked.status, 400);
  assert.equal(chatBlocked.json.error?.code, 'FORBIDDEN_WORD');

  const chatAfter = await api(`/api/chat/messages?room=public&after=${encodeURIComponent(msg1.createdAt)}&afterId=${encodeURIComponent(msg1.id)}`);
  assert.equal(chatAfter.status, 200);
  const afterIds = (chatAfter.json.data.messages || []).map((m) => m.id);
  assert.ok(!afterIds.includes(msg1.id), 'after 游标不应包含基准消息本身');
  assert.ok(afterIds.includes(msg2.id) && afterIds.includes(msg3.id), 'after 游标应返回后续新消息');

  const chatBefore = await api(`/api/chat/messages?room=public&before=${encodeURIComponent(msg3.createdAt)}&beforeId=${encodeURIComponent(msg3.id)}&limit=1`);
  assert.equal(chatBefore.status, 200);
  assert.equal(chatBefore.json.data.messages.length, 1);
  assert.equal(chatBefore.json.data.messages[0].id, msg2.id, 'before 游标应向前拉取最近 1 条历史消息');
  assert.equal(chatBefore.json.data.hasMore, true);

  const forbidChatDel = await api(`/api/chat/messages?id=${encodeURIComponent(msg1.id)}`, {
    method: 'DELETE',
    cookie: mdCookie
  });
  assert.equal(forbidChatDel.status, 403, '他人不得撤回其他用户的聊天消息');

  const selfChatDel = await api(`/api/chat/messages?id=${encodeURIComponent(msg1.id)}`, {
    method: 'DELETE',
    cookie: stuCookie
  });
  assert.equal(selfChatDel.status, 200);
  assert.equal(selfChatDel.json.data.deleted, true);

  const adminChatDel = await api('/api/chat/messages', {
    method: 'DELETE',
    cookie: fwAdminCookie,
    body: { id: msg2.id }
  });
  assert.equal(adminChatDel.status, 200);

  const dupChatDel = await api(`/api/chat/messages?id=${encodeURIComponent(msg1.id)}`, {
    method: 'DELETE',
    cookie: stuCookie
  });
  assert.equal(dupChatDel.status, 404);

  const chatListAfterDel = await api('/api/chat/messages?room=public');
  const remainingIds = new Set((chatListAfterDel.json.data.messages || []).map((m) => m.id));
  assert.ok(!remainingIds.has(msg1.id) && !remainingIds.has(msg2.id) && remainingIds.has(msg3.id));

  pass('/api/health 与 /api/chat 房间、消息收发、引用、分页、违禁词与撤回全链路通过');

  /* 5. 无头浏览器端到端验证与截图 */
  const defaultScratchOut = path.join(os.tmpdir(), 'rippling-e2e-shots');
  const scratchOut = process.env.E2E_SCREENSHOT_DIR || defaultScratchOut;
  const chromeCandidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  const chromePath = chromeCandidates.find((p) => fs.existsSync(p)) || '';
  if (!chromePath) {
    if (process.env.REQUIRE_E2E === '1') {
      throw new Error('REQUIRE_E2E=1 但未找到可用的 Chrome/Chromium 可执行文件');
    }
    console.warn('[verify-fullstack] 未找到 Chrome/Chromium，跳过无头浏览器 E2E 测试（可通过 CHROME_PATH 指定）。');
  }
  if (chromePath) {
    fs.mkdirSync(scratchOut, { recursive: true });
    const debugPort = 9400 + Math.floor(Math.random() * 300);
    const userDataDir = path.join(os.tmpdir(), `chrome-e2e-${Date.now()}`);
    const proc = spawn(chromePath, [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-first-run',
      '--hide-scrollbars',
      'about:blank'
    ], { stdio: 'ignore' });

    let ws = null;
    try {
      let targets = null;
      for (let i = 0; i < 40; i += 1) {
        try {
          const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
          if (r.ok) {
            targets = await r.json();
            break;
          }
        } catch {
          // wait for CDP endpoint
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      const pageTarget = Array.isArray(targets) ? targets.find((t) => t.type === 'page') : null;
      assert.ok(pageTarget && pageTarget.webSocketDebuggerUrl, 'Chrome CDP 未能在超时内暴露 page target');
      ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
      await new Promise((r, rej) => {
        ws.onopen = r;
        ws.onerror = rej;
      });

      let idSeq = 0;
      const pend = new Map();
      const pageErrors = [];
      ws.onmessage = (ev) => {
        const d = JSON.parse(ev.data);
        if (d.id && pend.has(d.id)) {
          const { resolve, reject } = pend.get(d.id);
          pend.delete(d.id);
          if (d.error) {
            reject(new Error(d.error.message));
          } else {
            resolve(d.result);
          }
        } else if (d.method === 'Runtime.exceptionThrown') {
          pageErrors.push(d.params.exceptionDetails.text);
        }
      };
      const send = (method, params = {}) => {
        idSeq += 1;
        const id = idSeq;
        ws.send(JSON.stringify({ id, method, params }));
        return new Promise((resolve, reject) => pend.set(id, { resolve, reject }));
      };
      const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        return r.result?.value;
      };
      const shot = async (name) => {
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(scratchOut, name), Buffer.from(data, 'base64'));
      };
      const goto = async (url) => {
        const p = new Promise((resolve) => {
          const fn = (ev) => {
            if (JSON.parse(ev.data).method === 'Page.loadEventFired') {
              ws.removeEventListener('message', fn);
              resolve();
            }
          };
          ws.addEventListener('message', fn);
        });
        await send('Page.navigate', { url });
        await p;
        await new Promise((r) => setTimeout(r, 320));
      };

      await send('Page.enable');
      await send('Runtime.enable');

      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 2, mobile: false });
      await goto(`${BASE}/index.html`);
      await shot('final-index.png');

      // 打开原地登录弹窗 -> 验证只显示登录表单，不显示注册表单
      await evalJs(`document.querySelector('[data-auth-open="login"]').click()`);
      await new Promise((r) => setTimeout(r, 120));
      const loginVis = await evalJs(`({
        loginDisplay: getComputedStyle(document.getElementById('authLoginForm')).display,
        regDisplay: getComputedStyle(document.getElementById('authRegisterForm')).display
      })`);
      assert.equal(loginVis.loginDisplay, 'flex');
      assert.equal(loginVis.regDisplay, 'none');
      await shot('final-login-modal.png');

      // 原地切换至注册表单 -> 验证只显示注册表单，且不跳页
      await evalJs(`document.getElementById('authSwitchBtn').click()`);
      await new Promise((r) => setTimeout(r, 120));
      const regVis = await evalJs(`({
        path: location.pathname,
        loginDisplay: getComputedStyle(document.getElementById('authLoginForm')).display,
        regDisplay: getComputedStyle(document.getElementById('authRegisterForm')).display
      })`);
      assert.equal(regVis.path, '/index.html');
      assert.equal(regVis.loginDisplay, 'none');
      assert.equal(regVis.regDisplay, 'flex');
      await shot('final-register-modal.png');

      // 切回登录并点击一键填充站长账号登录
      await evalJs(`document.getElementById('authSwitchBtn').click()`);
      await new Promise((r) => setTimeout(r, 80));
      await evalJs(`document.getElementById('authNote').click(); document.getElementById('loginSubmitBtn').click();`);
      await new Promise((r) => setTimeout(r, 350));
      const loggedInSlot = await evalJs(`document.querySelector('[data-auth-slot]').textContent`);
      assert.ok(loggedInSlot.includes('站长'), '原地登录后顶栏已实时切换为站长胶囊');

      // 访问管理后台 -> 验证真实 SQLite 统计与队列已渲染
      await goto(`${BASE}/admin.html`);
      const kpiUsers = await evalJs(`document.getElementById('kpiUsers').textContent`);
      const dbUserCount = await db.prepare('SELECT COUNT(*) AS c FROM user').first();
      assert.equal(kpiUsers, String(dbUserCount.c), '管理后台实时加载 SQLite 注册成员数');
      await shot('final-admin-live.png');

      await evalJs(`window.Prefs.setTheme('dark')`);
      await new Promise((r) => setTimeout(r, 120));
      await shot('final-admin-dark-live.png');
      await evalJs(`window.Prefs.resetTheme()`);

      // 验证后台审核列表标题已链接到 /post/:id 且违禁词库已渲染
      const adminPostHref = await evalJs(`document.querySelector('#queueTbody .cell-title a')?.getAttribute('href') || ''`);
      assert.ok(adminPostHref.startsWith('/post/'), '管理后台审核列表标题可直接点开 /post/:id 预览');
      const fwRowsCount = await evalJs(`document.querySelectorAll('#fwTbody tr').length`);
      assert.ok(fwRowsCount >= 1, '管理后台违禁词库表格已真实渲染');

      // 验证 Markdown 文章详情页真实渲染与 XSS 链接拦截
      await goto(`${BASE}/post/${encodeURIComponent(mdPostId)}`);
      const mdDom = await evalJs(`({
        hasH2: Boolean(document.querySelector('#postBody h2')),
        hasStrong: Boolean(document.querySelector('#postBody strong')),
        hasPre: Boolean(document.querySelector('#postBody pre code')),
        hasJsHref: Boolean(document.querySelector('#postBody a[href^="javascript:"]'))
      })`);
      assert.equal(mdDom.hasH2, true, 'Markdown 二级标题已渲染为 <h2>');
      assert.equal(mdDom.hasStrong, true, 'Markdown 加粗已渲染为 <strong>');
      assert.equal(mdDom.hasPre, true, 'Markdown 代码块已渲染为 <pre><code>');
      assert.equal(mdDom.hasJsHref, false, 'Markdown 必须拦截 javascript: 危险链接');

      // 返回广场验证不再使用帖子详情弹窗、测试前端每日签到落盘，并验证发帖草稿发布后不会因页面卸载复活
      await goto(`${BASE}/index.html`);
      const hasDetailDialog = await evalJs(`Boolean(document.getElementById('postDetailDialog'))`);
      assert.equal(hasDetailDialog, false, '首页已移除 #postDetailDialog 看帖弹窗');
      const firstPostHref = await evalJs(`document.querySelector('.post-title-link')?.getAttribute('href') || ''`);
      assert.ok(firstPostHref.startsWith('/post/'), '帖子标题使用语义化 /post/:id 链接');

      // 点击侧栏签到按钮 -> 验证签到成功且 bootstrap 本地快照同步更新、无运行时错误
      await evalJs(`document.getElementById('sideCheckinBtn')?.click()`);
      await new Promise((r) => setTimeout(r, 350));
      const checkinUi = await evalJs(`({
        btnText: document.getElementById('sideCheckinBtn')?.textContent?.trim() || '',
        disabled: Boolean(document.getElementById('sideCheckinBtn')?.disabled),
        snapChecked: Boolean(JSON.parse(localStorage.getItem('rippling.bootstrap.v1') || '{}')?.session?.user?.checkedInToday)
      })`);
      assert.equal(checkinUi.disabled, true, '前端点击签到后按钮应立即置灰');
      assert.equal(checkinUi.btnText, '今日已签到');
      assert.equal(checkinUi.snapChecked, true, '前端签到后本地 bootstrap 快照必须持久化 checkedInToday=true');

      // 访问独立发帖页 /compose -> 验证草稿自动暂存与发布跳转后草稿彻底清除（不被 beforeunload/pagehide 重新写回）
      await goto(`${BASE}/compose`);
      await evalJs(`(() => {
        const t = document.getElementById('postTitleInput');
        const c = document.getElementById('postContentInput');
        t.value = 'E2E 草稿持久化与发布清理测试';
        t.dispatchEvent(new Event('input', { bubbles: true }));
        c.value = '测试发帖成功后卸载页面不会把已发布草稿写回 localStorage。';
        c.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('saveDraftBtn').click();
      })()`);
      const draftSavedBefore = await evalJs(`Boolean(localStorage.getItem('rippling.compose.draft.v1'))`);
      assert.equal(draftSavedBefore, true, '发帖前草稿应成功暂存到 localStorage');

      const navAfterSubmit = new Promise((resolve) => {
        const fn = (ev) => {
          if (JSON.parse(ev.data).method === 'Page.loadEventFired') {
            ws.removeEventListener('message', fn);
            resolve();
          }
        };
        ws.addEventListener('message', fn);
      });
      await evalJs(`document.getElementById('submitPostBtn').click()`);
      await navAfterSubmit;
      await new Promise((r) => setTimeout(r, 320));
      const afterComposeSubmit = await evalJs(`({
        path: location.pathname,
        leftoverDraft: localStorage.getItem('rippling.compose.draft.v1'),
        hasNewPostInFeed: document.body.textContent.includes('E2E 草稿持久化与发布清理测试')
      })`);
      assert.equal(afterComposeSubmit.path, '/index.html');
      assert.equal(afterComposeSubmit.leftoverDraft, null, '发帖成功跳转后 localStorage 草稿必须彻底清除，不得复活');
      assert.equal(afterComposeSubmit.hasNewPostInFeed, true, '发帖成功返回广场后应绕过旧缓存立即展示新发布的帖子');

      // 访问独立帖子详情页 -> 验证正文、评论列表、复制链接与置顶按钮
      await goto(`${BASE}/post/${encodeURIComponent(createdId)}`);
      const detailCheck = await evalJs(`({
        path: location.pathname,
        title: document.getElementById('postTitle')?.textContent || '',
        pinHidden: document.getElementById('pinBtn')?.hidden,
        cmtTotal: document.getElementById('commentsTotalBadge')?.textContent || ''
      })`);
      assert.equal(detailCheck.path, `/post/${createdId}`);
      assert.equal(detailCheck.title, '线性代数期末真题整理分享');
      assert.equal(detailCheck.pinHidden, false, '管理员在独立详情页可见置顶按钮');
      assert.equal(detailCheck.cmtTotal, '4', '独立详情页显示完整评论总数');
      await shot('final-post-detail.png');

      // 390px 移动端视口截图（广场 + 独立帖子详情页）
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await goto(`${BASE}/post/${encodeURIComponent(createdId)}`);
      const postNoOverflow = await evalJs(`document.documentElement.scrollWidth <= window.innerWidth`);
      assert.equal(postNoOverflow, true, '390px 移动端帖子详情页无水平溢出');
      await shot('final-post-detail-390.png');

      await goto(`${BASE}/index.html`);
      const noOverflow = await evalJs(`document.documentElement.scrollWidth <= window.innerWidth`);
      assert.equal(noOverflow, true);
      await shot('final-index-390.png');

      assert.equal(pageErrors.length, 0, `全流程零前端运行时异常: ${pageErrors.join(' | ')}`);
      pass('无头 Chrome 端到端交互、原地弹窗切换与多视口渲染验收通过');
    } finally {
      try {
        if (ws) ws.close();
      } catch {
        // ignore close error
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore kill error
            }
            resolve();
          }, 3000);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            proc.kill();
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      if (!process.env.E2E_SCREENSHOT_DIR) {
        try {
          fs.rmSync(scratchOut, { recursive: true, force: true });
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  /* 12. betterLog：IP 访问归纳与 5 次/秒限流校验 */
  {
    const rateSrv = createCampusServer({ dbPath: ':memory:', ipRateLimit: 5 });
    await new Promise((r) => rateSrv.server.listen(0, '127.0.0.1', r));
    try {
      const rPort = rateSrv.server.address().port;
      const rBase = `http://127.0.0.1:${rPort}`;
      const loginRes = await fetch(`${rBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: '20240001', password: 'admin123456' })
      });
      assert.equal(loginRes.status, 200);
      const adminRateCookie = cookieHeader(loginRes.headers.get('set-cookie'));

      // 同 1 秒窗口内前 5 次（含上面 loginRes 共 5 次）应放行，第 6 次必须触发 429
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${rBase}/api/bootstrap`);
        assert.equal(res.status, 200, `第 ${i + 2} 次请求应放行`);
      }
      const blockedRes = await fetch(`${rBase}/api/bootstrap`);
      assert.equal(blockedRes.status, 429, '同一 IP 1 秒内第 6 次请求必须返回 429');
      const blockedJson = await blockedRes.json();
      assert.equal(blockedJson.error?.code, 'RATE_LIMITED');
      assert.equal(blockedRes.headers.get('retry-after'), '1');

      // 等待时间窗重置后恢复正常，并校验后台 IP 归纳统计
      await new Promise((r) => setTimeout(r, 1100));
      const ipLogsRes = await fetch(`${rBase}/api/admin/ip-logs`, {
        headers: { Cookie: adminRateCookie }
      });
      assert.equal(ipLogsRes.status, 200);
      const ipLogsJson = await ipLogsRes.json();
      assert.equal(ipLogsJson.data.stats.rateLimitPerSec, 5);
      assert.equal(ipLogsJson.data.stats.uniqueIps, 1, '同一 IP 多次访问应归纳为 1 条记录');
      const entry = ipLogsJson.data.items[0];
      assert.equal(entry.ip, '127.0.0.1');
      assert.ok(entry.hitCount >= 7, '应累计记录所有请求次数');
      assert.ok(entry.blockedCount >= 1, '应累计记录被限流拦截次数');
      pass('betterLog：后台 IP 归纳统计与每 IP 5 次/秒请求限制全部通过');
    } finally {
      await new Promise((r) => rateSrv.server.close(r));
      rateSrv.db.close();
    }
  }

  /* 13. 等级系统、共存称号（Lv1~Lv6 + Admin/Ownner/Banned）与每日签到系统校验 */
  {
    const guestChk = await api('/api/checkin/status');
    assert.equal(guestChk.status, 401, '未登录不可查询签到状态');

    const regChk = await api('/api/auth/register', {
      method: 'POST',
      body: { nickname: '签到测试员', account: '20240777', password: 'password123' }
    });
    assert.equal(regChk.status, 200);
    const chkCookie = regChk.setCookie;
    assert.deepEqual(regChk.json.data.user.titles, ['Lv1']);

    const chk1 = await api('/api/checkin', { method: 'POST', cookie: chkCookie, body: {} });
    assert.equal(chk1.status, 200);
    assert.equal(chk1.json.data.checkedInToday, true);
    assert.equal(chk1.json.data.streak, 1);
    assert.equal(chk1.json.data.expGained, 15);
    assert.equal(chk1.json.data.levelInfo.exp, 15);
    assert.ok(chk1.json.data.todayLuck >= 1 && chk1.json.data.todayLuck <= 100, '签到应抽取 1~100 今日幸运值');
    assert.ok(typeof chk1.json.data.dailyQuote === 'string' && chk1.json.data.dailyQuote.length > 0, '签到应生成每日一言');
    assert.deepEqual(chk1.json.data.titles.titles, ['Lv1']);

    const chkStatus = await api('/api/checkin/status', { cookie: chkCookie });
    assert.equal(chkStatus.status, 200);
    assert.equal(chkStatus.json.data.todayLuck, chk1.json.data.todayLuck, '同日幸运值应固定不变');
    assert.equal(chkStatus.json.data.dailyQuote, chk1.json.data.dailyQuote, '同日每日一言应固定不变');

    const chkDup = await api('/api/checkin', { method: 'POST', cookie: chkCookie, body: {} });
    assert.equal(chkDup.status, 409, '同日重复签到必须返回 409');
    assert.equal(chkDup.json.error?.code, 'ALREADY_CHECKED_IN');

    /* 发帖 +10 EXP、评论 +5 EXP，累计到 30 EXP；管理员调整称号为 Admin + Lv4 共存 */
    const chkPost = await api('/api/post', {
      method: 'POST',
      cookie: chkCookie,
      body: { block: 'discussion', title: '签到经验测试帖', content: '测试发帖经验奖励', isAnonymous: false }
    });
    assert.equal(chkPost.status, 200);
    assert.deepEqual(chkPost.json.data.author.titles, ['Lv1']);

    const adminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { account: '20240001', password: 'admin123456' }
    });
    assert.equal(adminLogin.status, 200);
    const admCookie = adminLogin.setCookie;
    assert.deepEqual(adminLogin.json.data.user.titles, ['Lv6', 'Ownner']);

    const usersRes = await api('/api/admin/users?q=20240777', { cookie: admCookie });
    assert.equal(usersRes.status, 200);
    const targetUser = usersRes.json.data.items.find((u) => u.studentId === '20240777');
    assert.ok(targetUser, '管理员应能检索到新注册用户');

    const patchRes = await api('/api/admin/users', {
      method: 'PATCH',
      cookie: admCookie,
      body: { id: targetUser.id, specialTitle: 'Admin', level: 4 }
    });
    assert.equal(patchRes.status, 200);
    assert.deepEqual(patchRes.json.data.titles, ['Lv4', 'Admin'], 'Lv1~Lv6 与 Admin 称号应共存');

    const profAfter = await api(`/api/user/profile?id=${encodeURIComponent(targetUser.id)}`, { cookie: admCookie });
    assert.equal(profAfter.status, 200);
    assert.deepEqual(profAfter.json.data.titles, ['Lv4', 'Admin']);

    /* 验证管理员下调用户等级（Lv4 -> Lv2）能够真实持久化生效，不被旧高经验值覆盖回 Lv4 */
    const demoteRes = await api('/api/admin/users', {
      method: 'PATCH',
      cookie: admCookie,
      body: { id: targetUser.id, specialTitle: null, level: 2 }
    });
    assert.equal(demoteRes.status, 200);
    assert.equal(demoteRes.json.data.level, 2, '管理员下调等级应立即生效为 Lv2');
    assert.deepEqual(demoteRes.json.data.titles, ['Lv2']);
    const profDemoted = await api(`/api/user/profile?id=${encodeURIComponent(targetUser.id)}`, { cookie: admCookie });
    assert.equal(profDemoted.json.data.level, 2, '查询用户资料时下调后的 Lv2 必须持久保持');

    const rejectedBannedTitle = await api('/api/admin/users', {
      method: 'PATCH',
      cookie: admCookie,
      body: { id: targetUser.id, specialTitle: 'Banned', level: 4 }
    });
    assert.equal(rejectedBannedTitle.status, 400, '已移除 Banned 称号，不应再允许授予');

    pass('等级系统（Lv1~Lv6）、共存称号（Admin/Ownner）、每日一言与幸运值全链路通过');
  }
} finally {
  if (server) await new Promise((r) => server.close(r));
  if (db) db.close();
  for (const f of [tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

console.log('\n=== Rippling 全栈验收通过 ===');
for (const c of checks) console.log(`  ✓ ${c}`);
process.exit(0);
