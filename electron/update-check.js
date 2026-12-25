/*
 * MOMO 桌宠 · 版本更新检查
 * - 访问 GitHub 公开 Releases API（不含任何用户标识，无遥测）
 * - 默认仅由用户手动触发；设置中可显式开启自动检查（每 24 小时一次）
 * - 可注入 fetchImpl / now 便于单元测试；离线或超时静默返回 error
 */
'use strict';

const REPO = 'Tiom516/momo-desktop-pet';

function parseVersion(v) {
  const s = String(v == null ? '' : v).trim().replace(/^v/i, '');
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+](.*))?$/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || '' };
}

// 返回 -1（a<b）、0（相等）、1（a>b）；无法解析时按字符串比较
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    const sa = String(a || '').replace(/^v/i, '');
    const sb = String(b || '').replace(/^v/i, '');
    return sa === sb ? 0 : (sa > sb ? 1 : -1);
  }
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
  }
  if (pa.pre && !pb.pre) return -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre > pb.pre ? 1 : -1;
}

async function checkForUpdates(opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const currentVersion = String(opts.currentVersion || '0.0.0');
  const repo = opts.repo || REPO;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 5000;
  if (!fetchImpl) return { status: 'error', error: 'NO_FETCH', currentVersion };
  let timer = null;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ __timeout: true }), timeoutMs);
    });
    const req = fetchImpl('https://api.github.com/repos/' + repo + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'momo-desktop-pet' }
    });
    const res = await Promise.race([req, timeoutPromise]);
    if (res && res.__timeout) return { status: 'error', error: 'TIMEOUT', currentVersion };
    if (!res || !res.ok) return { status: 'error', error: 'HTTP_' + (res ? res.status : 0), currentVersion };
    const data = await res.json();
    if (!data || !data.tag_name) return { status: 'error', error: 'INVALID_RESPONSE', currentVersion };
    const latestVersion = String(data.tag_name).replace(/^v/i, '');
    const url = data.html_url || ('https://github.com/' + repo + '/releases/latest');
    const cmp = compareVersions(latestVersion, currentVersion);
    return {
      status: cmp > 0 ? 'update-available' : 'latest',
      currentVersion: currentVersion,
      latestVersion: latestVersion,
      url: url,
      name: data.name || data.tag_name,
      publishedAt: data.published_at || '',
      notes: typeof data.body === 'string' ? data.body.slice(0, 2000) : ''
    };
  } catch (e) {
    return { status: 'error', error: (e && e.name === 'AbortError') ? 'TIMEOUT' : 'NETWORK', currentVersion };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { REPO, parseVersion, compareVersions, checkForUpdates };
