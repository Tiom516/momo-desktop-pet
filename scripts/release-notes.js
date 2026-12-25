/*
 * 从 docs/CHANGELOG.md 提取当前 tag 对应版本的发布说明，写入 release-notes.md
 * 用法：node scripts/release-notes.js [version]    （默认读取 GITHUB_REF_NAME 或 package.json version）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));

function extractVersion(changelog, version) {
  const lines = String(changelog || '').split(/\r?\n/);
  const startIdx = lines.findIndex((l) => {
    const m = l.match(/^##\s+(?:\[)?v?([0-9]+(?:\.[0-9]+){1,2}(?:[-+][^\]]+)?)(?:\])?/);
    return m && m[1] === version;
  });
  if (startIdx < 0) return '';
  const out = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

const rawTag = process.argv[2] || process.env.GITHUB_REF_NAME || ('v' + pkg.version);
const version = String(rawTag).replace(/^v/i, '');
let changelog = '';
try { changelog = fs.readFileSync(path.join(ROOT, 'docs', 'CHANGELOG.md'), 'utf8'); } catch (e) { changelog = ''; }
let notes = extractVersion(changelog, version);
if (!notes) {
  notes = '## MOMO 桌宠 v' + version + '\n\n' + (pkg.description || '') + '\n\n- 完整变更记录：https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/CHANGELOG.md';
}
const outFile = path.join(ROOT, 'release-notes.md');
fs.writeFileSync(outFile, notes + '\n', 'utf8');
console.log('[release-notes] wrote ' + outFile + ' for v' + version + ' (' + notes.length + ' chars)');
