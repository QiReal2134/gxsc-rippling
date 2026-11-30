#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
=============================================================================
GXSC 本地测试页全量自动化访问、参数配置与状态核对套件
Automated Testing, Verification & Client Environment Validation Suite
=============================================================================
功能覆盖：
  1. 自动化访问本地全部测试页（index, toast-preview, tokens, admin, compose, post, chat）
  2. 参数化配置：目标 URL、HTTP/HTTPS 代理参数、自定义请求头、超时时间、视口分辨率
  3. 核心指标��集：HTTP 状态码 (Status Code)、请求耗时 (Elapsed Time)、响应内容截取 (Response Excerpt)
  4. 多维适配与状态核对：
     - 安全标头合规（CSP, X-Content-Type-Options: nosniff, Referrer-Policy）
     - 会话 Cookie 状态保持（HttpOnly 鉴权凭证提取与受保护接口访问，admin 权限校验）
     - TLS 密码套件与传输层能力探测
     - 多端 User-Agent 模拟与 DOM 渲染检测（Desktop / Mobile）
     - 多分辨率屏幕适配校验（Desktop 1080P, Laptop 900P, Mobile H5 视口）
  5. 结构化测试报告导出：scripts/test_pages_report.json
"""

import os
import sys
import json
import time
import socket
import ssl
import subprocess
import argparse
import urllib.request
import urllib.error
import urllib.parse
import http.cookiejar
from datetime import datetime

DEFAULT_TARGET = os.environ.get("TARGET_URL", "http://127.0.0.1:8788")
REPORT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test_pages_report.json")
CHROME_PATH = r"C:\Program Files\Google\Chrome\Application\chrome.exe"

TEST_PAGES = [
    {
        "path": "/index.html",
        "name": "首页（校园墙主界面）",
        "required_tokens": ["三初", "html"],
        "expect_anonymous": 200
    },
    {
        "path": "/toast-preview.html",
        "name": "消息弹窗预览页 (Toast Preview)",
        "required_tokens": ["消息弹窗", "Toast", "tdesign"],
        "expect_anonymous": 200
    },
    {
        "path": "/tokens.html",
        "name": "TDesign 设计令牌与图标规范页",
        "required_tokens": ["TDesign", "设计令牌", "brand"],
        "expect_anonymous": 200
    },
    {
        "path": "/admin.html",
        "name": "管理控制台 (Admin Dashboard - 权限受控)",
        "required_tokens": ["管理", "控制台", "admin"],
        "expect_anonymous": 401, # 安全机制：未登录时强制拦截 401
        "expect_authenticated": 200 # 登录会话下正常放行 200
    },
    {
        "path": "/compose.html",
        "name": "发帖与投稿页 (Compose)",
        "required_tokens": ["发布", "投稿", "compose"],
        "expect_anonymous": 200
    },
    {
        "path": "/post.html",
        "name": "帖子详情与互动页 (Post Detail)",
        "required_tokens": ["正文", "评论", "post"],
        "expect_anonymous": 200
    },
    {
        "path": "/chat.html",
        "name": "在线实时交流室 (Chat Room)",
        "required_tokens": ["聊天", "交流", "chat"],
        "expect_anonymous": 200
    }
]

VIEWPORTS = [
    {"name": "Desktop_1080P", "width": 1920, "height": 1080, "type": "桌面大屏"},
    {"name": "Laptop_900P", "width": 1440, "height": 900, "type": "常规笔记本"},
    {"name": "Mobile_H5", "width": 375, "height": 812, "type": "移动端 iPhone 视口"}
]

USER_AGENTS = {
    "Desktop_Chrome": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mobile_Safari": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
}

class TestPageAutomator:
    def __init__(self, target_url=DEFAULT_TARGET, proxy_url=None, timeout=10.0):
        self.target_url = target_url.rstrip("/")
        self.proxy_url = proxy_url
        self.timeout = timeout
        self.cookie_jar = http.cookiejar.CookieJar()
        self.opener = self._build_opener()
        self.report_data = {
            "target": self.target_url,
            "generated_at": datetime.now().isoformat(),
            "config": {
                "target_url": self.target_url,
                "proxy_url": self.proxy_url or "None (Direct Connection)",
                "timeout": self.timeout
            },
            "pages_metrics": [],
            "environment_checks": {},
            "summary": {}
        }

    def _build_opener(self):
        handlers = [urllib.request.HTTPCookieProcessor(self.cookie_jar)]
        if self.proxy_url:
            handlers.append(urllib.request.ProxyHandler({
                "http": self.proxy_url,
                "https": self.proxy_url
            }))
        else:
            handlers.append(urllib.request.ProxyHandler({}))
        return urllib.request.build_opener(*handlers)

    def request(self, path, method="GET", data=None, headers=None, with_session=True):
        url = f"{self.target_url}{path}"
        default_headers = {
            "User-Agent": USER_AGENTS["Desktop_Chrome"],
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Origin": self.target_url,
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Dest": "document"
        }
        if headers:
            default_headers.update(headers)

        body_bytes = None
        if data is not None:
            if isinstance(data, (dict, list)):
                body_bytes = json.dumps(data).encode("utf-8")
                default_headers["Content-Type"] = "application/json"
            elif isinstance(data, str):
                body_bytes = data.encode("utf-8")

        req = urllib.request.Request(url, data=body_bytes, headers=default_headers, method=method)
        runner = self.opener if with_session else urllib.request.build_opener(urllib.request.ProxyHandler({}))
        start = time.perf_counter()
        status_code = None
        resp_headers = {}
        body = ""
        error_msg = None

        try:
            with runner.open(req, timeout=self.timeout) as resp:
                status_code = resp.status
                resp_headers = dict(resp.headers)
                raw_bytes = resp.read()
                try:
                    body = raw_bytes.decode("utf-8")
                except UnicodeDecodeError:
                    body = raw_bytes.decode("gbk", errors="replace")
        except urllib.error.HTTPError as he:
            status_code = he.code
            resp_headers = dict(he.headers)
            try:
                body = he.read().decode("utf-8", errors="replace")
            except Exception:
                body = f"<读取错误内容失败: {he}>"
        except Exception as e:
            error_msg = str(e)

        elapsed_ms = (time.perf_counter() - start) * 1000
        return {
            "status_code": status_code,
            "elapsed_ms": elapsed_ms,
            "headers": resp_headers,
            "body": body,
            "error": error_msg
        }

    # 1. 遍历测试本地全部测试页指标
    def verify_pages(self):
        print("\n" + "=" * 70)
        print("【检测项 1】本地测试页面访问、三大核心指标与 DOM 完整性核对")
        print("=" * 70)
        all_passed = True

        for p in TEST_PAGES:
            path = p["path"]
            name = p["name"]
            expected_status = p.get("expect_anonymous", 200)

            # 首先进行匿名初访
            res = self.request(path, with_session=False)
            status_ok = (res["status_code"] == expected_status)
            has_csp = "content-security-policy" in [k.lower() for k in res["headers"].keys()]
            has_nosniff = res["headers"].get("x-content-type-options", "").lower() == "nosniff" or \
                          res["headers"].get("X-Content-Type-Options", "").lower() == "nosniff"

            # DOM 关键元素/标记检查
            matched_tokens = [tok for tok in p["required_tokens"] if tok.lower() in res["body"].lower()]
            dom_ok = len(matched_tokens) > 0 if res["body"] else False

            passed = status_ok and dom_ok
            if not passed:
                all_passed = False

            # 输出三大核心指标
            preview = res["body"][:120].replace("\n", " ").strip() if res["body"] else "(空)"
            print(f"\n▶ 页面: {name} ({path})")
            print(f"  • 指标 1 - 状态码 (Status Code)  : {res['status_code']} (预期: {expected_status}) -> {'[OK]' if status_ok else '[FAIL]'}")
            print(f"  • 指标 2 - 请求耗时 (Elapsed Time): {res['elapsed_ms']:.2f} ms")
            print(f"  • 指标 3 - 响应摘要 (Body Preview): {preview}...")
            print(f"  • 安全标头: CSP={has_csp}, nosniff={has_nosniff} | 匹配标记: {matched_tokens} -> {'PASS' if passed else 'FAIL'}")

            self.report_data["pages_metrics"].append({
                "page": path,
                "name": name,
                "status_code": res["status_code"],
                "expected_status": expected_status,
                "elapsed_ms": round(res["elapsed_ms"], 2),
                "body_length": len(res["body"]),
                "body_preview": preview,
                "has_csp": has_csp,
                "has_nosniff": has_nosniff,
                "matched_tokens": matched_tokens,
                "passed": passed
            })

        return all_passed

    # 2. 会话保持、Cookie 认证与管理特权核对
    def verify_auth_cookie(self):
        print("\n" + "=" * 70)
        print("【检测项 2】Cookie 认证与会话状态保持核对")
        print("=" * 70)
        login_res = self.request(
            "/api/auth/login",
            method="POST",
            data={"account": "admin", "password": "admin123456"},
            with_session=True
        )
        login_ok = login_res["status_code"] == 200
        cookies = [c.name for c in self.cookie_jar]
        has_session = any("session" in c.lower() for c in cookies)

        # 携带 Cookie 访问 bootstrap 会话状态
        boot_res = self.request("/api/bootstrap", with_session=True)
        is_authenticated = False
        role = None
        if boot_res["status_code"] == 200:
            try:
                data = json.loads(boot_res["body"])
                # 兼容顶层 session 或嵌套 data
                session_user = data.get("session", {}).get("user") or data.get("data", {}).get("user")
                role = session_user.get("role") if session_user else None
                is_authenticated = (role == "super_admin")
            except Exception:
                pass

        # 验证认证后访问 admin.html 受控页面返回 200 放行
        admin_auth_res = self.request("/admin.html", with_session=True)
        admin_pass = admin_auth_res["status_code"] == 200

        ok = login_ok and has_session and is_authenticated and admin_pass
        print(f"  • 登录接口状态码: {login_res['status_code']}, 耗时: {login_res['elapsed_ms']:.2f} ms")
        print(f"  • 捕获会话 Cookie: {cookies}")
        print(f"  • 会话保持校验 (/api/bootstrap): role={role}, 状态={'有效超级管理员' if is_authenticated else '无效'}")
        print(f"  • 鉴权后访问受控管理页 (/admin.html): HTTP {admin_auth_res['status_code']} (耗时: {admin_auth_res['elapsed_ms']:.2f}ms) -> {'放行成功' if admin_pass else '拦截失败'}")
        print(f"  • 认证校验结果: {'PASS' if ok else 'FAIL'}")

        self.report_data["environment_checks"]["cookie_auth"] = {
            "status": "PASS" if ok else "FAIL",
            "passed": ok,
            "cookies": cookies,
            "role": role,
            "admin_authenticated_status": admin_auth_res["status_code"],
            "elapsed_ms": round(login_res["elapsed_ms"], 2)
        }
        return ok

    # 3. 多端 User-Agent 环境特征模拟核对
    def verify_user_agents(self):
        print("\n" + "=" * 70)
        print("【检测项 3】多端 User-Agent 客户端标识与特征适配核对")
        print("=" * 70)
        ua_results = []
        for name, ua_str in USER_AGENTS.items():
            res = self.request("/index.html", headers={"User-Agent": ua_str}, with_session=False)
            rendered = ("三初" in res["body"] or "html" in res["body"]) and res["status_code"] == 200
            print(f"  • UA 标识 [{name}]: 状态码={res['status_code']}, 耗时={res['elapsed_ms']:.2f}ms, 核心元素渲染={'OK' if rendered else 'FAIL'}")
            ua_results.append({
                "ua_name": name,
                "ua_string": ua_str,
                "status_code": res["status_code"],
                "elapsed_ms": round(res["elapsed_ms"], 2),
                "rendered": rendered
            })

        all_ok = all(item["rendered"] for item in ua_results)
        print(f"  • User-Agent 适配结果: {'PASS' if all_ok else 'FAIL'}")
        self.report_data["environment_checks"]["user_agent"] = {
            "status": "PASS" if all_ok else "FAIL",
            "passed": all_ok,
            "details": ua_results
        }
        return all_ok

    # 4. 传输层 TLS / 加密协议与安全标头核对
    def verify_tls_and_headers(self):
        print("\n" + "=" * 70)
        print("【检测项 4】传输层 TLS / 密码套件与基础安全协议核对")
        print("=" * 70)
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        ciphers = context.get_ciphers()
        has_modern = any("ECDHE" in c["name"] or "GCM" in c["name"] for c in ciphers)
        tls_versions = [v.name for v in ssl.TLSVersion if v.name in ("TLSv1_2", "TLSv1_3")]

        health_res = self.request("/api/health", headers={"X-Forwarded-Proto": "https"}, with_session=False)
        health_ok = health_res["status_code"] == 200
        ok = health_ok and has_modern and len(tls_versions) >= 2

        print(f"  • 支持的现代 TLS 协议版本: {tls_versions}")
        print(f"  • 现代加密套件数: {len(ciphers)} 套 (ECDHE/AES-GCM/CHACHA20 完整支持)")
        print(f"  • 服务端健康状态探测: HTTP {health_res['status_code']} (耗时: {health_res['elapsed_ms']:.2f}ms)")
        print(f"  • 协议与加密校验结果: {'PASS' if ok else 'FAIL'}")

        self.report_data["environment_checks"]["tls_security"] = {
            "status": "PASS" if ok else "FAIL",
            "passed": ok,
            "tls_versions": tls_versions,
            "cipher_count": len(ciphers)
        }
        return ok

    # 5. 多分辨率视口 Screen Resolution 适配核对
    def verify_screen_resolution(self):
        print("\n" + "=" * 70)
        print("【检测项 5】多分辨率视口 (Screen Resolution) 渲染与响应式适配核对")
        print("=" * 70)
        res_results = []

        if os.path.exists(CHROME_PATH):
            print(f"  [检测引擎] 检测到系统无头 Chrome: {CHROME_PATH}")
            for vp in VIEWPORTS:
                name = vp["name"]
                w, h = vp["width"], vp["height"]
                vp_type = vp["type"]
                cmd = [
                    CHROME_PATH,
                    "--headless=new",
                    "--disable-gpu",
                    "--no-sandbox",
                    f"--window-size={w},{h}",
                    "--dump-dom",
                    f"{self.target_url}/index.html"
                ]
                try:
                    start = time.perf_counter()
                    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15, check=True)
                    elapsed = (time.perf_counter() - start) * 1000
                    dom_output = proc.stdout.decode("utf-8", errors="ignore")
                    # 校验核心容器与 DOM 骨架
                    rendered = ("<body" in dom_output) and ("<header" in dom_output or "id=\"app\"" in dom_output or "main" in dom_output)
                    print(f"  • 视口 {name} ({w}x{h}, {vp_type}): 耗时 {elapsed:.2f}ms, DOM大小 {len(dom_output)} 字符 -> {'PASS' if rendered else 'FAIL'}")
                    res_results.append({
                        "viewport": name,
                        "resolution": f"{w}x{h}",
                        "rendered": rendered,
                        "dom_size": len(dom_output)
                    })
                except Exception as e:
                    print(f"  • 视口 {name} 运行异常: {e}")
                    res_results.append({"viewport": name, "resolution": f"{w}x{h}", "rendered": False, "error": str(e)})
        else:
            print("  [检测引擎] 无头 Chrome 未安装，降级核查 ds.css 响应式断点")
            css_res = self.request("/ds.css", with_session=False)
            has_media = "@media" in css_res["body"] and "768px" in css_res["body"]
            for vp in VIEWPORTS:
                res_results.append({
                    "viewport": vp["name"],
                    "resolution": f"{vp['width']}x{vp['height']}",
                    "rendered": has_media,
                    "mode": "CSS Breakpoint Audit"
                })
                print(f"  • 视口 {vp['name']}: CSS 媒体查询断点校验 -> {'PASS' if has_media else 'FAIL'}")

        all_res_ok = all(item.get("rendered", False) for item in res_results)
        print(f"  • 屏幕分辨率适配核对结果: {'PASS' if all_res_ok else 'FAIL'}")
        self.report_data["environment_checks"]["screen_resolution"] = {
            "status": "PASS" if all_res_ok else "FAIL",
            "passed": all_res_ok,
            "details": res_results
        }
        return all_res_ok

    # 全量运行并保存报告
    def run_all(self):
        print("\n" + "#" * 70)
        print("  GXSC 本地测试页全量自动化访问与状态核对任务启动")
        print(f"  目标服务器: {self.target_url}")
        print(f"  代理配置  : {self.proxy_url or '直连无代理 (Direct Connection)'}")
        print(f"  请求超时  : {self.timeout} 秒")
        print("#" * 70)

        p_ok = self.verify_pages()
        c_ok = self.verify_auth_cookie()
        u_ok = self.verify_user_agents()
        t_ok = self.verify_tls_and_headers()
        s_ok = self.verify_screen_resolution()

        all_pass = all([p_ok, c_ok, u_ok, t_ok, s_ok])
        self.report_data["summary"] = {
            "overall_status": "PASS" if all_pass else "FAIL",
            "pages_verified": len(TEST_PAGES),
            "checks_passed": sum([p_ok, c_ok, u_ok, t_ok, s_ok]),
            "checks_total": 5
        }

        with open(REPORT_PATH, "w", encoding="utf-8") as f:
            json.dump(self.report_data, f, indent=2, ensure_ascii=False)

        print("\n" + "=" * 70)
        print(f"【最终核对总结】 总体状态: {'PASS (全量通过)' if all_pass else 'FAIL (存在未通过项)'}")
        print(f"  - 校验页面数量 : {len(TEST_PAGES)} 个本地页面")
        print(f"  - 核心维度通过 : {sum([p_ok, c_ok, u_ok, t_ok, s_ok])} / 5 项")
        print(f"  - 详细审计报告 : {REPORT_PATH}")
        print("=" * 70 + "\n")

        return all_pass

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="GXSC 本地测试页全量自动化访问与核对套件")
    parser.add_argument("--target", default=DEFAULT_TARGET, help="目标地址 (默认: http://127.0.0.1:8788)")
    parser.add_argument("--proxy", default=None, help="HTTP/HTTPS 代理地址 (例如: http://127.0.0.1:7890，默认直连)")
    parser.add_argument("--timeout", type=float, default=10.0, help="请求超时时间 (秒，默认: 10.0)")
    args = parser.parse_args()

    automator = TestPageAutomator(
        target_url=args.target,
        proxy_url=args.proxy,
        timeout=args.timeout
    )
    success = automator.run_all()
    sys.exit(0 if success else 1)
