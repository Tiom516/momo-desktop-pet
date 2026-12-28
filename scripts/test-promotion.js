/* 推广阶段新增模块单元测试：更新检查 / 共享诊断 / 首次引导与语言设置字段 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const updateCheck = require('../electron/update-check');
const diagnostics = require('../electron/diagnostics');
const { SettingsStore, sanitize } = require('../electron/settings-store');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

function getFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}

function mockFetch(status, payload) {
  return async () => ({ ok: status >= 200 && status < 300, status: status, json: async () => payload });
}

(async () => {
  /* ---------- 1. 更新检查 ---------- */
  check('compareVersions handles major/minor/patch', updateCheck.compareVersions('3.1.0', '3.0.0') > 0 && updateCheck.compareVersions('3.0.0', '3.1.0') < 0 && updateCheck.compareVersions('v3.0.0', '3.0.0') === 0);
  check('compareVersions treats prerelease as older', updateCheck.compareVersions('3.1.0-beta.1', '3.1.0') < 0 && updateCheck.compareVersions('3.1.0', '3.1.0-beta.1') > 0);
  check('parseVersion rejects malformed versions', updateCheck.parseVersion('not-a-version') === null && updateCheck.parseVersion('v1.2.3').patch === 3);

  const newer = await updateCheck.checkForUpdates({
    currentVersion: '3.0.0',
    fetchImpl: mockFetch(200, { tag_name: 'v3.1.0', html_url: 'https://github.com/Tiom516/momo-desktop-pet/releases/tag/v3.1.0', name: 'v3.1.0', published_at: '2026-12-31T00:00:00Z', body: 'notes' })
  });
  check('update-available when latest > current', newer.status === 'update-available' && newer.latestVersion === '3.1.0' && /releases\/tag\/v3\.1\.0/.test(newer.url), JSON.stringify(newer));

  const same = await updateCheck.checkForUpdates({
    currentVersion: '3.1.0',
    fetchImpl: mockFetch(200, { tag_name: 'v3.1.0', html_url: 'https://example.test' })
  });
  check('latest when versions are equal', same.status === 'latest' && same.latestVersion === '3.1.0', JSON.stringify(same));

  const httpErr = await updateCheck.checkForUpdates({ currentVersion: '3.0.0', fetchImpl: mockFetch(500, {}) });
  check('HTTP error returns error status', httpErr.status === 'error' && httpErr.error === 'HTTP_500', JSON.stringify(httpErr));

  // 仓库尚未发布 Release：/releases/latest 404 → 退回 /tags
  const noRelease = await updateCheck.checkForUpdates({
    currentVersion: '3.0.0',
    fetchImpl: async (url) => {
      if (/\/releases\/latest/.test(url)) return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
      if (/\/tags/.test(url)) return { ok: true, status: 200, json: async () => [] };
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  check('no Release + no tags returns no-release', noRelease.status === 'no-release' && noRelease.currentVersion === '3.0.0', JSON.stringify(noRelease));

  const tagsNewer = await updateCheck.checkForUpdates({
    currentVersion: '3.0.0',
    fetchImpl: async (url) => {
      if (/\/releases\/latest/.test(url)) return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
      return { ok: true, status: 200, json: async () => [{ name: 'v3.1.0' }, { name: 'v3.0.0' }] };
    }
  });
  check('no Release falls back to highest tag', tagsNewer.status === 'update-available' && tagsNewer.latestVersion === '3.1.0' && /releases\/tag\/v3\.1\.0/.test(tagsNewer.url) && tagsNewer.via === 'tags', JSON.stringify(tagsNewer));

  const netErr = await updateCheck.checkForUpdates({ currentVersion: '3.0.0', fetchImpl: async () => { throw new Error('boom'); } });
  check('network exception returns error status', netErr.status === 'error' && netErr.error === 'NETWORK', JSON.stringify(netErr));

  const timeout = await updateCheck.checkForUpdates({ currentVersion: '3.0.0', timeoutMs: 40, fetchImpl: () => new Promise(() => {}) });
  check('timeout returns TIMEOUT without throwing', timeout.status === 'error' && timeout.error === 'TIMEOUT', JSON.stringify(timeout));

  const badBody = await updateCheck.checkForUpdates({ currentVersion: '3.0.0', fetchImpl: mockFetch(200, {}) });
  check('missing tag_name returns INVALID_RESPONSE', badBody.status === 'error' && badBody.error === 'INVALID_RESPONSE', JSON.stringify(badBody));

  /* ---------- 2. 共享诊断 ---------- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-promo-test-'));
  try {
    const ud = path.join(tmp, 'ud');
    const claudeDir = path.join(tmp, 'claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    const freePort = await getFreePort();
    const diag = await diagnostics.runDiagnostics({ appRoot: path.resolve(__dirname, '..'), userData: ud, claudeDir: claudeDir, port: freePort, healthTimeoutMs: 120 });
    const byId = {};
    for (const c of diag.checks || []) byId[c.id || c.name] = c;
    check('diagnostics returns structured checks', !!byId.node && !!byId.platform && !!byId.electron && !!byId['app-files'] && !!byId['user-data'] && !!byId.bridge && !!byId['claude-hooks'] && !!byId['startup-watcher'], Object.keys(byId).join(','));
    check('diagnostics does not create userData dir', !fs.existsSync(ud));
    check('diagnostics reports hooks uninstalled for empty claude dir', diag.hooks.installed === false && byId['claude-hooks'].status === 'info');
    check('diagnostics lists agents with labels', Array.isArray(diag.agents) && diag.agents.some((a) => a.id === 'claude') && typeof diag.ok === 'boolean');
    check('diagnostics bridge not running on closed port', diag.running === false && byId.bridge.status === 'warn');

    /* ---------- 3. 设置字段：onboarding / language / autoCheckUpdates ---------- */
    const freshStore = new SettingsStore({ filePath: path.join(tmp, 'fresh-settings.json') });
    const fresh = freshStore.get();
    check('fresh install starts with onboarding incomplete', fresh.onboarding.completed === false && fresh.onboarding.version === 1, JSON.stringify(fresh.onboarding));
    check('new settings defaults: language auto, autoCheckUpdates off', fresh.general.language === 'auto' && fresh.general.autoCheckUpdates === false);

    const upgraded = sanitize({ general: { motionMode: 'eco' } });
    check('existing user without onboarding field is treated as completed', upgraded.onboarding.completed === true && upgraded.general.language === 'auto');
    const explicit = sanitize({ onboarding: { completed: false, version: 1 } });
    check('explicit onboarding completed:false is preserved', explicit.onboarding.completed === false);
    const badLang = sanitize({ general: { language: 'fr-FR', autoCheckUpdates: 'yes' } });
    check('invalid language falls back to auto and autoCheckUpdates coerces', badLang.general.language === 'auto' && badLang.general.autoCheckUpdates === false, JSON.stringify({ lang: badLang.general.language, auto: badLang.general.autoCheckUpdates }));

    const upd = freshStore.update({ onboarding: { completed: true }, general: { language: 'en-US', autoCheckUpdates: true } });
    check('update persists onboarding/language/autoCheckUpdates', upd.onboarding.completed === true && upd.general.language === 'en-US' && upd.general.autoCheckUpdates === true);
    const reloaded = new SettingsStore({ filePath: path.join(tmp, 'fresh-settings.json') }).get();
    check('settings reload keeps values', reloaded.onboarding.completed === true && reloaded.general.language === 'en-US' && reloaded.general.autoCheckUpdates === true);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log('\n--- RESULT ---');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
