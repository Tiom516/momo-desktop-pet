/*
 * MOMO 桌宠 · CC Switch 自动连接探测
 * - 检测本机是否安装 CC Switch（~/.cc-switch/cc-switch.db、live-state.json 等）
 * - 从其接管后的 Claude / Codex 本地配置中解析本地代理地址、模型与访问令牌
 * - TCP 探测代理是否可达；可用时 MOMO 的 AI 助手直接走该代理，无需手动填写模型与密钥
 * - 仅只读本地配置，不修改 CC Switch；无法连接时由 AI 服务回退到手动配置
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');

const DEFAULT_PORT = 15721;

function parseUrlSafe(u) {
  try { return new URL(String(u || '').trim()); } catch (e) { return null; }
}
function isLocalHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
}
function portOf(url) {
  const n = Number(url.port);
  if (n > 0) return n;
  return url.protocol === 'https:' ? 443 : 80;
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
function fileExists(p) {
  try { return fs.existsSync(p); } catch (e) { return false; }
}
function cleanStr(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!n || s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}
function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    if (!host || !port) { resolve(false); return; }
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (e) { /* ignore */ }
      resolve(ok);
    };
    const sock = net.connect({ host: host, port: port });
    sock.setTimeout(timeoutMs || 800);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

class CCSwitchDetector {
  constructor(opts) {
    opts = opts || {};
    this.homeDir = opts.homeDir || os.homedir();
    this.env = opts.env || process.env;
    this.cacheMs = opts.cacheMs == null ? 4000 : opts.cacheMs;
    this.probeTimeoutMs = opts.probeTimeoutMs || 800;
    this.readDbInfo = opts.readDbInfo !== false;
    this.now = opts.now || Date.now;
    this._cache = null;
    this._cacheAt = 0;
    this._pending = null;
    this._dbCache = null;
    this._dbCacheAt = 0;
  }

  paths() {
    const home = this.homeDir;
    const env = this.env;
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const claudeDir = env.MOMO_CLAUDE_DIR || path.join(home, '.claude');
    const codexDir = env.MOMO_CODEX_DIR || path.join(home, '.codex');
    return {
      ccSwitchDir: path.join(home, '.cc-switch'),
      db: path.join(home, '.cc-switch', 'cc-switch.db'),
      liveState: path.join(home, '.cc-switch', 'live-state.json'),
      settings: path.join(home, '.cc-switch', 'settings.json'),
      appDirs: [path.join(appData, 'com.ccswitch.desktop'), path.join(localApp, 'com.ccswitch.desktop')],
      claudeSettings: path.join(claudeDir, 'settings.json'),
      codexConfig: path.join(codexDir, 'config.toml')
    };
  }

  detect(opts) {
    opts = opts || {};
    const now = this.now();
    if (!opts.force && this._cache && now - this._cacheAt < this.cacheMs) {
      return Promise.resolve(this._cache);
    }
    if (!opts.force && this._pending) return this._pending;
    const p = this._detect(now).then((res) => {
      this._cache = res;
      this._cacheAt = this.now();
      if (this._pending === p) this._pending = null;
      return res;
    }, (err) => {
      if (this._pending === p) this._pending = null;
      const fallback = this._unavailable('', null, 'DETECT_FAILED', String(err && err.message || err));
      this._cache = fallback;
      this._cacheAt = this.now();
      return fallback;
    });
    this._pending = p;
    return p;
  }

  _unavailable(dir, candidate, reason, detail) {
    return {
      installed: !!dir,
      dir: dir || '',
      available: false,
      reason: reason || 'NOT_AVAILABLE',
      detail: detail || '',
      source: candidate ? candidate.source : '',
      baseUrl: candidate ? candidate.baseUrl : '',
      apiKey: candidate ? candidate.apiKey : '',
      model: candidate ? candidate.model : '',
      modelLabel: candidate ? candidate.modelLabel : '',
      providerLabel: 'CC Switch',
      proxy: candidate ? { host: candidate.host, port: candidate.port, reachable: false } : null,
      checkedAt: this.now()
    };
  }

