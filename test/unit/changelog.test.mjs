import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  APP_VERSION,
  DEFAULT_GITHUB_REPO,
  clearChangelogCache,
  compareSemver,
  fetchLatestChangelog,
  normalizeGithubRepo
} from '../../src/shared/changelog.js';

describe('shared/changelog.js', () => {
  beforeEach(() => {
    clearChangelogCache();
  });

  it('normalizes valid owner/repo and GitHub URLs, rejecting invalid inputs', () => {
    assert.equal(normalizeGithubRepo(''), DEFAULT_GITHUB_REPO);
    assert.equal(normalizeGithubRepo('octocat/hello-world'), 'octocat/hello-world');
    assert.equal(normalizeGithubRepo('https://github.com/octocat/hello-world.git'), 'octocat/hello-world');
    assert.equal(normalizeGithubRepo('https://github.com/octocat/hello-world/'), 'octocat/hello-world');
    assert.equal(normalizeGithubRepo('https://evil.example.com/a/b'), DEFAULT_GITHUB_REPO);
    assert.equal(normalizeGithubRepo('owner/repo/extra'), DEFAULT_GITHUB_REPO);
  });

  it('compares semantic versions accurately', () => {
    assert.equal(compareSemver('v1.2.0', '1.1.0'), 1);
    assert.equal(compareSemver('1.1.0', 'v1.1.0'), 0);
    assert.equal(compareSemver('1.0.9', '1.1.0'), -1);
    assert.equal(compareSemver('1.2.0', '1.2.0-beta.1'), 1);
    assert.equal(compareSemver('1.2.0-beta.1', '1.2.0'), -1);
  });

  it('fetches latest GitHub release and caches subsequent calls', async () => {
    let calls = 0;
    const mockFetch = async (url) => {
      calls += 1;
      assert.match(url, /\/repos\/QiReal2134\/gxsc-rippling\/releases\/latest$/);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            tag_name: 'v1.2.0',
            name: 'v1.2.0 正式版',
            body: '### 新增\n- 支持自动读取 GitHub 更新日志',
            published_at: '2026-11-28T12:00:00Z',
            html_url: 'https://github.com/QiReal2134/gxsc-rippling/releases/tag/v1.2.0',
            prerelease: false
          };
        }
      };
    };

    const first = await fetchLatestChangelog({ currentVersion: APP_VERSION, fetchImpl: mockFetch });
    assert.equal(first.ok, true);
    assert.equal(first.source, 'release');
    assert.equal(first.latestVersion, '1.2.0');
    assert.equal(first.hasUpdate, true);
    assert.equal(first.cached, false);
    assert.match(first.body, /支持自动读取 GitHub 更新日志/);

    const second = await fetchLatestChangelog({ currentVersion: APP_VERSION, fetchImpl: mockFetch });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
  });

  it('falls back to recent commits when repository has no releases', async () => {
    const mockFetch = async (url) => {
      if (url.endsWith('/releases/latest')) {
        return { ok: false, status: 404, async json() { return { message: 'Not Found' }; } };
      }
      if (url.endsWith('/releases?per_page=1')) {
        return { ok: true, status: 200, async json() { return []; } };
      }
      if (url.endsWith('/commits?per_page=5')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [
              {
                sha: 'abcdef1234567890',
                commit: {
                  message: 'feat: add changelog endpoint\n\nmore details',
                  author: { date: '2026-11-28T10:00:00Z' }
                }
              }
            ];
          }
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await fetchLatestChangelog({ fetchImpl: mockFetch });
    assert.equal(res.ok, true);
    assert.equal(res.source, 'commits');
    assert.equal(res.tagName, 'commit:abcdef1');
    assert.match(res.body, /abcdef1/);
    assert.match(res.body, /feat: add changelog endpoint/);
  });

  it('returns unavailable payload when GitHub is unreachable and no cache exists', async () => {
    const mockFetch = async () => {
      throw new Error('network timeout');
    };
    const res = await fetchLatestChangelog({ fetchImpl: mockFetch });
    assert.equal(res.ok, false);
    assert.equal(res.source, 'unavailable');
    assert.match(res.error, /network timeout/);
  });

  it('persists changelog to db and serves from db cache across memory clears', async () => {
    const store = new Map();
    const mockDb = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('SELECT value, updated_at FROM site_config')) {
                  return store.get(args[0]) || null;
                }
                return null;
              },
              async run() {
                if (sql.includes('INSERT INTO site_config')) {
                  store.set(args[0], { value: args[1], updated_at: args[2] });
                }
                return { success: true };
              }
            };
          }
        };
      }
    };

    let fetchCount = 0;
    const mockFetch = async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            tag_name: 'v1.1.0',
            name: 'v1.1.0',
            body: 'DB cached release',
            published_at: '2026-11-28T00:00:00Z',
            html_url: 'https://github.com/QiReal2134/gxsc-rippling/releases/tag/v1.1.0'
          };
        }
      };
    };

    const first = await fetchLatestChangelog({ db: mockDb, currentVersion: APP_VERSION, fetchImpl: mockFetch });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.equal(fetchCount, 1);

    clearChangelogCache();
    const second = await fetchLatestChangelog({ db: mockDb, currentVersion: APP_VERSION, fetchImpl: mockFetch });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(second.body, 'DB cached release');
    assert.equal(fetchCount, 1);
  });
});
