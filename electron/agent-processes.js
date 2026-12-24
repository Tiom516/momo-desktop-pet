/*
 * MOMO 桌宠 · Agent 进程探测（通用）
 * 用于：
 *  - 桌宠运行中：检测到任意已支持 / 自定义 Agent 打开或开始任务时自动显示桌宠
 *  - 后台监听进程（agent-watch.js）：桌宠未运行时在 Agent 打开后自动拉起
 *
 * 识别方式不局限于某一台电脑上已安装的 Agent：
 *  1. 常见 Agent 应用 / CLI 的内置进程名清单（Windows/macOS/Linux 通用）
 *  2. 通过 node / python / bun 等运行时启动的 CLI Agent：检查命令行中的包/脚本名
 *  3. 用户在「设置 → 通用 → Agent 启动联动」中填写的自定义进程名（支持 * 通配符）
 *
 * 说明：命令行扫描仅针对运行时进程，避免把 shell 命令文本里出现的 agent 关键词误判为 Agent；
 * 调用频率由 createAgentProcessDetector() 节流控制，降低后台开销。
 */
'use strict';

const { execFile } = require('child_process');

// 这些运行时进程（如 node.exe / python.exe）可能通过命令行启动 npm / Python 类 CLI Agent
const RUNTIME_PROCESS_NAMES = [
  'node', 'node.exe', 'python', 'python.exe', 'python3', 'python3.exe', 'pythonw.exe',
  'bun', 'bun.exe', 'deno', 'deno.exe', 'java', 'java.exe', 'dotnet', 'dotnet.exe', 'ruby', 'ruby.exe'
];

