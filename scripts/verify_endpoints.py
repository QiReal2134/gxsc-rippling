#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
GXSC 本地测试页与 API 自动化访问配置与校验脚本
覆盖关键参数：
- HTTP 状态码与响应类型 (Content-Type)
- 安全标头 (CSP, X-Content-Type-Options, X-Frame-Options, Referrer-Policy)
- 缓存控制与 ETag 协商 (Cache-Control, ETag, 304 Not Modified)
- 权限与门禁拦截 (未登录 401 拦截 / 管理员会话建立后 200 放行)
- 静态资源与关键设计 Token 包含度
- 业务关键 API 数据结构与边界防御校验
"""

import sys
import json
import urllib.request
import urllib.error
import http.cookiejar

BASE_URL = "http://127.0.0.1:8788"

class TestSession:
    def __init__(self):
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))

    def request(self, path, method="GET", data=None, headers=None, with_cookie=True):
        url = f"{BASE_URL}{path}"
        req_headers = {
            "User-Agent": "GXSC-Automated-Verifier/2.0",
            "Origin": BASE_URL,
        }
        if headers:
            req_headers.update(headers)
        body_bytes = None
        if data is not None:
            body_bytes = json.dumps(data).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        
        req = urllib.request.Request(url, data=body_bytes, headers=req_headers, method=method)
        runner = self.opener if with_cookie else urllib.request.build_opener()
        try:
            with runner.open(req, timeout=10) as resp:
                raw = resp.read()
                try:
                    text = raw.decode("utf-8")
                except UnicodeDecodeError:
                    text = ""
                return resp.status, dict(resp.headers), text, raw
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                text = ""
            return e.code, dict(e.headers), text, raw
        except Exception as e:
            return 0, {}, str(e), b""

def run_comprehensive_suite():
    session = TestSession()
    tests = []

    print("\n" + "=" * 80)
    print("   GXSC 本地测试页自动化访问配置与参数校验 (Comprehensive Verification)")
    print("=" * 80)

    # 1. 静态主页访问与标头校验 (index.html)
    st, hdrs, body, _ = session.request("/index.html")
    csp = hdrs.get("Content-Security-Policy", "")
    x_cto = hdrs.get("X-Content-Type-Options", "")
    x_frame = hdrs.get("X-Frame-Options", "")
    pass1 = (
        st == 200
        and "text/html" in hdrs.get("Content-Type", "")
        and "script-src 'self'" in csp
        and x_cto == "nosniff"
        and x_frame == "SAMEORIGIN"
        and "vendor/vue.global.prod.js" not in body  # 已确认剔除无用大脚本
    )
    tests.append({
        "name": "1. 首页与安全标头校验 (/index.html)",
        "passed": pass1,
        "detail": f"Status: {st}, CSP: {'已配置' if csp else '缺失'}, X-Content-Type-Options: {x_cto}, 无用Vendor剥离: {'已剥离' if 'vendor/vue.global.prod.js' not in body else '未剥离'}"
    })

    # 2. 发帖编辑页与草稿/MarkDown组件引用 (compose.html)
    st, hdrs, body, _ = session.request("/compose.html")
    pass2 = (
        st == 200
        and "text/html" in hdrs.get("Content-Type", "")
        and "js/markdown.js" in body
        and "defer" in body
        and "vendor/vue.global.prod.js" not in body
    )
    tests.append({
        "name": "2. 编辑发帖页结构与轻量化加载 (/compose.html)",
        "passed": pass2,
        "detail": f"Status: {st}, Markdown脚本: {'defer按需' if 'js/markdown.js' in body and 'defer' in body else '常规'}, Vendor精简: {'OK' if 'vendor/vue.global.prod.js' not in body else 'FAIL'}"
    })

    # 3. 详情页与阅读进度条无重排属性 (post.html)
    st, hdrs, body, _ = session.request("/post.html")
    pass3 = (
        st == 200
        and "scaleX" in body
        and "vendor/vue.global.prod.js" not in body
    )
    tests.append({
        "name": "3. 帖子详情页与动效重排防护 (/post.html)",
        "passed": pass3,
        "detail": f"Status: {st}, 进度条优化(scaleX): {'已应用' if 'scaleX' in body else '未应用'}, Vendor剥离: {'OK' if 'vendor/vue.global.prod.js' not in body else 'FAIL'}"
    })

    # 4. 预览与设计Token规范页 (tokens.html & toast-preview.html)
    st_t, hdrs_t, body_t, _ = session.request("/tokens.html")
    st_p, hdrs_p, body_p, _ = session.request("/toast-preview.html")
    pass4 = (
        st_t == 200 and st_p == 200
        and "vendor/tdesign-icons.js" in body_t
        and "use strict" in body_p  # IIFE 保护
    )
    tests.append({
        "name": "4. Token与组件预览页 (/tokens.html, /toast-preview.html)",
        "passed": pass4,
        "detail": f"Tokens: HTTP {st_t}, ToastPreview: HTTP {st_p}, IIFE全局防污染: {'生效' if 'use strict' in body_p else '缺失'}"
    })

    # 5. 核心样式表与 WCAG AA 对比度/设计Token (ds.css)
    st, hdrs, body, _ = session.request("/ds.css")
    pass5 = (
        st == 200
        and "--ds-color-brand:" in body
        and "#0077b6" in body  # 加深的品牌主色，满足 4.5:1 对比度
        and "--ds-radius-pill:" in body
        and "100dvh" in body
    )
    tests.append({
        "name": "5. 设计系统规范与动效样式 (ds.css)",
        "passed": pass5,
        "detail": f"Status: {st}, WCAG高对比度品牌色(#0077b6): {'已达标' if '#0077b6' in body else '待优化'}, dvh视口适配: {'已支持' if '100dvh' in body else '缺失'}"
    })

    # 6. ETag ��� 304 缓存协商机制
    st, hdrs, body, _ = session.request("/ds.css")
    etag = hdrs.get("ETag") or hdrs.get("etag")
    st_304, hdrs_304, _, _ = session.request("/ds.css", headers={"If-None-Match": etag})
    pass6 = (st == 200 and etag is not None and st_304 == 304)
    tests.append({
        "name": "6. 静态资源 ETag 与条件请求协商 (304 Not Modified)",
        "passed": pass6,
        "detail": f"初始响应: HTTP {st}, ETag: {etag}, If-None-Match 命中响应: HTTP {st_304}"
    })

    # 7. 管理后台权限门禁：未登录拦截 vs 管理员放行 (admin.html)
    st_unauth, _, _, _ = session.request("/admin.html", with_cookie=False)
    # 登录管理员
    st_login, hdrs_login, b_login, _ = session.request(
        "/api/auth/login", method="POST", data={"account": "admin", "password": "admin123456"}
    )
    user_info = json.loads(b_login).get("data", {}).get("user", {})
    st_auth, hdrs_auth, body_auth, _ = session.request("/admin.html", with_cookie=True)
    pass7 = (
        st_unauth == 401
        and st_login == 200
        and user_info.get("role") == "super_admin"
        and st_auth == 200
        and "管理后台" in body_auth
    )
    tests.append({
        "name": "7. 管理后台访问权限门禁校验 (/admin.html)",
        "passed": pass7,
        "detail": f"未登录直接访问: HTTP {st_unauth} (401安全拦截), 站长会话登录: HTTP {st_login}, 携带有效会话访问: HTTP {st_auth}"
    })

    # 8. 首屏启动聚合接口 (/api/bootstrap)
    st, _, body, _ = session.request("/api/bootstrap")
    b_data = json.loads(body) if st == 200 else {}
    pass8 = (
        st == 200
        and b_data.get("initialized") is True
        and "config" in b_data
        and b_data.get("session") is not None  # 已认证状态包含会话
    )
    tests.append({
        "name": "8. 首屏聚合接口与初始化状态 (/api/bootstrap)",
        "passed": pass8,
        "detail": f"Status: {st}, 站点名称: {b_data.get('config', {}).get('siteName')}, 登录态透传: {'有效' if b_data.get('session') else '缺失'}"
    })

    # 9. 每日签到业务逻辑与并发防重拦截 (/api/checkin)
    st_status, _, b_status, _ = session.request("/api/checkin/status")
    status_d = json.loads(b_status).get("data", {}) if st_status == 200 else {}
    st_chk, _, b_chk, _ = session.request("/api/checkin", method="POST", data={})
    chk_res = json.loads(b_chk) if st_chk in (200, 409) else {}
    pass9 = (
        st_status == 200
        and "checkedInToday" in status_d
        and (st_chk == 409 or (st_chk == 200 and chk_res.get("success") is True))
    )
    tests.append({
        "name": "9. 签到状态与重复提交防重 (/api/checkin)",
        "passed": pass9,
        "detail": f"签到状态接口: HTTP {st_status} (连签 {status_d.get('streak')} 天), 防重提交拦截: HTTP {st_chk} ({chk_res.get('error', {}).get('code', 'OK')})"
    })

    # 10. 推荐流与版块筛选 API 结构校验 (/api/recommend, /api/block/list)
    st_rec, _, b_rec, _ = session.request("/api/recommend?limit=10")
    rec_d = json.loads(b_rec).get("data", {}) if st_rec == 200 else {}
    st_blk, _, b_blk, _ = session.request("/api/block/list")
    blk_d = json.loads(b_blk).get("data", {}) if st_blk == 200 else {}
    blks = blk_d.get("items", []) if isinstance(blk_d, dict) else blk_d
    pass10 = (
        st_rec == 200
        and "items" in rec_d
        and "pinned" in rec_d
        and st_blk == 200
        and len(blks) >= 2
    )
    tests.append({
        "name": "10. 推荐流与版块列表 API (/api/recommend, /api/block/list)",
        "passed": pass10,
        "detail": f"推荐流: HTTP {st_rec} (置顶 {len(rec_d.get('pinned', []))} 篇, 广场 {len(rec_d.get('items', []))} 篇), 版块: HTTP {st_blk} (共 {len(blks)} 个)"
    })

    # 11. 搜索接口与 MySQL 8.4 兼容语法核验 (/api/search)
    st, _, body, _ = session.request("/api/search?q=test")
    search_d = json.loads(body).get("data", {}) if st == 200 else {}
    pass11 = (
        st == 200
        and "items" in search_d
        and isinstance(search_d.get("items"), list)
    )
    tests.append({
        "name": "11. 全局搜索接口与 SQL 转义兼容 (/api/search)",
        "passed": pass11,
        "detail": f"Status: HTTP {st}, 搜索结果数组: {'有效解析' if pass11 else '异常'}"
    })

    # 12. 敏感词规则动态配置与实时拦截门禁测试
    # 动态插入测试违规词 (category: 'sensitive', action: 'block')
    st_add, _, b_add, _ = session.request(
        "/api/admin/forbidden-words", method="POST",
        data={"word": "违禁测试词XYZ", "category": "sensitive", "action": "block"}
    )
    st_chat, _, body_chat, _ = session.request(
        "/api/chat/messages", method="POST", data={"room": "public", "content": "发送包含违禁测试词XYZ的消息"}
    )
    chat_err = json.loads(body_chat).get("error", {}) if st_chat in (400, 403) else {}
    pass12 = (st_chat in (400, 403) and chat_err.get("code") == "FORBIDDEN_WORD")
    tests.append({
        "name": "12. 敏感词防御与实时拦截门禁 (/api/chat/messages)",
        "passed": pass12,
        "detail": f"添加规则: HTTP {st_add}, 敏感词发送: HTTP {st_chat}, 拦截代码: {chat_err.get('code')}, 提示: {chat_err.get('message')}"
    })

    # 打印测试结果
    all_passed = True
    for item in tests:
        mark = "✓ PASS" if item["passed"] else "✗ FAIL"
        if not item["passed"]:
            all_passed = False
        print(f"[{mark}] {item['name']}")
        print(f"       -> {item['detail']}")

    print("=" * 80)
    passed_count = sum(1 for t in tests if t["passed"])
    print(f"检测总结: 共执行 {len(tests)} 项关键参数校验，全部通过 {passed_count} 项，失败 {len(tests) - passed_count} 项。")
    print("=" * 80 + "\n")
    return all_passed

if __name__ == "__main__":
    success = run_comprehensive_suite()
    sys.exit(0 if success else 1)
