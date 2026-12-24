/*
 * Antigravity / 豆包 等桌面工具的探测型 Adapter 信息
 * 这些工具本地格式随版本变化且部分为闭源云端会话，优先通过 /event 桥接 / 浏览器扩展上报；
 * 这里只负责探测本机是否存在相关数据目录并声明能力。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

function exists(p) { try { fs.accessSync(p); return true; } catch (e) { return false; } }

class ProbeAdapter {
  constructor(opts) {
    this.id = opts.id;
    this.displayName = opts.displayName;
    this.envVar = opts.envVar;
    this.defaultPaths = opts.defaultPaths || [];
    this.note = opts.note || '';
    this.capabilities = Object.assign({
      sessions: false, liveProgress: 'none', tools: false, todos: false, subagents: false,
      tokens: false, cost: false, approvals: 'none'
    }, opts.capabilities || {});
  }
  paths() {
    const list = [];
    if (this.envVar && process.env[this.envVar]) list.push(process.env[this.envVar]);
    for (const p of this.defaultPaths) if (p) list.push(p);
    return list.filter((p, i) => list.indexOf(p) === i);
  }
  probe() {
    const found = this.paths().filter(exists);
    return { found: found.length > 0, foundPaths: found };
  }
  info() {
    const pr = this.probe();
    return {
      id: this.id, displayName: this.displayName,
      status: pr.found ? 'bridge-only' : 'bridge-only',
      confidence: 'high',
      paths: pr.foundPaths.length ? pr.foundPaths : this.paths(),
      found: pr.found,
      capabilities: this.capabilities,
      note: this.note
    };
  }
  start() {}
  stop() {}
  getSessions() { return []; }
}

function createAntigravityAdapter(opts) {
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return new ProbeAdapter(Object.assign({
    id: 'antigravity', displayName: 'Antigravity',
    envVar: 'MOMO_ANTIGRAVITY_DIR',
    defaultPaths: [
      path.join(appdata, 'Antigravity'),
      path.join(appdata, 'Antigravity IDE'),
      path.join(os.homedir(), '.antigravity'),
      path.join(os.homedir(), '.antigravity-ide')
    ],
    note: '已探测本地数据目录；推荐通过 VS Code/Antigravity 扩展或桥接脚本 POST /event 上报实时进度'
  }, opts || {}));
}

function createDoubaoAdapter(opts) {
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return new ProbeAdapter(Object.assign({
    id: 'doubao', displayName: '豆包',
    envVar: 'MOMO_DOUBAO_DIR',
    defaultPaths: [
      path.join(appdata, 'Doubao'),
      path.join(local, 'Doubao'),
      path.join(local, 'ByteDance', 'Doubao')
    ],
    note: '豆包为云端会话；使用随项目提供的 extensions/doubao-bridge 浏览器扩展或 POST /event 桥接上报'
  }, opts || {}));
}

module.exports = { ProbeAdapter, createAntigravityAdapter, createDoubaoAdapter };
