#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Local Test Suite: Parameter Configuration & Comprehensive State Verification
测试套件：本地测试页参数配置与全状态指标自动化校验脚本

覆盖功能项：
1. 网络与参数配置校验 (自定义请求头、代理配置开关、超时与直连兼容)
2. 基础页面连通性与性能采集 (首页 HTTP 状态码、响应体摘要、首包延迟时间)
3. 动态 CSP 安全策略核对 (动态计算的 SHA-256 白名单是否精确覆盖内联脚本)
4. Apple 风格胶囊圆角与开发模式无缓存配置核对 (ds.css, components/avatar.css)
5. 身份认证与双称号状态校验 (POST /api/auth/login, Lv6 + Ownner 称号)
6. 每日签到状态与连签继承 (GET /api/checkin/status, checkedInToday, streak)
7. 每日一言与幸运值 (todayLuck, todayLuckTier, dailyQuote 字段完整性)
8. 每日签到防重互斥拦截 (POST /api/checkin, 同日重复签到 HTTP 409 拦截)
9. 论坛广场推荐流与版块数据接口 (GET /api/recommend, GET /api/block/list)
"""

import urllib.request
import urllib.parse
import urllib.error
import http.cookiejar
import hashlib
import json
import time
import re
import sys

BASE_URL = "http://127.0.0.1:8788"

def create_client(proxy_url=None, default_headers=None):
    cookie_jar = http.cookiejar.CookieJar()
    handlers = [urllib.request.HTTPCookieProcessor(cookie_jar)]
    
    if proxy_url:
        handlers.append(urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url}))
    else:
        # 显式空字典直连，避免被系统全局 HTTP_PROXY 环境变量干扰
        handlers.append(urllib.request.ProxyHandler({}))

    opener = urllib.request.build_opener(*handlers)
    return opener, cookie_jar

def execute_request(opener, url, method="GET", headers=None, body=None, timeout=5.0):
    req_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        "Accept": "*/*",
        "Connection": "close"
    }
    if headers:
        req_headers.update(headers)

    data = None
    if body is not None:
        if isinstance(body, dict):
            data = json.dumps(body).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        elif isinstance(body, (bytes, bytearray)):
            data = body
        elif isinstance(body, str):
            data = body.encode("utf-8")

    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    
    t0 = time.perf_counter()
    status_code = None
    response_headers = {}
    response_body = ""
    error = None

    try:
        with opener.open(req, timeout=timeout) as resp:
            status_code = resp.status
            response_headers = dict(resp.headers)
            raw = resp.read()
            try:
                response_body = raw.decode("utf-8")
            except UnicodeDecodeError:
                response_body = raw.decode("gbk", errors="replace")
    except urllib.error.HTTPError as he:
        status_code = he.code
        response_headers = dict(he.headers)
        try:
            response_body = he.read().decode("utf-8", errors="replace")
        except Exception:
            response_body = ""
        error = he
    except Exception as e:
        error = e
    finally:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

    return {
        "status_code": status_code,
        "elapsed_ms": elapsed_ms,
        "headers": response_headers,
        "body": response_body,
        "error": error
    }

def run_suite():
    opener, cookie_jar = create_client(proxy_url=None)
    
    checklist = [
        {"id": 1, "name": "基础连接与参数配置 (GET /)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 2, "name": "动态 CSP 白名单匹配 (index.html 内联脚本)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 3, "name": "Apple 胶囊圆角与无缓存头 (ds.css & avatar.css)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 4, "name": "首屏 Bootstrap 接口 (GET /api/bootstrap)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 5, "name": "管理员登录与会话双称号 (POST /api/auth/login)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 6, "name": "每日签到状态与连签 (GET /api/checkin/status)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 7, "name": "每日一言与幸运值呈现 (todayLuck & dailyQuote)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 8, "name": "签到同日重复防重拦截 (POST /api/checkin -> 409)", "pass": False, "latency": 0.0, "details": ""},
        {"id": 9, "name": "广场推荐帖与版块数据 (GET /api/recommend & block)", "pass": False, "latency": 0.0, "details": ""}
    ]

    print("================================================================================")
    print(" 开��执行本地测试页参数配置与全状态指标自动化校验套件")
    print(f" 目标基准地址: {BASE_URL}")
    print("================================================================================\n")

    # 1. 基础连接与参数配置
    res1 = execute_request(opener, f"{BASE_URL}/", headers={"X-Test-Trace": "Trace-001"})
    checklist[0]["latency"] = res1["elapsed_ms"]
    if res1["status_code"] == 200 and "三初" in res1["body"]:
        checklist[0]["pass"] = True
        checklist[0]["details"] = f"HTTP 200, 响应大小: {len(res1['body'])} 字符, 耗时: {res1['elapsed_ms']:.2f}ms"
    else:
        checklist[0]["details"] = f"状态异常: {res1['status_code']}, 错误: {res1['error']}"

    # 2. 动态 CSP 白名单匹配
    res2 = execute_request(opener, f"{BASE_URL}/index.html")
    checklist[1]["latency"] = res2["elapsed_ms"]
    csp_header = res2["headers"].get("Content-Security-Policy", "")
    inline_scripts = re.findall(r'<script(?:\s+[^>]*)?>([\s\S]*?)</script>', res2["body"], re.IGNORECASE)
    valid_scripts = [s for s in inline_scripts if s.strip()]
    csp_all_ok = True
    verified_hashes = []
    for s in valid_scripts:
        digest = hashlib.sha256(s.encode("utf-8")).digest()
        import base64
        b64_hash = base64.b64encode(digest).decode("ascii")
        verified_hashes.append(b64_hash)
        if f"'sha256-{b64_hash}'" not in csp_header:
            csp_all_ok = False
            break
    if res2["status_code"] == 200 and csp_all_ok and len(valid_scripts) > 0:
        checklist[1]["pass"] = True
        checklist[1]["details"] = f"动态计算 {len(valid_scripts)} 个内联脚本哈希，全部匹配 CSP 白名单"
    else:
        checklist[1]["details"] = f"CSP 未完全覆盖内联脚本 (ok={csp_all_ok})"

    # 3. Apple 胶囊圆角与静态资源无缓存头
    res_ds = execute_request(opener, f"{BASE_URL}/ds.css")
    res_av = execute_request(opener, f"{BASE_URL}/components/avatar.css")
    checklist[2]["latency"] = (res_ds["elapsed_ms"] + res_av["elapsed_ms"]) / 2.0
    ds_has_pill = ".ds-badge--ownner" in res_ds["body"] and "var(--ds-radius-pill" in res_ds["body"]
    av_has_pill = ".av-lv" in res_av["body"] and "var(--ds-radius-pill" in res_av["body"]
    is_no_cache = "no-cache" in res_ds["headers"].get("Cache-Control", "") and "no-cache" in res_av["headers"].get("Cache-Control", "")
    if ds_has_pill and av_has_pill and is_no_cache:
        checklist[2]["pass"] = True
        checklist[2]["details"] = "包含 --ds-radius-pill 规则且开发环境���回 no-cache 避免旧样式卡死"
    else:
        checklist[2]["details"] = f"ds_has_pill={ds_has_pill}, av_has_pill={av_has_pill}, no_cache={is_no_cache}"

    # 4. 首屏 Bootstrap 接口
    res4 = execute_request(opener, f"{BASE_URL}/api/bootstrap")
    checklist[3]["latency"] = res4["elapsed_ms"]
    try:
        boot_data = json.loads(res4["body"])
        if res4["status_code"] == 200 and boot_data.get("initialized") is True:
            checklist[3]["pass"] = True
            checklist[3]["details"] = f"initialized=True, 站点: {boot_data.get('config', {}).get('siteName')}, 耗时: {res4['elapsed_ms']:.2f}ms"
        else:
            checklist[3]["details"] = f"返回数据不满足预期: {res4['body'][:100]}"
    except Exception as e:
        checklist[3]["details"] = f"JSON 解析失败: {e}"

    # 5. 管理员登录与会话双称号
    res5 = execute_request(opener, f"{BASE_URL}/api/auth/login", method="POST", body={"account": "20240001", "password": "admin123456"})
    checklist[4]["latency"] = res5["elapsed_ms"]
    logged_in_user = None
    try:
        login_res = json.loads(res5["body"])
        logged_in_user = login_res.get("data", {}).get("user", {})
        titles = logged_in_user.get("titles", [])
        if res5["status_code"] == 200 and "Ownner" in titles and logged_in_user.get("level") == 6:
            checklist[4]["pass"] = True
            checklist[4]["details"] = f"用户: {logged_in_user.get('name')}, 等级: Lv{logged_in_user.get('level')}, 称号: {titles}"
        else:
            checklist[4]["details"] = f"登录状态异常: {login_res}"
    except Exception as e:
        checklist[4]["details"] = f"解析失败: {e}"

    # 6 & 7. 每日签到状态、连签、每日一言与幸运值
    res6 = execute_request(opener, f"{BASE_URL}/api/checkin/status")
    checklist[5]["latency"] = res6["elapsed_ms"]
    try:
        chk_status = json.loads(res6["body"]).get("data", {})
        checked_in = chk_status.get("checkedInToday")
        luck = chk_status.get("todayLuck")
        tier = chk_status.get("todayLuckTier", "")
        quote = chk_status.get("dailyQuote")
        streak = chk_status.get("streak")

        if not checked_in:
            # 执行签到以产生今日数据
            res_do_chk = execute_request(opener, f"{BASE_URL}/api/checkin", method="POST", body={})
            chk_post_data = json.loads(res_do_chk["body"]).get("data", {})
            checked_in = chk_post_data.get("checkedInToday")
            luck = chk_post_data.get("todayLuck")
            tier = chk_post_data.get("todayLuckTier", "")
            quote = chk_post_data.get("dailyQuote")
            streak = chk_post_data.get("streak")

        if checked_in:
            checklist[5]["pass"] = True
            checklist[5]["details"] = f"checkedInToday=True, 连续签到 {streak} 天, 总签到 {chk_status.get('totalCheckins', 1)} 次"
        else:
            checklist[5]["details"] = "签到状态未能成功标记为已签到"

        checklist[6]["latency"] = res6["elapsed_ms"]
        if luck is not None and quote:
            checklist[6]["pass"] = True
            checklist[6]["details"] = f"幸运值: {luck} ({tier}) · 每日一言: 「{quote[:24]}...」"
        else:
            checklist[6]["details"] = f"luck={luck}, quote={quote}"
    except Exception as e:
        checklist[5]["details"] = f"异常: {e}"
        checklist[6]["details"] = f"异常: {e}"

    # 8. 每日签到同日重复防重拦截 (409)
    res8 = execute_request(opener, f"{BASE_URL}/api/checkin", method="POST", body={})
    checklist[7]["latency"] = res8["elapsed_ms"]
    try:
        err_data = json.loads(res8["body"])
        if res8["status_code"] == 409 and err_data.get("error", {}).get("code") == "ALREADY_CHECKED_IN":
            checklist[7]["pass"] = True
            checklist[7]["details"] = f"HTTP 409, code={err_data['error']['code']}, 提示: {err_data['error']['message']}"
        else:
            checklist[7]["details"] = f"防重未生效: status={res8['status_code']}, body={res8['body'][:80]}"
    except Exception as e:
        checklist[7]["details"] = f"校验异常: {e}"

    # 9. 广场推荐流与版块数据
    res9_rec = execute_request(opener, f"{BASE_URL}/api/recommend")
    res9_blk = execute_request(opener, f"{BASE_URL}/api/block/list")
    checklist[8]["latency"] = (res9_rec["elapsed_ms"] + res9_blk["elapsed_ms"]) / 2.0
    try:
        rec_data = json.loads(res9_rec["body"]).get("data", {})
        blk_data = json.loads(res9_blk["body"]).get("data", {})
        if res9_rec["status_code"] == 200 and res9_blk["status_code"] == 200:
            blocks = [b.get("slug") for b in blk_data.get("items", [])]
            checklist[8]["pass"] = True
            checklist[8]["details"] = f"版块: {blocks}, 置顶: {len(rec_data.get('pinned', []))} 篇, 广场: {len(rec_data.get('items', []))} 篇"
        else:
            checklist[8]["details"] = f"rec={res9_rec['status_code']}, blk={res9_blk['status_code']}"
    except Exception as e:
        checklist[8]["details"] = f"异常: {e}"

    # 格式化输出最终报告
    print(f"{'序号':<4} | {'覆盖检测项':<32} | {'状态':<6} | {'耗时 (ms)':<10} | {'详细指标与核验结果'}")
    print("-" * 110)
    for item in checklist:
        status_str = "PASS" if item["pass"] else "FAIL"
        print(f"{item['id']:<4} | {item['name']:<32} | {status_str:<6} | {item['latency']:>8.2f}ms | {item['details']}")
    print("-" * 110)
    passed_count = sum(1 for it in checklist if it["pass"])
    print(f"\n自动化校验汇总: 全部 {len(checklist)} 项测试，成功通过 {passed_count} 项，失败 {len(checklist) - passed_count} 项\n")
    return passed_count == len(checklist)

if __name__ == "__main__":
    ok = run_suite()
    sys.exit(0 if ok else 1)