// 内置 Agent 进程规则：
//  - names: 进程镜像名（小写，含 .exe 与不含均可）
//  - cmdline: 匹配运行时进程命令行（RegExp，斜杠已同时兼容 / 与 \）
//  - labels: 展示名称，第一项作为短标签
const AGENT_PROCESS_RULES = [
  {
    id: 'claude',
    labels: ['Claude', 'CC-GUI'],
    names: ['claude', 'claude.exe', 'claude-gui', 'claude-gui.exe', 'claude-code', 'claude-code.exe', 'claude-desktop', 'claude-desktop.exe'],
    cmdline: [/@anthropic-ai[\\/]claude-code/i, /claude-code[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'codex',
    labels: ['Codex'],
    names: ['codex', 'codex.exe', 'codex-cli', 'codex-cli.exe'],
    cmdline: [/@openai[\\/]codex(?:[\\/]|$)/i]
  },
  {
    id: 'workbuddy',
    labels: ['WorkBuddy'],
    names: ['workbuddy', 'workbuddy.exe'],
    cmdline: [/[\\/]workbuddy[\\/](?:cli|bin)[\\/]/i, /@workbuddy[\\/]/i]
  },
  {
    id: 'antigravity',
    labels: ['Antigravity'],
    names: ['antigravity', 'antigravity.exe', 'antigravity ide', 'antigravity ide.exe'],
    cmdline: [/[\\/]antigravity[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'doubao',
    labels: ['豆包'],
    names: ['doubao', 'doubao.exe'],
    cmdline: [/[\\/]doubao[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'cursor',
    labels: ['Cursor'],
    names: ['cursor', 'cursor.exe', 'cursor-agent', 'cursor-agent.exe'],
    cmdline: [/cursor-agent(?:[\\/]|\s|$)/i]
  },
  {
    id: 'windsurf',
    labels: ['Windsurf'],
    names: ['windsurf', 'windsurf.exe', 'windsurf-next', 'windsurf-next.exe'],
    cmdline: [/windsurf(?:-next)?[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'trae',
    labels: ['Trae'],
    names: ['trae', 'trae.exe', 'trae-cn', 'trae-cn.exe', 'trae-cli', 'trae-cli.exe'],
    cmdline: [/trae-cli(?:[\\/]|\s|$)/i, /[\\/]trae(?:-cn)?[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'kiro',
    labels: ['Kiro'],
    names: ['kiro', 'kiro.exe', 'kiro-cli', 'kiro-cli.exe'],
    cmdline: [/kiro-cli(?:[\\/]|\s|$)/i]
  },
  {
    id: 'qoder',
    labels: ['Qoder'],
    names: ['qoder', 'qoder.exe', 'qodercli', 'qodercli.exe', 'qoder-cli', 'qoder-cli.exe'],
    cmdline: [/qodercli(?:[\\/]|\s|$)/i, /qoder-cli(?:[\\/]|\s|$)/i]
  },
  {
    id: 'comate',
    labels: ['文心快码 Comate'],
    names: ['comate', 'comate.exe', 'baidu-comate', 'baidu-comate.exe'],
    cmdline: [/[\\/]comate[\\/](?:cli|bin)[\\/]/i, /baidu-comate(?:[\\/]|\s|$)/i]
  },
  {
    id: 'gemini',
    labels: ['Gemini CLI'],
    names: ['gemini', 'gemini.exe', 'gemini-cli', 'gemini-cli.exe'],
    cmdline: [/@google[\\/]gemini-cli/i, /gemini-cli[\\/](?:dist|bin)[\\/]/i]
  },
  {
    id: 'qwen',
    labels: ['Qwen Code'],
    names: ['qwen', 'qwen.exe', 'qwen-code', 'qwen-code.exe'],
    cmdline: [/@qwen-code[\\/]qwen-code/i, /qwen-code[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'kimi',
    labels: ['Kimi CLI'],
    names: ['kimi', 'kimi.exe', 'kimi-cli', 'kimi-cli.exe'],
    cmdline: [/@moonshot-ai[\\/]kimi-cli/i, /kimi-cli[\\/](?:dist|bin)[\\/]/i]
  },
  {
    id: 'opencode',
    labels: ['OpenCode'],
    names: ['opencode', 'opencode.exe', 'opencode-ai', 'opencode-ai.exe'],
    cmdline: [/opencode-ai[\\/]/i, /[\\/]opencode[\\/](?:bin|dist)[\\/]/i]
  },
  {
    id: 'aider',
    labels: ['Aider'],
    names: ['aider', 'aider.exe', 'aider-chat', 'aider-chat.exe'],
    cmdline: [/aider-chat/i, /(?:^|\s)-m\s+aider(?:\s|$)/i, /[\\/]aider[\\/](?:main|coders)\.py/i]
  },
  {
    id: 'goose',
    labels: ['Goose'],
    names: ['goose', 'goose.exe', 'goose-cli', 'goose-cli.exe'],
    cmdline: [/goose-cli(?:[\\/]|\s|$)/i, /[\\/]goose[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'cline',
    labels: ['Cline'],
    names: ['cline', 'cline.exe', 'cline-cli', 'cline-cli.exe'],
    cmdline: [/@cline[\\/]/i, /[\\/]cline(?:-cli)?[\\/](?:bin|dist)[\\/]/i]
  },
  {
    id: 'roo',
    labels: ['Roo Code'],
    names: ['roo', 'roo.exe', 'roo-code', 'roo-code.exe'],
    cmdline: [/@roocode[\\/]/i, /roo-code[\\/](?:cli|bin)[\\/]/i]
  },
  {
    id: 'copilot',
    labels: ['GitHub Copilot CLI'],
    names: ['copilot', 'copilot.exe', 'github-copilot-cli', 'github-copilot-cli.exe'],
    cmdline: [/@github[\\/]copilot/i, /github-copilot-cli/i]
  },
  {
    id: 'augment',
    labels: ['Augment'],
    names: ['augment', 'augment.exe', 'augment-code', 'augment-code.exe'],
    cmdline: [/augment-code(?:[\\/]|\s|$)/i, /@augmentcode[\\/]/i]
  },
  {
    id: 'zed',
    labels: ['Zed'],
    names: ['zed', 'zed.exe'],
    cmdline: []
  }
];

const RUNTIME_SET = new Set(RUNTIME_PROCESS_NAMES);

function normalizeName(name) {
  return String(name || '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/').split('/').pop().toLowerCase();
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 自定义进程规则（设置 general.agentWatchCustom）：数组或以逗号/换行分隔的字符串
// 安全限制：去掉空项、控制字符、纯通配符（* / ? / *.exe）与重复项，最多 40 条、每条 60 字符
function normalizeCustomProcesses(input) {
  let list = [];
  if (Array.isArray(input)) list = input.slice();
  else if (typeof input === 'string') list = input.split(/[\r\n,，;；]+/);
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f]/g, '').trim();
    if (!s) continue;
    if (s.length > 60) s = s.slice(0, 60);
    const meaningful = s.replace(/^[*?\s]+|[*?\s]+$/g, '').replace(/\.exe$/i, '');
    if (!meaningful) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 40) break;
  }
  return out;
}

function wildcardToRegExp(pattern) {
  const s = String(pattern || '').trim().toLowerCase();
  const body = escapeRegExp(s).replace(/\\\*/g, '.*').replace(/\\\?/g, '.');
  return new RegExp('^' + body + '$');
}

function customRuleId(entry) {
  return 'custom:' + String(entry).trim().toLowerCase();
}

function buildCustomRules(input) {
  return normalizeCustomProcesses(input).map((entry) => {
    const lower = entry.trim().toLowerCase();
    const wildcard = /[*?]/.test(lower);
    return {
      id: customRuleId(entry),
      labels: [entry],
      entry: entry,
      lower: lower,
      wildcard: wildcard,
      plain: lower.replace(/\.exe$/, ''),
      nameRegex: wildcard ? wildcardToRegExp(lower) : null,
      cmdRegex: wildcard ? wildcardToRegExp(lower) : null
    };
  });
}

function customMatchesName(rule, fullName) {
  const full = normalizeName(fullName);
  const base = full.replace(/\.exe$/, '');
  if (rule.wildcard) {
    return rule.nameRegex.test(full) || rule.nameRegex.test(base) || rule.nameRegex.test(base + '.exe');
  }
  return base === rule.plain || full === rule.lower;
}

function customMatchesCommandLine(rule, commandLine) {
  const c = String(commandLine || '').toLowerCase();
  if (!c) return false;
  if (rule.wildcard) return rule.cmdRegex.test(c);
  if (rule.plain.length < 3) return false;
  const re = new RegExp('(^|[\\\\/\\s"\'=:;])' + escapeRegExp(rule.plain) + '($|[\\\\/\\s"\'\\.;,)])');
  return re.test(c);
}

// 解析进程列表并匹配 Agent
// opts.customProcesses: 自定义进程/通配符列表
// opts.commandLines: [{name, commandLine}] 运行时进程命令行（可选）
function matchAgents(processNames, opts) {
  opts = opts || {};
  const custom = normalizeCustomProcesses(opts.customProcesses != null ? opts.customProcesses : (opts.custom || []));
  const names = (processNames || []).map(normalizeName).filter(Boolean);
  const nameSet = new Set(names);
  const runtimeCmdLines = (Array.isArray(opts.commandLines) ? opts.commandLines : [])
    .map((item) => {
      const n = normalizeName(item && (item.name || item.process));
      const commandLine = String(item && (item.commandLine || item.cmd) || '');
      return { name: n, commandLine: commandLine };
    })
    .filter((x) => x.name && x.commandLine && RUNTIME_SET.has(x.name));

  const agents = [];
  const matched = [];
  const claimedProcesses = new Set();

  for (const rule of AGENT_PROCESS_RULES) {
    const ruleNames = (rule.names || []).map((n) => n.toLowerCase());
    let hit = '';
    let via = '';
    for (const n of ruleNames) {
      if (nameSet.has(n)) { hit = n; via = 'process'; break; }
      const withExe = n.replace(/\.exe$/, '') + '.exe';
      if (nameSet.has(withExe)) { hit = withExe; via = 'process'; break; }
    }
    if (!hit) {
      const patterns = rule.cmdline || [];
      for (const cl of runtimeCmdLines) {
        if (patterns.some((re) => re.test(cl.commandLine))) { hit = cl.name; via = 'cmdline'; break; }
      }
    }
    if (hit) {
      agents.push(rule.id);
      matched.push({ agentId: rule.id, process: hit, labels: rule.labels, via: via });
      if (via === 'process') claimedProcesses.add(hit);
    }
  }

  for (const rule of buildCustomRules(custom)) {
    const hitName = names.find((n) => !claimedProcesses.has(n) && customMatchesName(rule, n));
    if (hitName) {
      agents.push(rule.id);
      matched.push({ agentId: rule.id, process: hitName, labels: rule.labels, via: 'process', custom: true });
      claimedProcesses.add(hitName);
      continue;
    }
    for (const cl of runtimeCmdLines) {
      if (customMatchesCommandLine(rule, cl.commandLine)) {
        agents.push(rule.id);
        matched.push({ agentId: rule.id, process: cl.name, labels: rule.labels, via: 'cmdline', custom: true });
        break;
      }
    }
  }

  return { agents: agents, matched: matched, processNames: names };
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

// tasklist CSV 详细解析：[{ name, pid }]
function parseTasklistCsvDetailed(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    const cols = parseCsvLine(s);
    const name = String(cols[0] || '').trim();
    if (!name) continue;
    out.push({ name: name, pid: String(cols[1] || '').trim() });
  }
  return out;
}

function parseTasklistCsv(text) {
  return parseTasklistCsvDetailed(text).map((p) => p.name);
}

function listProcessNames(opts) {
  opts = opts || {};
  const timeout = opts.timeoutMs || 1800;
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { timeout: timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
        if (err) { resolve({ ok: false, processNames: [], processes: [], error: err.message }); return; }
        const detailed = parseTasklistCsvDetailed(stdout);
        resolve({ ok: true, processNames: detailed.map((p) => p.name), processes: detailed });
      });
      return;
    }
    execFile('ps', ['-A', '-o', 'pid=', '-o', 'comm='], { timeout: timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) { resolve({ ok: false, processNames: [], processes: [], error: err.message }); return; }
      const detailed = String(stdout || '').split(/\r?\n/).map((line) => {
        const m = line.trim().match(/^(\d+)\s+(.+)$/);
        if (!m) return null;
        return { name: normalizeName(m[2]), pid: m[1] };
      }).filter(Boolean);
      resolve({ ok: true, processNames: detailed.map((p) => p.name), processes: detailed });
    });
  });
}

function parseProcessCommandLinesJson(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return [];
  let data;
  try { data = JSON.parse(raw); } catch (e) { return []; }
  const arr = Array.isArray(data) ? data : [data];
  const items = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const name = normalizeName(item.Name || item.name || '');
    const commandLine = String(item.CommandLine || item.commandLine || '');
    if (name && commandLine) items.push({ name: name, commandLine: commandLine });
  }
  return items;
}

function parseWmicCsv(text) {
  const items = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || /^Node,CommandLine,Name$/i.test(line)) continue;
    const first = line.indexOf(',');
    const last = line.lastIndexOf(',');
    if (first < 0 || last <= first) continue;
    let name = line.slice(last + 1).trim().replace(/^"|"$/g, '');
    let cmd = line.slice(first + 1, last).trim();
    if (cmd.charAt(0) === '"' && cmd.charAt(cmd.length - 1) === '"') cmd = cmd.slice(1, -1).replace(/""/g, '"');
    cmd = cmd.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    name = normalizeName(name);
    if (name && cmd) items.push({ name: name, commandLine: cmd });
  }
  return items;
}

// 获取运行时进程（node/python/bun/...）命令行
//  - Windows：PowerShell CIM，失败时回退 wmic
//  - macOS/Linux：ps -axo pid=,args=，从命令行首 token 识别运行时
function listProcessCommandLines(opts) {
  opts = opts || {};
  const timeout = opts.timeoutMs || 4000;
  if (process.platform !== 'win32') {
    return new Promise((resolve) => {
      execFile('ps', ['-axo', 'pid=,args='], { timeout: timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (err) { resolve({ ok: false, items: [], error: err.message }); return; }
        const items = [];
        for (const raw of String(stdout || '').split(/\r?\n/)) {
          const m = raw.trim().match(/^(\d+)\s+(.+)$/);
          if (!m) continue;
          const args = m[2];
          const first = args.split(/\s+/)[0] || '';
          const name = normalizeName(first.split(/[\\/]/).pop() || '');
          if (name && RUNTIME_SET.has(name)) items.push({ name: name, commandLine: args });
        }
        resolve({ ok: true, items: items, source: 'ps' });
      });
    });
  }
  const namePattern = '^(' + RUNTIME_PROCESS_NAMES.map((n) => escapeRegExp(n)).join('|') + ')$';
  const psScript = '$ErrorActionPreference = "SilentlyContinue"; ' +
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' +
    'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.Name -match \'' + namePattern + '\' } ' +
    '| Select-Object Name,CommandLine | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      timeout: timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024
    }, (err, stdout) => {
      if (!err) {
        resolve({ ok: true, items: parseProcessCommandLinesJson(stdout), source: 'powershell' });
        return;
      }
      execFile('wmic', ['process', 'get', 'Name,CommandLine', '/format:csv'], {
        timeout: timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024
      }, (err2, out2) => {
        if (err2) { resolve({ ok: false, items: [], error: err2.message || (err && err.message) || 'CMD_QUERY_FAILED' }); return; }
        resolve({ ok: true, items: parseWmicCsv(out2), source: 'wmic' });
      });
    });
  });
}

