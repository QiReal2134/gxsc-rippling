#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:-test.qireal.cn}"
REPO="${REPO:-QiReal2134/gxsc-rippling}"
VERSION="${VERSION:-v1.0.1}"
APP_DIR="/opt/gxsc-rippling"
PORT="${PORT:-8788}"

download_with_fallback() {
  local out="$1"
  shift
  for url in "$@"; do
    echo "    尝试下载: $url"
    if curl -fsSL --retry 2 --connect-timeout 10 "$url" -o "$out"; then
      return 0
    fi
  done
  return 1
}

if [[ "$(id -u)" -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行此脚本" >&2
  exit 1
fi

echo "==> [1/5] 检查基础工具与 Node.js (>= 22.5)..."
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl tar xz-utils ca-certificates openssl
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y -q curl tar xz ca-certificates openssl
elif command -v yum >/dev/null 2>&1; then
  yum install -y -q curl tar xz ca-certificates openssl
fi

need_node=1
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node -v | sed 's/^v//')"
  NODE_MAJOR="${NODE_VER%%.*}"
  if [[ "$NODE_MAJOR" -ge 22 ]]; then
    need_node=0
    echo "    已检测到 Node.js v${NODE_VER}"
  fi
fi

if [[ "$need_node" -eq 1 ]]; then
  ARCH_RAW="$(uname -m)"
  case "$ARCH_RAW" in
    x86_64|amd64) NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    *) echo "不支持的 CPU 架构: $ARCH_RAW" >&2; exit 1 ;;
  esac
  NODE_PKG="$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -oE "node-v24\.[0-9]+\.[0-9]+-linux-${NODE_ARCH}\.tar\.xz" | head -n1)"
  if [[ -z "$NODE_PKG" ]]; then
    echo "无法解析 Node 24 安装包版本" >&2
    exit 1
  fi
  echo "    正在安装 ${NODE_PKG}..."
  curl -fsSL "https://nodejs.org/dist/latest-v24.x/${NODE_PKG}" -o "/tmp/${NODE_PKG}"
  tar -xJf "/tmp/${NODE_PKG}" -C /usr/local --strip-components=1
  rm -f "/tmp/${NODE_PKG}"
  echo "    Node.js 已安装: $(node -v)"
fi

echo "==> [2/5] 下载并解压 ${REPO} (${VERSION})..."
mkdir -p "${APP_DIR}/.data"
TMP_TGZ="/tmp/gxsc-${VERSION}.tar.gz"
download_with_fallback "$TMP_TGZ" \
  "https://codeload.github.com/${REPO}/tar.gz/refs/tags/${VERSION}" \
  "https://github.com/${REPO}/archive/refs/tags/${VERSION}.tar.gz" \
  "https://ghfast.top/https://github.com/${REPO}/archive/refs/tags/${VERSION}.tar.gz" \
  "https://gh-proxy.com/https://github.com/${REPO}/archive/refs/tags/${VERSION}.tar.gz" || {
  echo "下载源码包失败，请检查服务器到 GitHub 的网络连接" >&2
  exit 1
}
tar -xzf "$TMP_TGZ" -C "$APP_DIR" --strip-components=1
rm -f "$TMP_TGZ"

echo "==> [3/5] 生成生产环境配置 ${APP_DIR}/.env..."
if [[ ! -f "${APP_DIR}/.env" ]]; then
  SETUP_TOKEN="$(openssl rand -hex 24)"
  cat > "${APP_DIR}/.env" <<EOF
NODE_ENV=production
AUTO_SEED=false
HOST=127.0.0.1
PORT=${PORT}
TRUST_PROXY=true
TRUSTED_ORIGINS=https://${DOMAIN},http://${DOMAIN}
ALLOWED_HOSTS=${DOMAIN},127.0.0.1:${PORT},localhost:${PORT}
SQLITE_PATH=${APP_DIR}/.data/rippling.sqlite
SETUP_TOKEN=${SETUP_TOKEN}
EOF
  chmod 600 "${APP_DIR}/.env"
else
  echo "    保留已有 ${APP_DIR}/.env"
fi

echo "==> [4/5] 配置 systemd 服务 gxsc-rippling..."
cat > /etc/systemd/system/gxsc-rippling.service <<EOF
[Unit]
Description=GXSC Rippling Campus Forum
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=/usr/local/bin/node ${APP_DIR}/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# 若 node 不在 /usr/local/bin/node，则修正 ExecStart 路径
NODE_BIN="$(command -v node)"
sed -i "s|/usr/local/bin/node|${NODE_BIN}|g" /etc/systemd/system/gxsc-rippling.service

systemctl daemon-reload
systemctl enable --now gxsc-rippling
systemctl restart gxsc-rippling

echo "==> [5/5] 配置反向代理绑定域名 ${DOMAIN}..."
if systemctl is-active --quiet nginx 2>/dev/null; then
  mkdir -p /etc/nginx/conf.d
  cat > "/etc/nginx/conf.d/${DOMAIN}.conf" <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
  nginx -t && systemctl reload nginx
  echo "    已配置 Nginx 反向代理（HTTP 80）；如需 HTTPS 可执行: certbot --nginx -d ${DOMAIN}"
else
  if ! command -v caddy >/dev/null 2>&1; then
    ARCH_RAW="$(uname -m)"
    case "$ARCH_RAW" in
      x86_64|amd64) CADDY_ARCH="amd64" ;;
      aarch64|arm64) CADDY_ARCH="arm64" ;;
      *) echo "不支持的 Caddy 架构: $ARCH_RAW" >&2; exit 1 ;;
    esac
    download_with_fallback /tmp/caddy_dl \
      "https://caddyserver.com/api/download?os=linux&arch=${CADDY_ARCH}" \
      "https://ghfast.top/https://github.com/caddyserver/caddy/releases/download/v2.9.1/caddy_2.9.1_linux_${CADDY_ARCH}.tar.gz" || {
      echo "Caddy 下载失败" >&2
      exit 1
    }
    if tar -tzf /tmp/caddy_dl >/dev/null 2>&1; then
      tar -xzf /tmp/caddy_dl -C /usr/local/bin caddy
      rm -f /tmp/caddy_dl
    else
      mv /tmp/caddy_dl /usr/local/bin/caddy
    fi
    chmod +x /usr/local/bin/caddy
  fi
  mkdir -p /etc/caddy
  cat > /etc/caddy/Caddyfile <<EOF
${DOMAIN} {
    reverse_proxy 127.0.0.1:${PORT}
}
EOF
  cat > /etc/systemd/system/caddy.service <<EOF
[Unit]
Description=Caddy Web Server
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now caddy
  systemctl restart caddy
  echo "    已配置 Caddy 自动 HTTPS 反向代理 (${DOMAIN} -> 127.0.0.1:${PORT})"
fi

SETUP_VAL="$(grep '^SETUP_TOKEN=' "${APP_DIR}/.env" | cut -d= -f2- || true)"
echo ""
echo "========================================================"
echo "  GXSC Rippling 部署完成！"
echo "  访问地址: https://${DOMAIN}"
echo "  本地健康检查: curl -s http://127.0.0.1:${PORT}/api/health"
echo "  首次初始化管理员（请修改学号与强密码）："
echo "    curl -X POST https://${DOMAIN}/api/setup/initialize \\"
echo "      -H 'Content-Type: application/json' \\"
echo "      -H 'x-setup-token: ${SETUP_VAL}' \\"
echo "      -d '{\"adminStudentId\":\"20240001\",\"adminPassword\":\"ChangeMe123456!\"}'"
echo "========================================================"