  _claudeCandidate(paths) {
    const s = readJson(paths.claudeSettings);
    if (!s || !s.env || typeof s.env !== 'object') return null;
    const env = s.env;
    const rawUrl = String(env.ANTHROPIC_BASE_URL || '').trim();
    const u = parseUrlSafe(rawUrl);
    if (!u || !isLocalHost(u.hostname)) return null;
    const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
    const port = portOf(u);
    const rawModel = String(env.ANTHROPIC_MODEL || env.ANTHROPIC_DEFAULT_SONNET_MODEL || env.ANTHROPIC_DEFAULT_OPUS_MODEL || 'claude-sonnet-5').trim();
    const label = String(
      env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME ||
      env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ||
      env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ||
      env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ||
      ''
    ).trim();
    return {
      source: 'claude-settings',
      baseUrl: u.origin,
      host: host,
      port: port,
      apiKey: String(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || 'PROXY_MANAGED'),
      model: rawModel,
      modelLabel: label || rawModel
    };
  }

  _codexCandidate(paths) {
    let text = '';
    try { text = fs.readFileSync(paths.codexConfig, 'utf8'); } catch (e) { return null; }
    const m = text.match(/base_url\s*=\s*["']([^"']+)["']/i);
    if (!m) return null;
    const u = parseUrlSafe(m[1]);
    if (!u || !isLocalHost(u.hostname)) return null;
    const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
    const port = portOf(u);
    const mm = text.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
    const modelLabel = mm ? mm[1] : '';
    return {
      source: 'codex-config',
      baseUrl: u.protocol + '//' + host + ':' + port,
      host: host,
      port: port,
      apiKey: 'PROXY_MANAGED',
      model: 'claude-sonnet-5',
      modelLabel: modelLabel || 'claude-sonnet-5'
    };
  }

  _envCandidate() {
    const raw = String(this.env.MOMO_CCSWITCH_URL || '').trim();
    if (!raw) return null;
    const u = parseUrlSafe(raw);
    if (!u) return null;
    const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
    const model = String(this.env.MOMO_CCSWITCH_MODEL || 'claude-sonnet-5');
    const label = String(this.env.MOMO_CCSWITCH_MODEL_LABEL || model);
    return {
      source: 'env',
      baseUrl: u.origin,
      host: host,
      port: portOf(u),
      apiKey: String(this.env.MOMO_CCSWITCH_TOKEN || 'PROXY_MANAGED'),
      model: model,
      modelLabel: label
    };
  }

  _readDbInfo(dbPath) {
    if (!this.readDbInfo || !fileExists(dbPath)) return Promise.resolve(null);
    const now = this.now();
    if (this._dbCache && now - this._dbCacheAt < 300000) return Promise.resolve(this._dbCache);
    const script = [
      'import sqlite3,json,sys',
      'con=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True)',
      'out={"port":None,"provider":"","modelLabel":"","model":""}',
      'try:',
      ' r=con.execute("SELECT listen_port FROM proxy_config WHERE enabled=1 AND proxy_enabled=1 ORDER BY CASE app_type WHEN \'claude\' THEN 0 WHEN \'codex\' THEN 1 ELSE 2 END LIMIT 1").fetchone()',
      ' if r: out["port"]=int(r[0])',
      'except Exception: pass',
      'try:',
      ' r=con.execute("SELECT name,settings_config FROM providers WHERE app_type=\'claude\' AND is_current=1 LIMIT 1").fetchone()',
      ' if not r: r=con.execute("SELECT name,settings_config FROM providers WHERE app_type=\'codex\' AND is_current=1 LIMIT 1").fetchone()',
      ' if r:',
      '  out["provider"]=str(r[0] or "")',
      '  sc=json.loads(r[1] or "{}")',
      '  env=sc.get("env") or {}',
      '  nm=str(env.get("ANTHROPIC_DEFAULT_SONNET_MODEL_NAME") or env.get("ANTHROPIC_MODEL") or "")',
      '  ml=str(env.get("ANTHROPIC_MODEL") or env.get("ANTHROPIC_DEFAULT_SONNET_MODEL") or "")',
      '  if nm: out["modelLabel"]=nm',
      '  if ml: out["model"]=ml',
      'except Exception: pass',
      'print(json.dumps(out))'
    ].join('\n');
    const tryRun = (cmd) => new Promise((resolve) => {
      try {
        execFile(cmd, ['-c', script, dbPath], { timeout: 1500, windowsHide: true, maxBuffer: 16 * 1024 }, (err, stdout) => {
          if (err) { resolve(null); return; }
          try {
            const j = JSON.parse(String(stdout || '').trim());
            resolve(j && typeof j === 'object' ? j : null);
          } catch (e) { resolve(null); }
        });
      } catch (e) { resolve(null); }
    });
    return tryRun('python').then((r) => r || tryRun('py')).then((r) => r || tryRun('python3')).then((r) => {
      this._dbCache = r;
      this._dbCacheAt = this.now();
      return r;
    }).catch(() => null);
  }

