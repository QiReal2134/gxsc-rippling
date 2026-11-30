#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# GXSC Rippling Linux 一键部署 / 升级 / 运维脚本
# 用法:
#   bash deploy-linux.sh setup [domain] [options]   首次安装（默认子命令，兼容旧用法）
#   bash deploy-linux.sh update [options]           安全升级（自动备份、迁移、健康检查、失败回滚）
#   bash deploy-linux.sh rollback [options]         回滚到上一版本代码
#   bash deploy-linux.sh status [options]           查看运行状态、版本与健康检查
# ==============================================================================

REPO="${REPO:-QiReal2134/gxsc-rippling}"
VERSION="${VERSION:-latest}"
APP_DIR="${APP_DIR:-/opt/gxsc-rippling}"
PORT="${PORT:-8788}"
DOMAIN="${DOMAIN:-}"
ADMIN_ID="${ADMIN_ID:-}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
SITE_NAME="${SITE_NAME:-}"
CDN_PROVIDER="${CDN_PROVIDER:-}"
CDN_DOMAIN="${CDN_DOMAIN:-}"
CDN_IP_HEADER="${CDN_IP_HEADER:-}"
CDN_STATIC_TTL="${CDN_STATIC_TTL:-}"
GITHUB_MIRROR="${GITHUB_MIRROR:-}"
FORCE_UPDATE=0
FORCE_PROXY=0
ASSUME_YES=0
ACTION=""
CLEANUP_PATHS=()

cleanup_temps() {
  local p
  for p in "${CLEANUP_PATHS[@]:-}"; do
    [[ -n "$p" ]] && rm -rf "$p"
  done
}
trap cleanup_temps EXIT

register_temp() {
  CLEANUP_PATHS+=("$1")
}

usage() {
  cat <<'EOF'
GXSC Rippling 部署与升级工具

用法:
  deploy-linux.sh [setup|update|rollback|status|cdn] [选项]

子命令:
  setup [domain]     首次安装并配置 systemd + Nginx/Caddy（默认）
  update             安全升级代码与数据库（保留 .env 与 .data，失败自动回滚）
  rollback           手动回滚到最近一次 update 前的代码快照
  status             查看当前版本、服务状态、健康检查与初始化状态
  cdn                一键配置或切换 CDN 预设（Cloudflare/阿里云/腾讯云/EdgeOne/七牛/自定义）

常用选项:
  --domain <域名>         绑定域名（setup 默认 test.qireal.cn）
  --version <标签/分支>   指定版本标签或分支（默认 latest，自动获取最新 Release）
  --repo <owner/repo>     GitHub 仓库（默认 QiReal2134/gxsc-rippling）
  --port <端口>           本地监听端口（默认 8788）
  --app-dir <路径>        安装目录（默认 /opt/gxsc-rippling）
  --admin-id <学号>       setup 时自动初始化站长学号（需配合 --admin-password）
  --admin-password <密码> setup 时自动初始化站长密码（至少 8 位）
  --site-name <名称>      setup 时自动初始化的站点名称
  --cdn <预设>            CDN 服务商: none|cloudflare|aliyun|tencent|edgeone|qiniu|custom
  --cdn-domain <域名>     CDN 加速域名或 Origin（多个用逗号分隔）
  --cdn-ip-header <头>    自定义真实客户端 IP 请求头（可选）
  --cdn-ttl <秒数>        静态资源缓存秒数（默认 300）
  --force                 update 时即使版本相同也强制覆盖更新
  --force-proxy           setup 时强制重写已有 Nginx/Caddy 配置
  -y, --yes               非交互模式，跳过确认提示
  -h, --help              显示此帮助信息
EOF
}

# 安装目录安全门禁：本脚本以 root 运行，会对 APP_DIR 执行 chown -R / chmod -R / mv / rm -rf。
# 任何非法路径（根目录、系统目录、含 .. 的相对路径）都必须在解析参数阶段直接拒绝，
# 否则一条 `--app-dir /` 就会重写全系统权限并递归删除关键目录。
APP_DIR_VALIDATED=0

validate_app_dir() {
  local raw="${APP_DIR}"
  if [[ -z "$raw" ]]; then
    echo "无效安装目录：不能为空" >&2
    exit 1
  fi
  if [[ "$raw" != /* ]]; then
    echo "无效安装目录：必须使用绝对路径（当前: ${raw}）" >&2
    exit 1
  fi
  case "/${raw}/" in
    */../*)
      echo "无效安装目录：不允许包含 .. 路径段（当前: ${raw}）" >&2
      exit 1
      ;;
  esac

  local normalized
  normalized="$(realpath -m -- "$raw" 2>/dev/null || printf '%s' "${raw%/}")"
  [[ -n "$normalized" ]] || normalized="/"

  # 1) 拒绝系统关键目录本身
  case "$normalized" in
    /|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/media|/mnt|/opt|/proc|/root|/run|/sbin|/srv|/sys|/tmp|/usr|/var|/var/www|/usr/local)
      echo "拒绝将系统目录用作安装目录: ${normalized}" >&2
      echo "请改用其下的独立子目录，例如 /opt/gxsc-rippling" >&2
      exit 1
      ;;
    /bin/*|/boot/*|/dev/*|/etc/*|/lib/*|/lib64/*|/proc/*|/run/*|/sbin/*|/sys/*|/usr/bin/*|/usr/sbin/*|/usr/lib/*|/usr/lib64/*|/usr/share/*|/var/lib/*|/var/log/*)
      echo "拒绝在系统目录内安装: ${normalized}" >&2
      echo "请改用 /opt、/srv、/home、/var/www 或 /usr/local 下的独立子目录" >&2
      exit 1
      ;;
  esac

  # 2) 至少两级深度，避免 /xxx 这类顶级目录被整体 chown/递归删除
  if [[ "$normalized" != /*/* ]]; then
    echo "拒绝将顶级目录用作安装目录: ${normalized}" >&2
    exit 1
  fi

  APP_DIR="$normalized"
  APP_DIR_VALIDATED=1
}

