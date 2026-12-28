/*
 * MOMO 桌宠 · 版本更新检查
 * - 访问 GitHub 公开 Releases API（不含任何用户标识，无遥测）
 * - 若仓库尚未发布 Release（API 返回 404），退回检查 Tags；仍无版本则返回 no-release
 * - 默认仅由用户手动触发；设置中可显式开启自动检查（每 24 小时一次）
 * - 可注入 fetchImpl / now 便于单元测试；离线或超时返回具体错误码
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

async function requestJson(fetchImpl, url, timeoutMs) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'momo-desktop-pet' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => {
        if (controller) { try { controller.abort(); } catch (e) { /* ignore */ } }
        resolve({ __timeout: true });
      }, timeoutMs);
    });
    const req = Promise.resolve().then(() => fetchImpl(url, { headers, signal: controller ? controller.signal : undefined }));
    req.catch(function () { /* 超时后忽略迟到的拒绝，避免未处理异常 */ });
    const res = await Promise.race([req, timeoutPromise]);
    if (res && res.__timeout) return { error: 'TIMEOUT' };
    if (!res) return { error: 'NETWORK' };
    return { res };
  } catch (e) {
    return { error: (e && e.name === 'AbortError') ? 'TIMEOUT' : 'NETWORK' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function checkForUpdates(opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const currentVersion = String(opts.currentVersion || '0.0.0');
  const repo = opts.repo || REPO;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 8000;
  if (!fetchImpl) return { status: 'error', error: 'NO_FETCH', currentVersion };

  const base = 'https://api.github.com/repos/' + repo;
  const rel = await requestJson(fetchImpl, base + '/releases/latest', timeoutMs);
  if (rel.error) return { status: 'error', error: rel.error, currentVersion };
  const res = rel.res;

  if (res.status === 404) {
    // 仓库尚未发布 Release（GitHub 对无 Release 的仓库返回 404）：退回 Tags 检查
    const tagReq = await requestJson(fetchImpl, base + '/tags?per_page=100', timeoutMs);
    if (tagReq.error) return { status: 'error', error: tagReq.error, currentVersion };
    const tagRes = tagReq.res;
    if (tagRes.status === 404) return { status: 'no-release', currentVersion };
    if (!tagRes.ok) return { status: 'error', error: 'HTTP_' + tagRes.status, currentVersion };
    let tags = null;
    try { tags = await tagRes.json(); } catch (e) { tags = null; }
    if (!Array.isArray(tags)) return { status: 'error', error: 'INVALID_RESPONSE', currentVersion };
    const names = tags.map((t) => String((t && t.name) || '')).filter(Boolean);
    const versioned = names.filter((n) => !!parseVersion(n));
    if (!versioned.length) return { status: 'no-release', currentVersion };
    versioned.sort((a, b) => compareVersions(b, a));
    const tagName = versioned[0];
    const latestVersion = tagName.replace(/^v/i, '');
    const cmp = compareVersions(latestVersion, currentVersion);
    return {
      status: cmp > 0 ? 'update-available' : 'latest',
      currentVersion,
      latestVersion,
      url: 'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(tagName),
      via: 'tags'
    };
  }

  if (!res.ok) return { status: 'error', error: 'HTTP_' + res.status, currentVersion };
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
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
}

module.exports = { REPO, parseVersion, compareVersions, checkForUpdates };
