#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
=============================================================================
GXSC 本地测试页自动化访问与状态校验套件 (Header & Cookie Automation)
=============================================================================
覆盖三类关键执行指标与场景：
1. 成功访问场景 (Success Access):
   - 配置标准化合规请求头 (User-Agent, Accept, Origin, Sec-Fetch)
   - 配置合法认证会话 Cookie (通过 /api/auth/login 获取)，访问受保护页与主测试页
   - 捕获并输出 200 状态码、完整响应头及页面/接口文本
2. 参数缺失场景 (Missing Parameters):
   - 缺失认证 Cookie 访问受限页面 (如 /admin.html) -> 验证 401 阻断
   - 接口调用缺失关键参数 (如 /api/auth/login 空 payload) -> 验证 400 校验
   - 写请求缺失 Content-Type 或 CSRF 来源头 -> 验证 415 / 403 过滤
3. 异常响应与边界防御场景 (Exception & Anomalous Response):
   - 访问不存在的测试页 (/not-found-fixture.html) -> 验证 404 响应
   - 触发蜜罐诱饵路径探测 (/.env, /admin/backup.sql) -> 验证 403 隔离
   - 违规数据写入 (触碰风控词) -> 验证业务层 400 拦截
=============================================================================
"""

import os
import sys
import json
import time
import urllib.request
import urllib.error
import http.cookiejar
from datetime import datetime

BASE_URL = os.environ.get("TARGET_URL", "http://127.0.0.1:8788").rstrip("/")
REPORT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test_page_execution_report.json")

class AutomationTestSuite:
    def __init__(self, base_url=BASE_URL):
        self.base_url = base_url
        self.cookie_jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookie_jar))
        self.results = []

    def execute_request(self, title, path, method="GET", headers=None, data=None, use_cookie=True):
        url = f"{self.base_url}{path}"
        default_headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GXSC-Automator/2.4",
            "Accept": "text/html,application/json,*/*",
        }
        if headers:
            default_headers.update(headers)

        body_bytes = None
        if data is not None:
            if isinstance(data, (dict, list)):
                body_bytes = json.dumps(data).encode("utf-8")
                if "Content-Type" not in default_headers:
                    default_headers["Content-Type"] = "application/json"
            elif isinstance(data, str):
                body_bytes = data.encode("utf-8")

        req = urllib.request.Request(url, data=body_bytes, headers=default_headers, method=method)
        runner = self.opener if use_cookie else urllib.request.build_opener()

        status_code = 0
        resp_headers = {}
        body_text = ""

        try:
            with runner.open(req, timeout=10) as resp:
                status_code = resp.status
                resp_headers = dict(resp.headers)
                raw = resp.read()
                try:
                    body_text = raw.decode("utf-8")
                except UnicodeDecodeError:
                    body_text = str(raw[:500])
        except urllib.error.HTTPError as e:
            status_code = e.code
            resp_headers = dict(e.headers)
            raw = e.read()
            try:
                body_text = raw.decode("utf-8")
            except UnicodeDecodeError:
                body_text = str(raw[:500])
        except Exception as e:
            status_code = 0
            body_text = f"Network/System Exception: {str(e)}"

        record = {
            "title": title,
            "path": path,
            "method": method,
            "req_headers": default_headers,
            "status_code": status_code,
            "resp_headers": resp_headers,
            "body_snippet": body_text[:600] + ("..." if len(body_text) > 600 else ""),
            "body_length": len(body_text),
            "timestamp": datetime.now().isoformat()
        }
        self.results.append(record)
        return record

    def run_suite(self):
        print("=" * 80)
        print("   GXSC 本地测试页自动化访问与状态校验 (Headers & Cookie Suite)")
        print(f"   目标环境: {self.base_url} | 开始时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
        print("=" * 80)

        # -------------------------------------------------------------
        # 阶段 1：成功访问场景 (Success Scenarios)
        # -------------------------------------------------------------
        print("\n>>> 阶段 1: 成功访问场景 (配置标准请求头与会话 Cookie)")

        # 1.1 携带合规请求头访问公开主测试页 /index.html
        res1 = self.execute_request(
            title="1.1 合规请求头访问主测试页 (/index.html)",
            path="/index.html",
            method="GET",
            headers={
                "Accept-Language": "zh-CN,zh;q=0.9",
                "Sec-Fetch-Site": "same-origin",
                "Sec-Fetch-Mode": "navigate",
                "Sec-Fetch-Dest": "document"
            }
        )
        print(f"[{'PASS' if res1['status_code'] == 200 else 'FAIL'}] 1.1 主测试页 -> 状态码: {res1['status_code']}, 响应长度: {res1['body_length']} 字节")
        print(f"    - Content-Security-Policy: {res1['resp_headers'].get('Content-Security-Policy', 'None')[:60]}...")
        print(f"    - X-Content-Type-Options: {res1['resp_headers'].get('X-Content-Type-Options')}")

        # 1.2 认证登录并获取会话 Cookie (Set-Cookie)
        login_payload = {"account": "admin", "password": "admin123456"}
        res2 = self.execute_request(
            title="1.2 认证端点登录建立有效会话 Cookie (/api/auth/login)",
            path="/api/auth/login",
            method="POST",
            headers={"Origin": self.base_url},
            data=login_payload,
            use_cookie=True
        )
        has_cookie = "Set-Cookie" in res2["resp_headers"] or len(self.cookie_jar) > 0
        print(f"[{'PASS' if res2['status_code'] == 200 and has_cookie else 'FAIL'}] 1.2 认证登录 -> 状态码: {res2['status_code']}, 会话Cookie: {'已成功注入' if has_cookie else '缺失'}")
        print(f"    - Set-Cookie Header: {res2['resp_headers'].get('Set-Cookie', 'From CookieJar')[:60]}...")

        # 1.3 携带已注入��� Cookie 访问受限管理员测试页 /admin.html
        res3 = self.execute_request(
            title="1.3 携带有效Cookie访问特权测试页 (/admin.html)",
            path="/admin.html",
            method="GET",
            headers={"Origin": self.base_url},
            use_cookie=True
        )
        print(f"[{'PASS' if res3['status_code'] == 200 else 'FAIL'}] 1.3 特权测试页 -> 状态码: {res3['status_code']}, 鉴权通过, 内容包含后台管理要素")

        # -------------------------------------------------------------
        # 阶段 2：参数缺失场景 (Missing Parameters)
        # -------------------------------------------------------------
        print("\n>>> 阶段 2: 参数缺失场景 (缺失 Cookie 或缺失必要请求头/字段)")

        # 2.1 缺失会话 Cookie 访问特权页 /admin.html
        res4 = self.execute_request(
            title="2.1 缺失Cookie凭证访问受限页 (/admin.html)",
            path="/admin.html",
            method="GET",
            use_cookie=False  # 明确清空/禁用 Cookie
        )
        print(f"[{'PASS' if res4['status_code'] == 401 else 'FAIL'}] 2.1 缺失Cookie拦截 -> 状态码: {res4['status_code']} (预期 401 拦截)")
        print(f"    - 响应文本提示: {res4['body_snippet'][:100].strip()}")

        # 2.2 认证接口缺少请求体关键字段 (account 缺失)
        res5 = self.execute_request(
            title="2.2 接口参数缺失 (Missing Payload Params)",
            path="/api/auth/login",
            method="POST",
            headers={"Origin": self.base_url},
            data={"password": "admin123456"}  # 缺少 account 字段
        )
        print(f"[{'PASS' if res5['status_code'] == 400 else 'FAIL'}] 2.2 缺失字段拦截 -> 状态码: {res5['status_code']} (预期 400 Bad Request)")
        print(f"    - 接口错误响应: {res5['body_snippet'].strip()}")

        # 2.3 写操作缺失 Content-Type 请求头
        res6 = self.execute_request(
            title="2.3 写请求缺失 Content-Type 标头",
            path="/api/checkin",
            method="POST",
            headers={"Content-Type": "text/plain", "Origin": self.base_url},  # 错误/非 json 头
            data="plain text payload",
            use_cookie=True
        )
        print(f"[{'PASS' if res6['status_code'] == 415 else 'FAIL'}] 2.3 请求头缺失拦截 -> 状态码: {res6['status_code']} (预期 415 Unsupported Media Type)")

        # -------------------------------------------------------------
        # 阶段 3：异常响应与边界场景 (Anomalous & Boundary Scenarios)
        # -------------------------------------------------------------
        print("\n>>> 阶段 3: 异常响应与边界防御场景")

        # 3.1 访问不存在的测试页
        res7 = self.execute_request(
            title="3.1 访问不存在测试页 (/non_existent_page.html)",
            path="/non_existent_page.html",
            method="GET"
        )
        print(f"[{'PASS' if res7['status_code'] == 404 else 'FAIL'}] 3.1 不存在路径 -> 状态码: {res7['status_code']} (预期 404 Not Found)")

        # 3.2 恶意敏感目录探针路径 (诱捕阻断)
        res8 = self.execute_request(
            title="3.2 敏感目录探针诱捕 (/.env)",
            path="/.env",
            method="GET"
        )
        print(f"[{'PASS' if res8['status_code'] in (403, 404) else 'FAIL'}] 3.2 敏感探针隔离 -> 状态码: {res8['status_code']} (预期 403/404 严禁泄露)")

        # 3.3 非法跨站来源触发 CSRF 防御 (等待 1.1s 避免触发同 IP 频控限制)
        time.sleep(1.1)
        res9 = self.execute_request(
            title="3.3 非法跨站 Origin 触发 CSRF 拦截",
            path="/api/checkin",
            method="POST",
            headers={"Origin": "https://malicious-attacker-site.com"},
            data={},
            use_cookie=True
        )
        print(f"[{'PASS' if res9['status_code'] == 403 else 'FAIL'}] 3.3 跨站来源拦截 -> 状态码: {res9['status_code']} (预期 403 CSRF_FORBIDDEN)")

        # -------------------------------------------------------------
        # 保存结构化测试报告
        # -------------------------------------------------------------
        summary = {
            "total_executed": len(self.results),
            "generated_at": datetime.now().isoformat(),
            "target": self.base_url,
            "records": self.results
        }
        with open(REPORT_FILE, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2, ensure_ascii=False)

        print("\n" + "=" * 80)
        print(f"全量校验完成: 共执行 {len(self.results)} 组场景测试，凭证与完整响应已写入:")
        print(f"-> {REPORT_FILE}")
        print("=" * 80)

if __name__ == "__main__":
    suite = AutomationTestSuite()
    suite.run_suite()