# 破坏性操作的二次防线：即使有人绕过 parse_args 直接调用函数，也不允许在未校验目录上操作
require_valid_app_dir() {
  if [[ "${APP_DIR_VALIDATED}" != "1" ]]; then
    echo "内部错误：安装目录未通过安全校验，已中止破坏性操作（${APP_DIR}）" >&2
    exit 1
  fi
  case "${APP_DIR}" in
    ""|"/"|/bin|/boot|/dev|/etc|/lib|/lib64|/proc|/run|/sbin|/sys|/usr|/var)
      echo "内部错误：安装目录非法，已中止破坏性操作（${APP_DIR}）" >&2
      exit 1
      ;;
  esac
}

parse_args() {
  if [[ $# -gt 0 ]]; then
    case "$1" in
      setup|update|rollback|status|cdn)
        ACTION="$1"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      -*)
        ACTION="setup"
        ;;
      *)
        # 兼容旧用法：deploy-linux.sh test.qireal.cn
        ACTION="setup"
        DOMAIN="$1"
        shift
        ;;
    esac
  else
    ACTION="setup"
  fi

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --domain)         DOMAIN="${2:-}"; shift 2 ;;
      --version)        VERSION="${2:-}"; shift 2 ;;
      --repo)           REPO="${2:-}"; shift 2 ;;
      --port)           PORT="${2:-}"; shift 2 ;;
      --app-dir)        APP_DIR="${2:-}"; shift 2 ;;
      --admin-id)       ADMIN_ID="${2:-}"; shift 2 ;;
      --admin-password) ADMIN_PASSWORD="${2:-}"; shift 2 ;;
      --site-name)      SITE_NAME="${2:-}"; shift 2 ;;
      --cdn|--provider) CDN_PROVIDER="${2:-}"; shift 2 ;;
      --cdn-domain)     CDN_DOMAIN="${2:-}"; shift 2 ;;
      --cdn-ip-header)  CDN_IP_HEADER="${2:-}"; shift 2 ;;
      --cdn-ttl)        CDN_STATIC_TTL="${2:-}"; shift 2 ;;
      --mirror)         GITHUB_MIRROR="${2:-}"; shift 2 ;;
      --force)          FORCE_UPDATE=1; shift ;;
      --force-proxy)    FORCE_PROXY=1; shift ;;
      -y|--yes)         ASSUME_YES=1; shift ;;
      -h|--help)        usage; exit 0 ;;
      *)
        if [[ "$ACTION" == "setup" && -z "$DOMAIN" && "$1" != -* ]]; then
          DOMAIN="$1"
          shift
        else
          echo "未知参数: $1" >&2
          usage
          exit 1
        fi
        ;;
    esac
  done

  if [[ -z "$DOMAIN" ]]; then
    DOMAIN="test.qireal.cn"
  fi

  if [[ ${#DOMAIN} -gt 253 ]] || [[ ! "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$ ]]; then
    echo "无效域名: ${DOMAIN}" >&2
    exit 1
  fi

  if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PORT < 1 || PORT > 65535 )); then
    echo "无效端口 (需为 1-65535): ${PORT}" >&2
    exit 1
  fi

  validate_app_dir
}

require_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    echo "请使用 root 或 sudo 运行此脚本" >&2
    exit 1
  fi
}

log_step() { echo "==> $*"; }
log_info() { echo "    $*"; }
log_warn() { echo "    [警告] $*" >&2; }

download_with_fallback() {
  local out="$1"
  shift
  for url in "$@"; do
    log_info "尝试下载: $url"
    if curl -fsSL --retry 2 --connect-timeout 10 --max-time 120 "$url" -o "$out"; then
      return 0
    fi
  done
  return 1
}

download_tarball_verified() {
  local ref_type="$1" # tags | heads
  local ref_name="$2"
  local out="$3"
  local urls=(
    "https://codeload.github.com/${REPO}/tar.gz/refs/${ref_type}/${ref_name}"
    "https://github.com/${REPO}/archive/refs/${ref_type}/${ref_name}.tar.gz"
  )
  if [[ -n "$GITHUB_MIRROR" ]]; then
    local clean_mirror="${GITHUB_MIRROR%/}"
    urls+=("${clean_mirror}/https://github.com/${REPO}/archive/refs/${ref_type}/${ref_name}.tar.gz")
  fi
  for url in "${urls[@]}"; do
    log_info "尝试下载: $url"
    if curl -fsSL --retry 2 --connect-timeout 10 --max-time 120 "$url" -o "$out"; then
      if tar -tzf "$out" >/dev/null 2>&1; then
        return 0
      fi
      log_warn "下载文件不是有效的 tar.gz 压缩包，切换下一源..."
      rm -f "$out"
    fi
  done
  return 1
}

resolve_version() {
  local requested="$1"
  if [[ "$requested" != "latest" ]]; then
    echo "$requested"
    return 0
  fi

  local tag=""
  local eff_url=""
  eff_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --connect-timeout 8 --max-time 15 "https://github.com/${REPO}/releases/latest" 2>/dev/null || true)"
  if [[ "$eff_url" == *"/releases/tag/"* ]]; then
    tag="${eff_url##*/releases/tag/}"
    tag="${tag%%[?#]*}"
  fi

  if [[ -z "$tag" ]]; then
    local api_json=""
    api_json="$(curl -fsSL --connect-timeout 8 --max-time 15 "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null || true)"
    if [[ -n "$api_json" ]]; then
      tag="$(printf '%s' "$api_json" | grep -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/')"
    fi
  fi

  if [[ -n "$tag" ]]; then
    echo "$tag"
  else
    log_warn "未能解析最新 Release 标签，回退到 main 分支"
    echo "main"
  fi
}