function listAgentProcesses(opts) {
  opts = opts || {};
  return listProcessNames(opts).then((res) => {
    if (!res.ok) return { agents: [], matched: [], processNames: [], ok: false, error: res.error };
    const m = matchAgents(res.processNames, {
      customProcesses: opts.customProcesses,
      commandLines: opts.commandLines
    });
    m.ok = true;
    m.processNames = res.processNames;
    return m;
  });
}

function runtimeSignatureOf(processes, processNames) {
  if (Array.isArray(processes) && processes.length) {
    return processes
      .map((p) => ({ name: normalizeName(p && p.name), pid: String(p && p.pid || '') }))
      .filter((p) => p.name && RUNTIME_SET.has(p.name))
      .map((p) => p.name + ':' + p.pid)
      .sort()
      .join(',');
  }
  return (processNames || []).map(normalizeName).filter((n) => RUNTIME_SET.has(n)).sort().join(',');
}

// 带节流的检测器：
//  - 每次只跑轻量 tasklist / ps
//  - 命令行扫描首次执行；之后每 commandLineIntervalMs（默认 45s）或发现新的 node/python 等运行时进程时刷新
//  - 若当前没有 node/python/bun 等运行时进程，则跳过 PowerShell 扫描（此时不可能存在 CLI 形式的 Agent）
function createAgentProcessDetector(opts) {
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const scanIntervalMs = Number(opts.commandLineIntervalMs) >= 0 ? Number(opts.commandLineIntervalMs) : 45000;
  const changeCooldownMs = opts.changeCooldownMs != null ? Number(opts.changeCooldownMs) : 2000;
  const fetchNames = opts.listNames || ((o) => listProcessNames(o));
  const fetchCommandLines = opts.listCommandLines || ((o) => listProcessCommandLines(o));
  let cachedCommandLines = [];
  let lastScanAt = 0;
  let lastRuntimeSig = null;

  async function detect(customProcesses) {
    let base;
    try {
      base = await fetchNames({ timeoutMs: opts.timeoutMs });
    } catch (e) {
      base = { ok: false, error: e && e.message ? e.message : String(e) };
    }
    if (!base || !base.ok) {
      return { ok: false, agents: [], matched: [], processNames: [], error: base && base.error };
    }
    const processNames = base.processNames || [];
    const runtimeSig = runtimeSignatureOf(base.processes, processNames);
    const now = Date.now();
    const runtimeChanged = lastRuntimeSig !== null && runtimeSig !== lastRuntimeSig;
    lastRuntimeSig = runtimeSig;
    const due = now - lastScanAt >= scanIntervalMs;
    if (opts.commandLine !== false && platform === 'win32' && runtimeSig && (due || (runtimeChanged && now - lastScanAt >= changeCooldownMs))) {
      lastScanAt = Date.now();
      try {
        const cl = await fetchCommandLines({ timeoutMs: opts.cmdTimeoutMs || 4000 });
        if (cl && cl.ok && Array.isArray(cl.items)) cachedCommandLines = cl.items;
      } catch (e) { /* 保留上一次结果 */ }
    }
    const m = matchAgents(processNames, {
      customProcesses: customProcesses,
      commandLines: cachedCommandLines
    });
    m.ok = true;
    m.processNames = processNames;
    m.commandLineScanned = cachedCommandLines.length > 0;
    return m;
  }

  function reset() {
    cachedCommandLines = [];
    lastScanAt = 0;
    lastRuntimeSig = null;
  }

  return { detect: detect, reset: reset };
}

function agentLabels(agentIds, opts) {
  const map = {};
  for (const r of AGENT_PROCESS_RULES) map[r.id] = r.labels[0];
  const customInput = Array.isArray(opts) ? opts : (opts && opts.customProcesses);
  for (const entry of normalizeCustomProcesses(customInput)) map[customRuleId(entry)] = entry;
  return (agentIds || []).map((id) => {
    if (map[id]) return map[id];
    if (String(id).indexOf('custom:') === 0) return String(id).slice(7);
    return id;
  });
}

function supportedAgents() {
  return AGENT_PROCESS_RULES.map((r) => ({ id: r.id, label: r.labels[0], labels: r.labels.slice() }));
}

module.exports = {
  AGENT_PROCESS_RULES,
  RUNTIME_PROCESS_NAMES,
  matchAgents,
  parseTasklistCsv,
  parseTasklistCsvDetailed,
  parseProcessCommandLinesJson,
  parseWmicCsv,
  listProcessNames,
  listProcessCommandLines,
  listAgentProcesses,
  createAgentProcessDetector,
  normalizeCustomProcesses,
  agentLabels,
  supportedAgents,
  normalizeName
};
