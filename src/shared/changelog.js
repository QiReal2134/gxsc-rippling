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
const DB_CACHE_KEY = 'github_changelog_cache';

const changelogCache = new Map();
let apiRateLimitedUntil = 0;

export function clearChangelogCache() {
  changelogCache.clear();
  apiRateLimitedUntil = 0;
}

async function readDbChangelogCache(db, repo, currentVersion) {
  if (!db) return null;
  try {
    const row = await db
      .prepare('SELECT value, updated_at FROM site_config WHERE key = ?')
      .bind(DB_CACHE_KEY)
      .first();
    if (!row || !row.value) return null;
    const parsed = JSON.parse(row.value);
    if (!parsed || !parsed.payload || parsed.payload.repo !== repo) return null;
    if (parsed.payload.currentVersion !== currentVersion) return null;
    const fetchedAtMs = Number(parsed.fetchedAtMs || Date.parse(row.updated_at || '') || 0);
    return {
      payload: parsed.payload,
      fetchedAtMs,
      expiresAt: fetchedAtMs + CACHE_TTL_MS
    };
  } catch {
    return null;
  }
}

async function writeDbChangelogCache(db, entry) {
  if (!db || !entry || !entry.payload?.ok) return;
  try {
    const serialized = JSON.stringify({
      fetchedAtMs: entry.fetchedAtMs,
      payload: entry.payload
    });
    const nowIso = new Date(entry.fetchedAtMs).toISOString();
    await db
      .prepare(
        `INSERT INTO site_config (key, value, initialized, updated_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .bind(DB_CACHE_KEY, serialized, nowIso)
      .run();
  } catch {
    /* 持久化缓存写入失败不影响主流程 */
  }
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

async function fetchGithubText(url, { fetchImpl }) {
  const init = {
    method: 'GET',
    headers: {
      Accept: 'application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'User-Agent': `gxsc-rippling/${APP_VERSION}`
    }
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  }
  const res = await fetchImpl(url, init);
  const text = res.ok ? await res.text() : '';
  return { status: res.status, ok: res.ok, text };
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6]|div|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseAtomEntries(xml, limit = 5) {
  const entries = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let m;
  while ((m = entryRe.exec(String(xml || ''))) !== null && entries.length < limit) {
    const block = m[1];
    const title = decodeXmlEntities((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim();
    const updated = ((block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) || [])[1] || '').trim();
    const linkMatch = block.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i);
    const link = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    const contentRaw = (block.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1] || '';
    const content = stripHtmlTags(decodeXmlEntities(contentRaw));
    entries.push({ title, updated, link, content });
  }
  return entries;
}

async function fetchAtomFallback(repo, currentVersion, fetchedAt, fetchImpl) {
  const relRes = await fetchGithubText(`https://github.com/${repo}/releases.atom`, { fetchImpl });
  if (relRes.ok) {
    const entries = parseAtomEntries(relRes.text, 1);
    if (entries.length > 0) {
      const e = entries[0];
      const tagMatch = e.link.match(/\/releases\/tag\/([^/?#]+)/i);
      const tagName = tagMatch ? decodeURIComponent(tagMatch[1]) : e.title;
      const latestVersion = tagName.replace(/^v/i, '') || null;
      return {
        ok: true,
        source: 'release',
        repo,
        currentVersion,
        latestVersion,
        hasUpdate: latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false,
        tagName,
        title: e.title || tagName || '最新版本',
        body: e.content || '该版本暂未填写更新说明。',
        publishedAt: e.updated || null,
        htmlUrl: e.link || `https://github.com/${repo}/releases`,
        prerelease: false,
        fetchedAt
      };
    }
  }

  const commitsRes = await fetchGithubText(`https://github.com/${repo}/commits.atom`, { fetchImpl });
  if (commitsRes.ok) {
    const entries = parseAtomEntries(commitsRes.text, 5);
    if (entries.length > 0) {
      const lines = entries.map((e) => {
        const shaMatch = e.link.match(/\/commit\/([0-9a-f]+)/i);
        const sha = shaMatch ? shaMatch[1].slice(0, 7) : 'commit';
        const dateStr = e.updated ? e.updated.slice(0, 10) : '';
        return `- \`${sha}\` ${e.title || 'Update'}${dateStr ? ` (${dateStr})` : ''}`;
      });
      const firstShaMatch = entries[0].link.match(/\/commit\/([0-9a-f]+)/i);
      const shortSha = firstShaMatch ? firstShaMatch[1].slice(0, 7) : '';
      return {
        ok: true,
        source: 'commits',
        repo,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        tagName: shortSha ? `commit:${shortSha}` : '',
        title: 'GitHub 最新提交记录',
        body: `当前仓库暂无正式 Release，以下为最近 ${lines.length} 条提交记录：\n\n${lines.join('\n')}`,
        publishedAt: entries[0].updated || null,
        htmlUrl: `https://github.com/${repo}/commits`,
        prerelease: false,
        fetchedAt
      };
    }
  }
  return null;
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
  db = null,
  repo: rawRepo,
  currentVersion = APP_VERSION,
  token = '',
  forceRefresh = false,
  fetchImpl = globalThis.fetch
} = {}) {
  const repo = normalizeGithubRepo(rawRepo);
  const now = Date.now();
  let cachedEntry = changelogCache.get(repo) || null;
  if (!cachedEntry && db) {
    cachedEntry = await readDbChangelogCache(db, repo, currentVersion);
    if (cachedEntry) changelogCache.set(repo, cachedEntry);
  }

  if (cachedEntry) {
    const withinTtl = now < cachedEntry.expiresAt;
    const withinCooldown = now - cachedEntry.fetchedAtMs < REFRESH_COOLDOWN_MS;
    if ((!forceRefresh && withinTtl) || (forceRefresh && withinCooldown)) {
      return { ...cachedEntry.payload, cached: true };
    }
  }

  if (typeof fetchImpl !== 'function') {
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
    const skipRestApi = !token && now < apiRateLimitedUntil;
    if (skipRestApi) {
      payload = await fetchAtomFallback(repo, currentVersion, fetchedAt, fetchImpl);
      if (!payload) throw new Error('GitHub Atom feed 暂不可用');
    } else {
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
            if (commitsRes.status === 403 || commitsRes.status === 429) {
              apiRateLimitedUntil = now + CACHE_TTL_MS;
            }
            payload = await fetchAtomFallback(repo, currentVersion, fetchedAt, fetchImpl);
            if (!payload) {
              throw new Error(`GitHub API 返回状态 ${commitsRes.status}`);
            }
          }
        }
      } else {
        if (latestRes.status === 403 || latestRes.status === 429) {
          apiRateLimitedUntil = now + CACHE_TTL_MS;
        }
        payload = await fetchAtomFallback(repo, currentVersion, fetchedAt, fetchImpl);
        if (!payload) {
          const msg = latestRes.data?.message || `GitHub API 返回状态 ${latestRes.status}`;
          throw new Error(msg);
        }
      }
    }

    const nextEntry = {
      payload,
      fetchedAtMs: now,
      expiresAt: now + CACHE_TTL_MS
    };
    changelogCache.set(repo, nextEntry);
    await writeDbChangelogCache(db, nextEntry);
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