fetch_and_stage_release() {
  local ver="$1"
  local stage_dir="$2"
  local tmp_tgz
  tmp_tgz="$(mktemp "${TMPDIR:-/tmp}/gxsc-release.XXXXXX.tar.gz")"
  register_temp "$tmp_tgz"

  mkdir -p "$stage_dir"
  if [[ "$ver" == "main" || "$ver" == "master" ]]; then
    download_tarball_verified "heads" "$ver" "$tmp_tgz" || {
      echo "下载分支源码失败 (${REPO}@${ver})，请检查网络连接" >&2
      return 1
    }
  else
    if ! download_tarball_verified "tags" "$ver" "$tmp_tgz"; then
      log_warn "按 tag (${ver}) 下载失败，尝试按分支 (${ver}) 下载..."
      download_tarball_verified "heads" "$ver" "$tmp_tgz" || {
        echo "下载源码包失败 (${REPO}@${ver})，请检查服务器到 GitHub 的网络连接" >&2
        return 1
      }
    fi
  fi

  tar -xzf "$tmp_tgz" -C "$stage_dir" --strip-components=1
  rm -f "$tmp_tgz"

  if [[ ! -f "${stage_dir}/server.mjs" || ! -f "${stage_dir}/package.json" ]]; then
    echo "解压校验失败：缺少 server.mjs 或 package.json" >&2
    return 1
  fi
}

ensure_base_tools() {
  local missing=0
  for cmd in curl tar xz openssl; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      missing=1
      break
    fi
  done
  if [[ "$missing" -eq 0 ]]; then
    log_info "基础工具已就绪 (curl, tar, xz, openssl)"
    return 0
  fi

  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq
    apt-get install -y -qq curl tar xz-utils ca-certificates openssl
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q curl tar xz ca-certificates openssl
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q curl tar xz ca-certificates openssl
  fi
}

ensure_nodejs() {
  local need_node=1
  if command -v node >/dev/null 2>&1; then
    local node_ver node_major node_minor
    node_ver="$(node -v | sed 's/^v//')"
    node_major="${node_ver%%.*}"
    node_minor="$(printf '%s' "$node_ver" | cut -d. -f2)"
    if [[ "$node_major" -gt 22 ]] || [[ "$node_major" -eq 22 && "${node_minor:-0}" -ge 5 ]]; then
      need_node=0
      log_info "已检测到 Node.js v${node_ver}"
    fi
  fi

  if [[ "$need_node" -eq 1 ]]; then
    local arch_raw node_arch node_shasums node_pkg node_sha
    arch_raw="$(uname -m)"
    case "$arch_raw" in
      x86_64|amd64) node_arch="x64" ;;
      aarch64|arm64) node_arch="arm64" ;;
      *) echo "不支持的 CPU 架构: $arch_raw" >&2; exit 1 ;;
    esac
    node_shasums="$(curl -fsSL --connect-timeout 10 --max-time 30 https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt)"
    node_pkg="$(printf '%s\n' "$node_shasums" | grep -oE "node-v24\.[0-9]+\.[0-9]+-linux-${node_arch}\.tar\.xz" | head -n1)"
    node_sha="$(printf '%s\n' "$node_shasums" | awk -v pkg="$node_pkg" '$2 == pkg {print $1; exit}')"
    if [[ -z "$node_pkg" || -z "$node_sha" ]]; then
      echo "无法解析 Node 24 安装包版本或校验和" >&2
      exit 1
    fi
    local node_tmp_dir
    node_tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/gxsc-node.XXXXXX")"
    register_temp "$node_tmp_dir"
    local node_tar="${node_tmp_dir}/${node_pkg}"
    log_info "正在安装 ${node_pkg}..."
    curl -fsSL --connect-timeout 10 --max-time 180 "https://nodejs.org/dist/latest-v24.x/${node_pkg}" -o "$node_tar"
    echo "${node_sha}  ${node_tar}" | sha256sum -c -
    tar -xJf "$node_tar" -C /usr/local --strip-components=1
    rm -rf "$node_tmp_dir"
    log_info "Node.js 已安装: $(node -v)"
  fi
}

get_env_val() {
  local key="$1"
  local env_file="${APP_DIR}/.env"
  if [[ -f "$env_file" ]]; then
    grep "^${key}=" "$env_file" | head -n1 | cut -d= -f2- || true
  fi
}

