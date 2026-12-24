/*
 * 聚焦到产生等待/审批的 Agent 窗口（Windows）
 * 优先按 pid，其次按窗口标题 / 进程名匹配；找不到时返回 ok:false 由 UI 提示手动切换。
 */
'use strict';

const { execFile } = require('child_process');

const PS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$ErrorActionPreference='SilentlyContinue'",
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class MomoWin {',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
  '}',
  '"@',
  '$cfg = $env:MOMO_FOCUS_INPUT | ConvertFrom-Json',
  '$target = $null',
  'if ($cfg.pid) { $p = Get-Process -Id ([int]$cfg.pid) -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { $target = $p } }',
  'if (-not $target -and $cfg.patterns) {',
  "  $procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -notmatch 'electron' -and $_.ProcessName -notmatch 'momo' }",
  '  foreach ($pat in $cfg.patterns) {',
  "    if ($pat -and $pat.Length -ge 2) { $found = $procs | Where-Object { $_.MainWindowTitle -like ('*' + $pat + '*') } | Select-Object -First 1; if ($found) { $target = $found; break } }",
  '  }',
  '  if (-not $target) {',
  '    foreach ($pat in $cfg.patterns) {',
  "      if ($pat -and $pat.Length -ge 3) { $found = $procs | Where-Object { $_.ProcessName -like ('*' + $pat + '*') } | Select-Object -First 1; if ($found) { $target = $found; break } }",
  '    }',
  '  }',
  '}',
  "if (-not $target) { @{ ok = $false; error = 'WINDOW_NOT_FOUND' } | ConvertTo-Json -Compress; exit 0 }",
  'if ($target.MainWindowHandle -eq 0) { @{ ok = $false; error = "NO_WINDOW" } | ConvertTo-Json -Compress; exit 0 }',
  'if ([MomoWin]::IsIconic($target.MainWindowHandle)) { [MomoWin]::ShowWindow($target.MainWindowHandle, 9) | Out-Null }',
  '[MomoWin]::ShowWindow($target.MainWindowHandle, 5) | Out-Null',
  '$ok = [MomoWin]::SetForegroundWindow($target.MainWindowHandle)',
  "@{ ok = $true; title = [string]$target.MainWindowTitle; process = [string]$target.ProcessName; foreground = [bool]$ok } | ConvertTo-Json -Compress"
].join('\n');

// macOS：用 osascript 按 pid 或进程名激活目标应用
function focusOnMac(info) {
  return new Promise((resolve) => {
    const pid = info && info.pid ? Number(info.pid) : 0;
    let script;
    if (pid) {
      script = 'tell application "System Events" to set frontmost of (first process whose unix id is ' + pid + ') to true';
    } else {
      const name = String((info && (info.agentLabel || info.titlePattern || info.projectName)) || '').replace(/["\\]/g, '');
      if (!name) { resolve({ ok: false, error: 'WINDOW_NOT_FOUND' }); return; }
      script = 'tell application "System Events" to set frontmost of (first process whose name contains "' + name + '") to true';
    }
    try {
      execFile('osascript', ['-e', script], { timeout: 5000 }, (err) => {
        if (err) resolve({ ok: false, error: 'FOCUS_COMMAND_FAILED' });
        else resolve({ ok: true, foreground: true });
      });
    } catch (e) {
      resolve({ ok: false, error: 'SPAWN_FAILED' });
    }
  });
}

function focusAgentWindow(info) {
  if (process.platform === 'darwin') return focusOnMac(info || {});
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'UNSUPPORTED_PLATFORM' });
      return;
    }
    const cfg = {
      pid: info && info.pid ? Number(info.pid) : null,
      patterns: Array.from(new Set([
        info && info.titlePattern,
        info && info.projectName,
        info && info.agentLabel
      ].filter(Boolean).map((s) => String(s).slice(0, 60))))
    };
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', PS_SCRIPT], {
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        env: Object.assign({}, process.env, { MOMO_FOCUS_INPUT: JSON.stringify(cfg) })
      }, (err, stdout) => {
        if (err) {
          resolve({ ok: false, error: 'FOCUS_COMMAND_FAILED' });
          return;
        }
        const text = String(stdout || '').trim();
        if (!text) { resolve({ ok: false, error: 'EMPTY_RESULT' }); return; }
        try {
          const j = JSON.parse(text);
          resolve(j && typeof j === 'object' ? j : { ok: false, error: 'INVALID_RESULT' });
        } catch (e) {
          resolve({ ok: false, error: 'INVALID_RESULT' });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: 'SPAWN_FAILED' });
    }
  });
}

module.exports = { focusAgentWindow };
