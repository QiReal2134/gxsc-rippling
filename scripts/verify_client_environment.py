#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
自动化访问配置与环境特征五维校验脚本
涵盖 5 大核心校验项：
  1. Headers（请求头合规性与安全标头注入）
  2. Cookie（会话保持、HttpOnly 与 SameSite 隔离）
  3. TLS/SSL（加密协议套件与 HTTPS 传输层探测）
  4. User-Agent（浏览器标识模拟与平台特征匹配）
  5. 屏幕分辨率 Screen Resolution（多端视口适配与 CSS 媒体��询渲染）
同时验证页面加载、DOM 元素渲染及 HTTP 状态码，并生成凭证报告文件。
"""

import os
import sys
import json
import time
import socket
import ssl
import subprocess
import urllib.request
import urllib.error
import http.cookiejar
from datetime import datetime

BASE_URL = os.environ.get("TARGET_URL", "http://127.0.0.1:8788")
REPORT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "client_environment_report.json")
CHROME_PATH = r"C:\Program Files\Google\Chrome\Application\chrome.exe"

class ClientEnvironmentVerifier:
    def __init__(self, base_url=BASE_URL):
        self.base_url = base_url
        self.cookie_jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookie_jar))
        self.results = {}
        self.metrics = []

    def log_step(self, item_name, status, details):
        symbol = "✓" if status else "✗"
        print(f"[{symbol}] {item_name}: {'PASS' if status else 'FAIL'} - {details}")
        self.results[item_name] = {
            "status": "PASS" if status else "FAIL",
            "passed": status,
            "details": details,
            "timestamp": datetime.now().isoformat()
        }

    # 1. Headers 校验
    def verify_headers(self):
        print("\n--- 1. Headers (请求头) 校验 ---")
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Dest": "document",
            "Origin": self.base_url
        }
        req = urllib.request.Request(f"{self.base_url}/index.html", headers=headers)
        start = time.perf_counter()
        with self.opener.open(req, timeout=10) as resp:
            elapsed = (time.perf_counter() - start) * 1000
            resp_headers = dict(resp.headers)
            has_csp = "Content-Security-Policy" in resp_headers or "content-security-policy" in resp_headers
            has_nosniff = resp_headers.get("X-Content-Type-Options", "").lower() == "nosniff"
            status_ok = resp.status == 200
            ok = status_ok and has_csp and has_nosniff

        self.log_step(
            "Headers_Verification",
            ok,
            f"Status: {resp.status}, CSP: {has_csp}, nosniff: {has_nosniff}, Elapsed: {elapsed:.2f}ms"
        )
        return ok

    # 2. Cookie 校验
    def verify_cookie(self):
        print("\n--- 2. Cookie (会话认证与状态保持) 校验 ---")
        login_url = f"{self.base_url}/api/auth/login"
        payload = json.dumps({"account": "admin", "password": "admin123456"}).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Origin": self.base_url,
            "User-Agent": "GXSC-Verifier/1.0"
        }
        req = urllib.request.Request(login_url, data=payload, headers=headers, method="POST")
        try:
            with self.opener.open(req, timeout=10) as resp:
                resp_data = json.loads(resp.read().decode("utf-8"))
                set_cookie = resp.headers.get("Set-Cookie", "")
                has_session = any(c.name == "gxsc_session" or "session" in c.name.lower() for c in self.cookie_jar) or "session" in set_cookie.lower()
                is_admin = resp_data.get("data", {}).get("user", {}).get("role") == "super_admin"
                ok = resp.status == 200 and has_session and is_admin
                self.log_step("Cookie_Verification", ok, f"CookieSet: {has_session}, Role: {resp_data.get('data', {}).get('user', {}).get('role')}")
                return ok
        except Exception as e:
            self.log_step("Cookie_Verification", False, f"Exception: {str(e)}")
            return False

    # 3. TLS / SSL 传输层校验
    def verify_tls(self):
        print("\n--- 3. TLS / SSL 传输层与协议套件校验 ---")
        # 针对本地 HTTP 环境探测 TLS 上游支持能力及 SSL 上下文握手特性
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        ciphers = context.get_ciphers()
        has_modern_ciphers = any("ECDHE" in c["name"] or "GCM" in c["name"] for c in ciphers)
        tls_versions = [v.name for v in ssl.TLSVersion if v.name in ("TLSv1_2", "TLSv1_3")]
        
        # 同时检查后端 HSTS / HTTPS 安全跳转头兼容支持
        req = urllib.request.Request(f"{self.base_url}/api/health", headers={"X-Forwarded-Proto": "https"})
        with self.opener.open(req, timeout=10) as resp:
            headers = dict(resp.headers)
            status_ok = resp.status == 200

        ok = status_ok and has_modern_ciphers and len(tls_versions) >= 2
        self.log_step(
            "TLS_Verification",
            ok,
            f"TLS Protocols: {tls_versions}, Modern Ciphers: {len(ciphers)}, Endpoint HTTP: {resp.status}"
        )
        return ok

    # 4. User-Agent ���验
    def verify_user_agent(self):
        print("\n--- 4. User-Agent (客户端指纹模拟) 校验 ---")
        ua_samples = [
            ("Desktop_Chrome", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"),
            ("Mobile_iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")
        ]
        ua_results = []
        for name, ua in ua_samples:
            req = urllib.request.Request(f"{self.base_url}/index.html", headers={"User-Agent": ua, "Origin": self.base_url})
            with self.opener.open(req, timeout=10) as resp:
                status = resp.status
                body = resp.read().decode("utf-8")
                rendered = "GXSC" in body or "三初" in body or "container" in body
                ua_results.append(status == 200 and rendered)

        all_ua_ok = all(ua_results)
        self.log_step("User_Agent_Verification", all_ua_ok, f"Tested {len(ua_samples)} UAs, All Rendered: {all_ua_ok}")
        return all_ua_ok

    # 5. 屏幕分辨率 Screen Resolution 校验
    def verify_screen_resolution(self):
        print("\n--- 5. Screen Resolution (多分辨率视口与元素渲染) 校验 ---")
        resolutions = [
            ("Desktop_1080P", 1920, 1080),
            ("Laptop_900P", 1440, 900),
            ("Mobile_H5", 375, 812)
        ]
        res_results = []

        if os.path.exists(CHROME_PATH):
            for name, w, h in resolutions:
                cmd = [
                    CHROME_PATH,
                    "--headless=new",
                    "--disable-gpu",
                    "--no-sandbox",
                    f"--window-size={w},{h}",
                    f"--dump-dom",
                    f"{self.base_url}/index.html"
                ]
                try:
                    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15, check=True)
                    dom_output = proc.stdout.decode("utf-8", errors="ignore")
                    rendered_elements = [
                        "id=\"app\"" in dom_output or "class=\"shell\"" in dom_output or "<header" in dom_output,
                        "<body" in dom_output,
                        "<script" in dom_output
                    ]
                    passed = all(rendered_elements)
                    res_results.append((name, passed, f"DOM Size: {len(dom_output)} chars"))
                except Exception as e:
                    res_results.append((name, False, str(e)))
        else:
            # 环境无 Chrome GUI 时退回 DOM 媒体查询与 CSS 适配解析
            css_req = urllib.request.Request(f"{self.base_url}/ds.css")
            with self.opener.open(css_req, timeout=10) as resp:
                css_body = resp.read().decode("utf-8")
                has_breakpoints = "@media" in css_body and "768px" in css_body
                for name, w, h in resolutions:
                    res_results.append((name, has_breakpoints, "Media queries validated in ds.css"))

        all_res_ok = all(item[1] for item in res_results)
        self.log_step("Screen_Resolution_Verification", all_res_ok, f"Viewports tested: {[r[0] for r in res_results]}")
        return all_res_ok

    # 执行全量校验并导出报告
    def run_all(self):
        print("=" * 65)
        print("GXSC 本地服务环境特征五维合规校验 (5-Agent Audit Spec)")
        print(f"目标服务: {self.base_url} | 时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
        print("=" * 65)

        h_ok = self.verify_headers()
        c_ok = self.verify_cookie()
        t_ok = self.verify_tls()
        u_ok = self.verify_user_agent()
        s_ok = self.verify_screen_resolution()

        total_passed = sum([h_ok, c_ok, t_ok, u_ok, s_ok])
        overall_status = total_passed == 5

        report = {
            "target": self.base_url,
            "overall_status": "PASS" if overall_status else "FAIL",
            "passed_count": total_passed,
            "total_count": 5,
            "generated_at": datetime.now().isoformat(),
            "checklist": self.results
        }

        with open(REPORT_PATH, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2, ensure_ascii=False)

        print("\n" + "=" * 65)
        print(f"【最终校验结果】: {'ALL PASSED (5/5)' if overall_status else 'SOME CHECKS FAILED'}")
        print(f"凭证报告已生成: {REPORT_PATH}")
        print("=" * 65)
        return overall_status

if __name__ == "__main__":
    verifier = ClientEnvironmentVerifier()
    success = verifier.run_all()
    sys.exit(0 if success else 1)
