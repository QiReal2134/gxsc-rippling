#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
本地测试页访问与指标采集脚本
功能：
  1. 支持自定义请求头（User-Agent、Accept、Referer 等）
  2. 支持配置代理参数（HTTP / HTTPS 代理，默认可为空或按需指定）
  3. 完整覆盖输出三大指标：状态码 (Status Code)、响应内容 (Response Body / Excerpt)、请求耗时 (Elapsed Time)
"""

import urllib.request
import urllib.parse
import urllib.error
import time
import json
import sys

def test_endpoint(
    url: str = "http://127.0.0.1:8788/",
    proxy_url: str = None,
    headers: dict = None,
    timeout: float = 10.0,
    max_body_preview: int = 500
):
    """
    访问指定页面并输出状态码、响应内容与耗时。
    
    :param url: 目标 URL
    :param proxy_url: 代理地址，例如 'http://127.0.0.1:7890'，若无需代理则传 None
    :param headers: 自定义请求头字典
    :param timeout: 超时时间（秒）
    :param max_body_preview: 响应内容截取预览的最大字符数
    """
    # 1. 默认请求头配置
    default_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Connection": "close"
    }
    if headers:
        default_headers.update(headers)

    # 2. 构建 Handler 与 Opener（代理参数配置）
    handlers = []
    if proxy_url:
        proxy_handler = urllib.request.ProxyHandler({
            "http": proxy_url,
            "https": proxy_url
        })
        handlers.append(proxy_handler)
        print(f"[配置] 已启用代理: {proxy_url}")
    else:
        # 未配置代理时，显式绕过系统环境变量中的全局代理（适合直连测试 127.0.0.1）
        handlers.append(urllib.request.ProxyHandler({}))
        print("[配置] 未配置代理，采用直连模式 (Direct Connection)")

    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(url, headers=default_headers, method="GET")

    print(f"[发起请求] 目标 URL: {url}")
    print(f"[请求头] {json.dumps(default_headers, indent=2, ensure_ascii=False)}")
    print("-" * 60)

    # 3. 记录耗时并执行请求
    start_time = time.perf_counter()
    status_code = None
    response_body = ""
    error_msg = None

    try:
        with opener.open(req, timeout=timeout) as response:
            status_code = response.status
            raw_bytes = response.read()
            # 尝试按 utf-8 解码，失败则回退到 gbk / 忽略错误
            try:
                response_body = raw_bytes.decode("utf-8")
            except UnicodeDecodeError:
                response_body = raw_bytes.decode("gbk", errors="replace")
    except urllib.error.HTTPError as he:
        # 服务端返回了 4xx / 5xx 状态码
        status_code = he.code
        try:
            response_body = he.read().decode("utf-8", errors="replace")
        except Exception:
            response_body = f"<无法读取错误响应流: {he}>"
    except Exception as e:
        error_msg = str(e)
    finally:
        end_time = time.perf_counter()
        elapsed_ms = (end_time - start_time) * 1000

    # 4. 汇总输出三大指标
    print("【加载指标检测结果】")
    print(f"1. 状态码 (Status Code) : {status_code if status_code is not None else 'N/A (请求异常)'}")
    print(f"2. 请求耗时 (Elapsed Time): {elapsed_ms:.2f} ms ({elapsed_ms / 1000:.4f} s)")
    
    if error_msg:
        print(f"3. 响应内容 (Response Body): [请��失败] {error_msg}")
        return False

    print("3. 响应内容 (Response Body):")
    if len(response_body) > max_body_preview:
        preview = response_body[:max_body_preview]
        print(f"--- 响应前 {max_body_preview} 字符预览（总长 {len(response_body)} 字符）---")
        print(preview)
        print("\n--- [内容截断] ---")
    else:
        print(f"--- 完整响应（共 {len(response_body)} 字符）---")
        print(response_body)
    print("=" * 60)

    return status_code == 200

if __name__ == "__main__":
    # 可在此传入自定义目标 URL、代理地址或请求头
    target_url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8788/"
    
    # 如需使用代理，可解开下行注释并设置实际代理端口，例如: proxy = "http://127.0.0.1:7890"
    proxy = None 

    custom_headers = {
        "X-Test-Client": "RipplingMonitor/1.0",
        "Cache-Control": "no-cache"
    }

    test_endpoint(
        url=target_url,
        proxy_url=proxy,
        headers=custom_headers,
        timeout=5.0
    )