wait_for_health() {
  local port="$1"
  local retries="${2:-15}"
  local i=1
  while [[ "$i" -le "$retries" ]]; do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

run_migrations_safe() {
  local db_path="${1:-${APP_DIR}/.data/rippling.sqlite}"
  local node_bin
  node_bin="$(command -v node)"
  su -s /bin/sh rippling -c 'AUTO_SEED=false SQLITE_PATH="$1" exec "$2" "$3" --no-seed' -- "$db_path" "$node_bin" "${APP_DIR}/scripts/migrate.mjs"
}

apply_app_permissions() {
  require_valid_app_dir
  chown -R root:rippling "${APP_DIR}"
  chmod -R u=rwX,g=rX,o= "${APP_DIR}"
  if [[ -d "${APP_DIR}/.data" ]]; then
    chown -R rippling:rippling "${APP_DIR}/.data"
    chmod 750 "${APP_DIR}/.data"
  fi
  if [[ -f "${APP_DIR}/.env" ]]; then
    chown root:root "${APP_DIR}/.env"
    chmod 600 "${APP_DIR}/.env"
  fi
}

sync_stage_to_app() {
  local stage_dir="$1"
  local backup_dir="$2"
  require_valid_app_dir

  if [[ -n "$backup_dir" ]]; then
    rm -rf "$backup_dir"
    mkdir -p "$backup_dir"
    for item in "${APP_DIR}"/* "${APP_DIR}"/.[!.]* "${APP_DIR}"/..?*; do
      [[ -e "$item" ]] || continue
      local base
      base="$(basename "$item")"
      case "$base" in
        .data|.env|.rollback-backup) continue ;;
        *) mv "$item" "${backup_dir}/${base}" ;;
      esac
    done
  fi

  cp -a "${stage_dir}/." "${APP_DIR}/"
  apply_app_permissions
}

install_prod_deps() {
  if [[ -f "${APP_DIR}/package-lock.json" ]]; then
    if [[ ! -d "${APP_DIR}/node_modules" || "${APP_DIR}/package-lock.json" -nt "${APP_DIR}/node_modules/.package-lock.json" ]]; then
      log_info "安装生产环境依赖 (npm ci --omit=dev --ignore-scripts)..."
      (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
    fi
  fi
}

backup_sqlite() {
  local db_file="${1:-${APP_DIR}/.data/rippling.sqlite}"
  [[ -f "$db_file" ]] || return 0
  local bdir
  bdir="$(dirname "$db_file")/backups"
  mkdir -p "$bdir"
  local ts
  ts="$(date +%Y%m%d-%H%M%S)"
  local out="${bdir}/rippling-${ts}.sqlite"
  cp -p "$db_file" "$out"
  [[ -f "${db_file}-wal" ]] && cp -p "${db_file}-wal" "${out}-wal" || true
  [[ -f "${db_file}-shm" ]] && cp -p "${db_file}-shm" "${out}-shm" || true
  chown -R rippling:rippling "$bdir"
  # 仅保留最近 5 份数据库备份
  { ls -1t "${bdir}"/rippling-*.sqlite 2>/dev/null || true; } | tail -n +6 | while IFS= read -r old; do
    [[ -n "$old" ]] && rm -f "$old" "${old}-wal" "${old}-shm"
  done || true
  log_info "已备份数据库: $out" >&2
  printf '%s\n' "$out"
}

restore_sqlite_backup() {
  local backup_file="$1"
  local db_file="$2"
  [[ -n "$backup_file" && -f "$backup_file" ]] || return 0
  rm -f "${db_file}-wal" "${db_file}-shm"
  cp -p "$backup_file" "$db_file"
  [[ -f "${backup_file}-wal" ]] && cp -p "${backup_file}-wal" "${db_file}-wal" || true
  [[ -f "${backup_file}-shm" ]] && cp -p "${backup_file}-shm" "${db_file}-shm" || true
  chown rippling:rippling "$db_file" "${db_file}-wal" "${db_file}-shm" 2>/dev/null || true
}

write_systemd_unit() {
  local node_bin
  node_bin="$(command -v node)"
  cat > /etc/systemd/system/gxsc-rippling.service <<EOF
[Unit]
Description=GXSC Rippling Campus Forum
After=network.target

[Service]
Type=simple
User=rippling
Group=rippling
NoNewPrivileges=true
PrivateTmp=true
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${node_bin} ${APP_DIR}/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

configure_reverse_proxy() {
  if systemctl is-active --quiet nginx 2>/dev/null; then
    local nginx_conf="/etc/nginx/conf.d/${DOMAIN}.conf"
    if [[ -f "$nginx_conf" && "$FORCE_PROXY" -eq 0 ]]; then
      log_info "保留已有 Nginx 配置: ${nginx_conf}（如需重写请加 --force-proxy）"
      return 0
    fi
    mkdir -p /etc/nginx/conf.d
    cat > "$nginx_conf" <<EOF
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
    log_info "已配置 Nginx 反向代理（HTTP 80）；如需 HTTPS 可执行: certbot --nginx -d ${DOMAIN}"
  else
    if ! command -v caddy >/dev/null 2>&1; then
      local arch_raw caddy_arch caddy_tmp
      arch_raw="$(uname -m)"
      case "$arch_raw" in
        x86_64|amd64) caddy_arch="amd64" ;;
        aarch64|arm64) caddy_arch="arm64" ;;
        *) echo "不支持的 Caddy 架构: $arch_raw" >&2; exit 1 ;;
      esac
      caddy_tmp="$(mktemp "${TMPDIR:-/tmp}/caddy_dl.XXXXXX.tar.gz")"
      register_temp "$caddy_tmp"
      local caddy_pkg="caddy_2.9.1_linux_${caddy_arch}.tar.gz"
      local caddy_urls=("https://github.com/caddyserver/caddy/releases/download/v2.9.1/${caddy_pkg}")
      local caddy_sum_urls=("https://github.com/caddyserver/caddy/releases/download/v2.9.1/caddy_2.9.1_checksums.txt")
      if [[ -n "$GITHUB_MIRROR" ]]; then
        local clean_mirror="${GITHUB_MIRROR%/}"
        caddy_urls+=("${clean_mirror}/https://github.com/caddyserver/caddy/releases/download/v2.9.1/${caddy_pkg}")
      fi
      local caddy_sums_tmp
      caddy_sums_tmp="$(mktemp "${TMPDIR:-/tmp}/caddy_sums.XXXXXX.txt")"
      register_temp "$caddy_sums_tmp"
      download_with_fallback "$caddy_sums_tmp" "${caddy_sum_urls[@]}" || {
        echo "Caddy 官方校验和文件下载失败" >&2
        exit 1
      }
      local expected_caddy_sha512
      expected_caddy_sha512="$(awk -v pkg="$caddy_pkg" '$2 == pkg {print $1; exit}' "$caddy_sums_tmp")"
      if [[ -z "$expected_caddy_sha512" ]]; then
        echo "未能解析 Caddy SHA-512 校验和 (${caddy_pkg})" >&2
        exit 1
      fi
      download_with_fallback "$caddy_tmp" "${caddy_urls[@]}" || {
        echo "Caddy 下载失败" >&2
        exit 1
      }
      echo "${expected_caddy_sha512}  ${caddy_tmp}" | sha512sum -c -
      if ! tar -tzf "$caddy_tmp" >/dev/null 2>&1; then
        echo "Caddy 压缩包校验失败" >&2
        rm -f "$caddy_tmp"
        exit 1
      fi
      tar -xzf "$caddy_tmp" -C /usr/local/bin caddy
      rm -f "$caddy_tmp"
      chmod 755 /usr/local/bin/caddy
    fi
    if ! id -u caddy >/dev/null 2>&1; then
      useradd --system --no-create-home --shell /usr/sbin/nologin caddy
    fi
    mkdir -p /etc/caddy /var/lib/caddy /var/log/caddy
    if [[ ! -f /etc/caddy/Caddyfile || "$FORCE_PROXY" -eq 1 ]]; then
      cat > /etc/caddy/Caddyfile <<EOF
${DOMAIN} {
    reverse_proxy 127.0.0.1:${PORT} {
        header_up X-Real-IP {remote_host}
    }
}
EOF
    else
      log_info "保留已有 /etc/caddy/Caddyfile（如需重写请加 --force-proxy）"
    fi
    chown -R caddy:caddy /etc/caddy /var/lib/caddy /var/log/caddy
    cat > /etc/systemd/system/caddy.service <<EOF
[Unit]
Description=Caddy Web Server
After=network-online.target
Wants=network-online.target

[Service]
User=caddy
Group=caddy
NoNewPrivileges=true
PrivateTmp=true
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
Environment=XDG_DATA_HOME=/var/lib/caddy
Environment=XDG_CONFIG_HOME=/var/lib/caddy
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
    log_info "已配置 Caddy 自动 HTTPS 反向代理 (${DOMAIN} -> 127.0.0.1:${PORT})"
  fi
}

# 生产模式的初始化接口强制要求 SETUP_TOKEN。存量 .env 里缺少该键时，
# 首次初始化会固定 403、服务启动也会被自检拦下，因此在部署/升级阶段自动补齐。
ensure_setup_token() {
  local env_file="${APP_DIR}/.env"
  [[ -f "$env_file" ]] || return 0
  if [[ -n "$(get_env_val SETUP_TOKEN)" ]]; then
    return 0
  fi
  local gen_token
  gen_token="$(openssl rand -hex 24)"
  if grep -q '^SETUP_TOKEN=' "$env_file" 2>/dev/null; then
    sed -i "s|^SETUP_TOKEN=.*|SETUP_TOKEN=${gen_token}|" "$env_file"
  else
    printf 'SETUP_TOKEN=%s\n' "$gen_token" >> "$env_file"
  fi
  log_info "已为 ${env_file} 补写随机 SETUP_TOKEN（首次初始化需要）"
}

maybe_initialize_admin() {
  local port="$1"
  local status_json
  status_json="$(curl -fsS --max-time 3 "http://127.0.0.1:${port}/api/setup/status" 2>/dev/null || true)"
  if printf '%s' "$status_json" | grep -q '"initialized":true'; then
    log_info "站点已完成初始化，跳过站长创建"
    return 0
  fi

  local setup_token
  setup_token="$(get_env_val SETUP_TOKEN)"

  if [[ -n "$ADMIN_ID" && -n "$ADMIN_PASSWORD" ]]; then
    local payload
    payload="$(ADMIN_ID_ENV="$ADMIN_ID" ADMIN_PWD_ENV="$ADMIN_PASSWORD" SITE_NAME_ENV="$SITE_NAME" node -e "console.log(JSON.stringify({adminStudentId:process.env.ADMIN_ID_ENV,adminPassword:process.env.ADMIN_PWD_ENV,siteName:process.env.SITE_NAME_ENV||'三初校园墙'}))")"
    if printf 'header = "Content-Type: application/json"\nheader = "x-setup-token: %s"\ndata = %s\n' \
      "${setup_token//\"/\\\"}" "$(printf '%s' "$payload" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/')" | \
      curl -fsS --max-time 10 -X POST "http://127.0.0.1:${port}/api/setup/initialize" --config - >/dev/null; then
      log_info "站长账号已自动初始化完成 (学号: ${ADMIN_ID})"
      return 0
    else
      log_warn "自动初始化失败，请手动执行下方初始化命令"
    fi
  elif [[ -t 0 && "$ASSUME_YES" -eq 0 ]]; then
    echo ""
    read -r -p "是否现在交互式初始化站长账号？[Y/n] " ans
    if [[ -z "$ans" || "$ans" =~ ^[Yy]$ ]]; then
      read -r -p "请输入站长学号 (4-32位，如 20260001): " in_id
      read -r -s -p "请输入站长密码 (8-128位): " in_pwd
      echo ""
      read -r -p "请输入站点名称 (默认 三初校园墙): " in_site
      local payload
      payload="$(ADMIN_ID_ENV="$in_id" ADMIN_PWD_ENV="$in_pwd" SITE_NAME_ENV="$in_site" node -e "console.log(JSON.stringify({adminStudentId:process.env.ADMIN_ID_ENV,adminPassword:process.env.ADMIN_PWD_ENV,siteName:process.env.SITE_NAME_ENV||'三初校园墙'}))")"
      if printf 'header = "Content-Type: application/json"\nheader = "x-setup-token: %s"\ndata = %s\n' \
        "${setup_token//\"/\\\"}" "$(printf '%s' "$payload" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/')" | \
        curl -fsS --max-time 10 -X POST "http://127.0.0.1:${port}/api/setup/initialize" --config - >/dev/null; then
        log_info "站长账号初始化成功！"
        return 0
      else
        log_warn "交互初始化失败，请检查输入后手动执行下方命令"
      fi
    fi
  fi

  echo "  首次初始化管理员（请先从 ${APP_DIR}/.env 读取 SETUP_TOKEN，并修改强密码）："
  echo "    SETUP_TOKEN=\$(grep '^SETUP_TOKEN=' ${APP_DIR}/.env | cut -d= -f2-)"
  echo "    curl -X POST https://${DOMAIN}/api/setup/initialize \\"
  echo "      -H 'Content-Type: application/json' \\"
  echo "      -H \"x-setup-token: \${SETUP_TOKEN}\" \\"
  echo "      -d '{\"adminStudentId\":\"20240001\",\"adminPassword\":\"ChangeMe123456!\"}'"
}

cmd_setup() {
  require_root
  local stage_dir
  stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/gxsc-stage.XXXXXX")"
  register_temp "$stage_dir"

  log_step "[1/6] 检查基础工具与 Node.js (>= 22.5)..."
  ensure_base_tools
  ensure_nodejs

  log_step "[2/6] 解析版本并下载 ${REPO}..."
  local resolved_ver
  resolved_ver="$(resolve_version "$VERSION")"
  log_info "目标版本: ${resolved_ver}"
  fetch_and_stage_release "$resolved_ver" "$stage_dir"

  mkdir -p "${APP_DIR}/.data"
  if ! id -u rippling >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin rippling
  fi
  sync_stage_to_app "$stage_dir" ""
  install_prod_deps
  printf '%s\n' "$resolved_ver" > "${APP_DIR}/.version"
  chown root:rippling "${APP_DIR}/.version"
  chmod 640 "${APP_DIR}/.version"

  log_step "[3/6] 生成生产环境配置 ${APP_DIR}/.env..."
  if [[ ! -f "${APP_DIR}/.env" ]]; then
    local setup_token
    setup_token="$(openssl rand -hex 24)"
    (
      umask 077
      cat > "${APP_DIR}/.env" <<EOF
NODE_ENV=production
AUTO_SEED=false
HOST=127.0.0.1
PORT=${PORT}
TRUST_PROXY=true
TRUST_CF_PROXY=$([[ "${CDN_PROVIDER:-none}" == "cloudflare" ]] && echo "true" || echo "false")
CDN_PROVIDER=${CDN_PROVIDER:-none}
CDN_DOMAIN=${CDN_DOMAIN}
CDN_IP_HEADER=${CDN_IP_HEADER}
CDN_STATIC_TTL=${CDN_STATIC_TTL:-300}
TRUSTED_ORIGINS=https://${DOMAIN}
ALLOWED_HOSTS=${DOMAIN},127.0.0.1:${PORT},localhost:${PORT}
DB_DRIVER=sqlite
SQLITE_PATH=${APP_DIR}/.data/rippling.sqlite
SETUP_TOKEN=${setup_token}
EOF
    )
  else
    log_info "保留已有 ${APP_DIR}/.env"
  fi

  # 存量 .env 缺少 SETUP_TOKEN 时补写：生产模式下它会同时卡死初始化接口与服务启动
  ensure_setup_token

  apply_app_permissions

  log_step "[4/6] 执行数据库迁移与启动 systemd 服务..."
  local env_port db_path
  env_port="$(get_env_val PORT)"
  [[ -n "$env_port" ]] && PORT="$env_port"
  db_path="$(get_env_val SQLITE_PATH)"
  [[ -z "$db_path" ]] && db_path="${APP_DIR}/.data/rippling.sqlite"
  run_migrations_safe "$db_path"

  write_systemd_unit
  systemctl enable --now gxsc-rippling
  systemctl restart gxsc-rippling

  if ! wait_for_health "$PORT" 15; then
    echo "服务健康检查失败，最近日志：" >&2
    journalctl -u gxsc-rippling -n 30 --no-pager >&2 || true
    exit 1
  fi
  log_info "本地健康检查通过 (http://127.0.0.1:${PORT}/api/health)"

  log_step "[5/6] 配置反向代理绑定域名 ${DOMAIN}..."
  configure_reverse_proxy

  log_step "[6/6] 检查站点初始化状态..."
  echo ""
  echo "========================================================"
  echo "  GXSC Rippling (${resolved_ver}) 部署完成！"
  echo "  访问地址: https://${DOMAIN}"
  echo "  后续升级: bash ${APP_DIR}/scripts/deploy-linux.sh update"
  maybe_initialize_admin "$PORT"
  echo "========================================================"
}

cmd_update() {
  require_root
  if [[ ! -d "$APP_DIR" || ! -f /etc/systemd/system/gxsc-rippling.service ]]; then
    echo "未检测到已安装的 ${APP_DIR} 或 gxsc-rippling.service，请先执行 setup" >&2
    exit 1
  fi

  local stage_dir
  stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/gxsc-stage.XXXXXX")"
  register_temp "$stage_dir"

  local env_port db_path current_ver target_ver
  env_port="$(get_env_val PORT)"
  [[ -n "$env_port" ]] && PORT="$env_port"
  db_path="$(get_env_val SQLITE_PATH)"
  [[ -z "$db_path" ]] && db_path="${APP_DIR}/.data/rippling.sqlite"
  current_ver="$(cat "${APP_DIR}/.version" 2>/dev/null || echo 'unknown')"

  log_step "[1/5] 检查目标版本..."
  target_ver="$(resolve_version "$VERSION")"
  log_info "当前版本: ${current_ver} | 目标版本: ${target_ver}"
  if [[ "$current_ver" == "$target_ver" && "$FORCE_UPDATE" -eq 0 ]]; then
    log_info "当前已是目标版本 ${target_ver}，无需更新（如需强制更新请加 --force）"
    exit 0
  fi

  log_step "[2/5] 下载并校验新版本 (${target_ver})..."
  fetch_and_stage_release "$target_ver" "$stage_dir"

  log_step "[3/5] 停止服务并备份数据与旧代码..."
  systemctl stop gxsc-rippling
  local db_backup_path=""
  db_backup_path="$(backup_sqlite "$db_path")"

  local backup_dir="${APP_DIR}/.rollback-backup"
  sync_stage_to_app "$stage_dir" "$backup_dir"
  install_prod_deps
  ensure_setup_token
  apply_app_permissions
  printf '%s\n' "$target_ver" > "${APP_DIR}/.version"
  chown root:rippling "${APP_DIR}/.version"
  chmod 640 "${APP_DIR}/.version"

  log_step "[4/5] 执行数据库迁移..."
  if ! run_migrations_safe "$db_path"; then
    log_warn "数据库迁移失败，正在自动回滚代码与数据库..."
    restore_from_backup "$backup_dir"
    restore_sqlite_backup "$db_backup_path" "$db_path"
    systemctl start gxsc-rippling || true
    exit 1
  fi

  log_step "[5/5] 启动服务并执行健康检查..."
  write_systemd_unit
  systemctl start gxsc-rippling
  if ! wait_for_health "$PORT" 15; then
    log_warn "新版本健康检查未通过，正在自动回滚..."
    journalctl -u gxsc-rippling -n 30 --no-pager >&2 || true
    systemctl stop gxsc-rippling || true
    restore_from_backup "$backup_dir"
    restore_sqlite_backup "$db_backup_path" "$db_path"
    systemctl start gxsc-rippling || true
    echo "已回滚到上一版本，请检查日志排查原因" >&2
    exit 1
  fi

  echo ""
  echo "========================================================"
  echo "  GXSC Rippling 升级成功！(${current_ver} -> ${target_ver})"
  echo "  健康检查: http://127.0.0.1:${PORT}/api/health OK"
  echo "  如需回滚: bash ${APP_DIR}/scripts/deploy-linux.sh rollback"
  echo "========================================================"
}

restore_from_backup() {
  local backup_dir="$1"
  if [[ ! -d "$backup_dir" ]]; then
    echo "未找到回滚快照: $backup_dir" >&2
    return 1
  fi
  for item in "${APP_DIR}"/* "${APP_DIR}"/.[!.]* "${APP_DIR}"/..?*; do
    [[ -e "$item" ]] || continue
    local base
    base="$(basename "$item")"
    case "$base" in
      .data|.env|.rollback-backup) continue ;;
      *) rm -rf "$item" ;;
    esac
  done
  cp -a "${backup_dir}/." "${APP_DIR}/"
  apply_app_permissions
}

cmd_rollback() {
  require_root
  local backup_dir="${APP_DIR}/.rollback-backup"
  if [[ ! -d "$backup_dir" ]]; then
    echo "没有可用的回滚快照 (${backup_dir})" >&2
    exit 1
  fi
  local env_port
  env_port="$(get_env_val PORT)"
  [[ -n "$env_port" ]] && PORT="$env_port"

  log_step "[1/3] 停止服务..."
  systemctl stop gxsc-rippling || true

  log_step "[2/3] 恢复上一版本代码..."
  restore_from_backup "$backup_dir"

  log_step "[3/3] 重启服务并验证健康检查..."
  systemctl start gxsc-rippling
  if wait_for_health "$PORT" 15; then
    log_info "回滚完成，当前版本: $(cat "${APP_DIR}/.version" 2>/dev/null || echo 'unknown')"
  else
    echo "回滚后服务启动失败，请检查 journalctl -u gxsc-rippling -n 30" >&2
    exit 1
  fi
}

cmd_status() {
  local env_port db_path current_ver svc_state health_ok init_state db_size cdn_prov cdn_dom
  env_port="$(get_env_val PORT)"
  [[ -n "$env_port" ]] && PORT="$env_port"
  db_path="$(get_env_val SQLITE_PATH)"
  [[ -z "$db_path" ]] && db_path="${APP_DIR}/.data/rippling.sqlite"
  cdn_prov="$(get_env_val CDN_PROVIDER)"
  [[ -z "$cdn_prov" ]] && cdn_prov="none"
  cdn_dom="$(get_env_val CDN_DOMAIN)"
  current_ver="$(cat "${APP_DIR}/.version" 2>/dev/null || echo '未安装')"
  svc_state="$(systemctl is-active gxsc-rippling 2>/dev/null || echo 'inactive')"
  if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    health_ok="OK"
  else
    health_ok="FAIL"
  fi
  init_state="$(curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/setup/status" 2>/dev/null | grep -oE '"initialized":(true|false)' || echo 'unknown')"
  if [[ -f "${db_path}-wal" ]]; then
    db_size="$(du -ch "$db_path" "${db_path}-wal" 2>/dev/null | tail -n1 | awk '{print $1}' || echo 'N/A')"
  else
    db_size="$(du -h "$db_path" 2>/dev/null | awk '{print $1}' || echo 'N/A')"
  fi

  echo "========================================================"
  echo "  GXSC Rippling 运行状态"
  echo "  安装目录: ${APP_DIR}"
  echo "  当前版本: ${current_ver}"
  echo "  服务状态: ${svc_state} (端口 ${PORT})"
  echo "  健康检查: ${health_ok}"
  echo "  初始化态: ${init_state}"
  echo "  CDN 预设: ${cdn_prov}${cdn_dom:+ (${cdn_dom})}"
  echo "  数据库大小: ${db_size} (${db_path})"
  echo "========================================================"
}

set_env_val() {
  local key="$1"
  local val="$2"
  local env_file="${APP_DIR}/.env"
  if grep -q "^${key}=" "$env_file" 2>/dev/null; then
    local tmp_env
    tmp_env="$(mktemp "${TMPDIR:-/tmp}/gxsc-env.XXXXXX")"
    register_temp "$tmp_env"
    awk -v k="$key" -v v="$val" '
      BEGIN { FS="="; OFS="=" }
      $1 == k { print k, v; next }
      { print }
    ' "$env_file" > "$tmp_env"
    cat "$tmp_env" > "$env_file"
  else
    printf '%s=%s\n' "$key" "$val" >> "$env_file"
  fi
}

cmd_cdn() {
  require_root
  local env_file="${APP_DIR}/.env"
  if [[ ! -f "$env_file" ]]; then
    echo "未找到 ${env_file}，请先执行 setup 完成部署" >&2
    exit 1
  fi

  local cur_provider cur_domain
  cur_provider="$(get_env_val CDN_PROVIDER)"
  cur_domain="$(get_env_val CDN_DOMAIN)"

  if [[ -z "$CDN_PROVIDER" ]]; then
    if [[ -t 0 && "$ASSUME_YES" -eq 0 ]]; then
      echo "当前 CDN 预设: ${cur_provider:-none} ${cur_domain:+(${cur_domain})}"
      echo "请选择 CDN 服务商："
      echo "  1) none       直连（关闭 CDN）"
      echo "  2) cloudflare Cloudflare CDN"
      echo "  3) aliyun     阿里云 CDN / DCDN"
      echo "  4) tencent    腾讯云 CDN"
      echo "  5) edgeone    腾讯云 EdgeOne"
      echo "  6) qiniu      七牛云 CDN"
      echo "  7) custom     自定义 CDN / 反向代理"
      read -r -p "输入序号或名称 [默认 ${cur_provider:-cloudflare}]: " pick
      case "${pick:-${cur_provider:-cloudflare}}" in
        1|none)       CDN_PROVIDER="none" ;;
        2|cloudflare) CDN_PROVIDER="cloudflare" ;;
        3|aliyun)     CDN_PROVIDER="aliyun" ;;
        4|tencent)    CDN_PROVIDER="tencent" ;;
        5|edgeone)    CDN_PROVIDER="edgeone" ;;
        6|qiniu)      CDN_PROVIDER="qiniu" ;;
        7|custom)     CDN_PROVIDER="custom" ;;
        *)            echo "无效选项: $pick" >&2; exit 1 ;;
      esac
      if [[ -z "$CDN_DOMAIN" ]]; then
        read -r -p "CDN 加速域名或 Origin（可留空，多个用逗号分隔） [${cur_domain}]: " in_dom
        CDN_DOMAIN="${in_dom:-$cur_domain}"
      fi
    else
      CDN_PROVIDER="${cur_provider:-none}"
    fi
  fi

  case "$CDN_PROVIDER" in
    none|cloudflare|aliyun|tencent|edgeone|qiniu|custom) ;;
    *)
      echo "不支持的 CDN 预设: ${CDN_PROVIDER}（可选: none|cloudflare|aliyun|tencent|edgeone|qiniu|custom）" >&2
      exit 1
      ;;
  esac

  set_env_val "CDN_PROVIDER" "$CDN_PROVIDER"
  [[ -n "$CDN_DOMAIN" ]] && set_env_val "CDN_DOMAIN" "$CDN_DOMAIN"
  [[ -n "$CDN_IP_HEADER" ]] && set_env_val "CDN_IP_HEADER" "$CDN_IP_HEADER"
  [[ -n "$CDN_STATIC_TTL" ]] && set_env_val "CDN_STATIC_TTL" "$CDN_STATIC_TTL"
  if [[ "$CDN_PROVIDER" == "cloudflare" ]]; then
    set_env_val "TRUST_CF_PROXY" "true"
  else
    set_env_val "TRUST_CF_PROXY" "false"
  fi
  set_env_val "TRUST_PROXY" "true"

  local env_port
  env_port="$(get_env_val PORT)"
  [[ -n "$env_port" ]] && PORT="$env_port"

  systemctl restart gxsc-rippling
  if ! wait_for_health "$PORT" 15; then
    echo "重启后健康检查失败，请检查 journalctl -u gxsc-rippling -n 30" >&2
    exit 1
  fi

  log_info "CDN 配置已更新并生效！"
  echo "  CDN_PROVIDER = ${CDN_PROVIDER}"
  echo "  CDN_DOMAIN   = $(get_env_val CDN_DOMAIN)"
  echo "  CDN_IP_HEADER= $(get_env_val CDN_IP_HEADER)"
  echo "  CDN_STATIC_TTL= $(get_env_val CDN_STATIC_TTL || echo 300)"
  echo "  提示：建议在 CDN 控制台配置 /api/* 不缓存（或遵循源站 Cache-Control / CDN-Cache-Control 头）。"
}

parse_args "$@"
case "$ACTION" in
  setup)    cmd_setup ;;
  update)   cmd_update ;;
  rollback) cmd_rollback ;;
  status)   cmd_status ;;
  cdn)      cmd_cdn ;;
  *)        usage; exit 1 ;;
esac