  async _detect(now) {
    const paths = this.paths();
    const envCand = this._envCandidate();
    const ccFiles = {
      db: fileExists(paths.db),
      liveState: fileExists(paths.liveState),
      settings: fileExists(paths.settings),
      appDir: paths.appDirs.some(fileExists)
    };
    let dir = '';
    if (ccFiles.db || ccFiles.liveState || ccFiles.settings) dir = paths.ccSwitchDir;
    else if (ccFiles.appDir) dir = paths.appDirs.find(fileExists) || '';
    const installed = !!dir || !!envCand;

    if (!installed) {
      return this._unavailable('', null, 'CCSWITCH_NOT_FOUND', '未检测到 CC Switch');
    }

    let candidate = envCand || this._claudeCandidate(paths) || this._codexCandidate(paths);
    let dbInfo = null;
    if (!candidate) {
      dbInfo = await this._readDbInfo(paths.db);
      const port = (dbInfo && Number(dbInfo.port)) || DEFAULT_PORT;
      candidate = {
        source: dbInfo && dbInfo.port ? 'db' : 'default',
        baseUrl: 'http://127.0.0.1:' + port,
        host: '127.0.0.1',
        port: port,
        apiKey: 'PROXY_MANAGED',
        model: 'claude-sonnet-5',
        modelLabel: 'claude-sonnet-5'
      };
    } else if (this.readDbInfo && ccFiles.db && now - this._dbCacheAt > 300000) {
      dbInfo = await this._readDbInfo(paths.db);
    }
    if (!dbInfo && this._dbCache) dbInfo = this._dbCache;

    const reachable = await tcpProbe(candidate.host, candidate.port, this.probeTimeoutMs);
    const providerName = dbInfo && dbInfo.provider ? String(dbInfo.provider).trim() : '';
    let modelLabel = candidate.modelLabel || '';
    const isClaudeAlias = (x) => /^claude-(sonnet|opus|haiku|fable)/i.test(String(x || ''));
    // 环境变量里的 claude-* 是本地代理别名；若数据库中存在供应商真实模型显示名则优先使用
    if ((!modelLabel || isClaudeAlias(modelLabel)) && dbInfo) {
      const dbLabel = String(dbInfo.modelLabel || dbInfo.model || '').trim();
      if (dbLabel && !isClaudeAlias(dbLabel)) modelLabel = dbLabel;
    }
    if (!modelLabel) modelLabel = candidate.model;
    candidate.modelLabel = modelLabel;
    const parts = ['CC Switch'];
    if (providerName && modelLabel.indexOf(providerName) !== 0) parts.push(providerName);
    if (modelLabel && parts.indexOf(modelLabel) < 0) parts.push(modelLabel);
    const providerLabel = parts.join(' · ');

    if (!reachable) {
      const res = this._unavailable(dir, candidate, 'PROXY_UNREACHABLE', '检测到 CC Switch，但本地代理未运行或端口不可达');
      res.installed = true;
      res.dir = dir;
      res.providerLabel = providerLabel;
      res.proxy = { host: candidate.host, port: candidate.port, reachable: false };
      res.modelLabel = modelLabel;
      res.model = candidate.model;
      res.baseUrl = candidate.baseUrl;
      res.source = candidate.source;
      return res;
    }
    return {
      installed: true,
      dir: dir,
      available: true,
      reason: 'OK',
      detail: '',
      source: candidate.source,
      baseUrl: candidate.baseUrl,
      apiKey: candidate.apiKey,
      model: candidate.model,
      modelLabel: modelLabel,
      providerLabel: providerLabel,
      proxy: { host: candidate.host, port: candidate.port, reachable: true },
      checkedAt: now
    };
  }
}

module.exports = { CCSwitchDetector, DEFAULT_PORT, isLocalHost };
