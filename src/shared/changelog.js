/* ==========================================================================
   GitHub Changelog · 自动从 GitHub 获取最新 Release / 提交更新日志
   - 优先读取 /releases/latest，其次 /releases?per_page=1，最后回退 /commits?per_page=5
   - 带进程内缓存（10 分钟）与强制刷新冷却（15 秒），兼容 Node 24 与 Cloudflare Worker
   ========================================================================== */

export const APP_VERSION = '1.1.0';
export const DEFAULT_GITHUB_REPO = 'QiReal2134/gxsc-rippling';

const CACHE_TTL_MS = 10 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 15 * 1000;
const FETCH_TIMEOUT_MS = 6000;

const changelogCache = new Map();

export function clearChangelogCache() {
  changelogCache.clear();
}

export function normalizeGithubRepo(raw) {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_GITHUB_REPO;

  const urlMatch = s.match(/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  const candidate = urlMatch ? urlMatch[1] : s;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidate)) {
    return candidate;
  }
  return DEFAULT_GITHUB_REPO;
}

function parseSemverParts(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || ''
  };
}

export function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

async function fetchGithubJson(url, { fetchImpl, token }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `gxsc-rippling/${APP_VERSION}`
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const init = { method: 'GET', headers };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  }

  const res = await fetchImpl(url, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

function buildReleasePayload(rel, repo, currentVersion, fetchedAt) {
  const tagName = String(rel?.tag_name || '').trim();
  const latestVersion = tagName.replace(/^v/i, '') || null;
  const hasUpdate = latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false;
  return {
    ok: true,
    source: 'release',
    repo,
    currentVersion,
    latestVersion,
    hasUpdate,
    tagName,
    title: String(rel?.name || tagName || '最新版本').trim(),
    body: String(rel?.body || '').trim() || '该版本暂未填写更新说明。',
    publishedAt: rel?.published_at || rel?.created_at || null,
    htmlUrl: rel?.html_url || `https://github.com/${repo}/releases`,
    prerelease: Boolean(rel?.prerelease),
    fetchedAt
  };
}

function buildCommitsPayload(commits, repo, currentVersion, fetchedAt) {
  const list = Array.isArray(commits) ? commits.slice(0, 5) : [];
  const lines = list.map((item) => {
    const sha = String(item?.sha || '').slice(0, 7);
    const msg = String(item?.commit?.message || '').split(/\r?\n/)[0].trim() || 'Update';
    const dateStr = String(item?.commit?.author?.date || '').slice(0, 10);
    const suffix = dateStr ? ` (${dateStr})` : '';
    return `- \`${sha}\` ${msg}${suffix}`;
  });
  const latest = list[0];
  const shortSha = String(latest?.sha || '').slice(0, 7);
  return {
    ok: true,
    source: 'commits',
    repo,
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    tagName: shortSha ? `commit:${shortSha}` : '',
    title: 'GitHub 最新提交记录',
    body: lines.length
      ? `当前仓库暂无正式 Release，以下为最近 ${lines.length} 条提交记录：\n\n${lines.join('\n')}`
      : '当前仓库暂无更新记录。',
    publishedAt: latest?.commit?.author?.date || null,
    htmlUrl: `https://github.com/${repo}/commits`,
    prerelease: false,
    fetchedAt
  };
}

export async function fetchLatestChangelog({
  repo: rawRepo,
  currentVersion = APP_VERSION,
  token = '',
  forceRefresh = false,
  fetchImpl = globalThis.fetch
} = {}) {
  const repo = normalizeGithubRepo(rawRepo);
  const now = Date.now();
  const cachedEntry = changelogCache.get(repo);

  if (cachedEntry) {
    const withinTtl = now < cachedEntry.expiresAt;
    const withinCooldown = now - cachedEntry.fetchedAtMs < REFRESH_COOLDOWN_MS;
    if ((!forceRefresh && withinTtl) || (forceRefresh && withinCooldown)) {
      return { ...cachedEntry.payload, cached: true };
    }
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      source: 'unavailable',
      repo,
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      tagName: '',
      title: '无法读取 GitHub 更新日志',
      body: '',
      publishedAt: null,
      htmlUrl: `https://github.com/${repo}/releases`,
      error: '当前运行环境不支持 fetch',
      fetchedAt: new Date(now).toISOString(),
      cached: false
    };
  }

  const fetchedAt = new Date(now).toISOString();
  const base = `https://api.github.com/repos/${repo}`;

  try {
    let payload = null;
    const latestRes = await fetchGithubJson(`${base}/releases/latest`, { fetchImpl, token });
    if (latestRes.ok && latestRes.data && latestRes.data.tag_name) {
      payload = buildReleasePayload(latestRes.data, repo, currentVersion, fetchedAt);
    } else if (latestRes.status === 404) {
      const listRes = await fetchGithubJson(`${base}/releases?per_page=1`, { fetchImpl, token });
      if (listRes.ok && Array.isArray(listRes.data) && listRes.data.length > 0) {
        payload = buildReleasePayload(listRes.data[0], repo, currentVersion, fetchedAt);
      } else {
        const commitsRes = await fetchGithubJson(`${base}/commits?per_page=5`, { fetchImpl, token });
        if (commitsRes.ok && Array.isArray(commitsRes.data)) {
          payload = buildCommitsPayload(commitsRes.data, repo, currentVersion, fetchedAt);
        } else {
          throw new Error(`GitHub API 返回状态 ${commitsRes.status}`);
        }
      }
    } else {
      const msg = latestRes.data?.message || `GitHub API 返回状态 ${latestRes.status}`;
      throw new Error(msg);
    }

    changelogCache.set(repo, {
      payload,
      fetchedAtMs: now,
      expiresAt: now + CACHE_TTL_MS
    });
    return { ...payload, cached: false };
  } catch (err) {
    if (cachedEntry) {
      return { ...cachedEntry.payload, cached: true, stale: true };
    }
    return {
      ok: false,
      source: 'unavailable',
      repo,
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      tagName: '',
      title: '暂时无法连接 GitHub',
      body: '',
      publishedAt: null,
      htmlUrl: `https://github.com/${repo}/releases`,
      error: err?.message || '请求 GitHub 失败',
      fetchedAt,
      cached: false
    };
  }
}
