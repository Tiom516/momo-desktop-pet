#!/usr/bin/env node
/*
 * MOMO 桌宠 · 手动/外部进度汇报 CLI
 * Claude 会话本身会被自动监听；这个脚本用于脚本/其他 Agent 主动推送进度。
 *
 * 用法：
 *   node scripts/pet-report.js --title "整理周报" --phase "汇总数据" --progress 45 --status working
 *   node scripts/pet-report.js --title "整理周报" --phase "核对" --progress 100 --status done
 *   node scripts/pet-report.js --idle            # 清除手动汇报，回到 Claude 实时状态
 *   node scripts/pet-report.js --show            # 查看当前合并后的实时状态
 */
'use strict';

const http = require('http');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const next = process.argv[i + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}
const PORT = Number(arg('port', process.env.MOMO_BRIDGE_PORT || 47321));

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(buf) }); }
        catch (e) { resolve({ status: res.statusCode, body: buf }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  try {
    if (arg('show', false) === true) {
      const r = await request('GET', '/state');
      console.log(JSON.stringify(r.body, null, 2));
      return;
    }
    if (arg('idle', false) === true) {
      const r = await request('POST', '/task', { status: 'idle' });
      console.log(r.status === 200 ? '已清空手动任务，恢复 Claude 实时状态' : JSON.stringify(r.body));
      return;
    }
    const title = arg('title', '');
    if (!title) {
      console.error('缺少 --title（或使用 --idle / --show）');
      process.exit(2);
    }
    const payload = {
      title: String(title),
      phase: arg('phase', '进行中'),
      detail: arg('detail', ''),
      status: arg('status', 'working'),
      category: arg('category', '外部任务')
    };
    const progress = arg('progress', null);
    if (progress !== null) payload.progress = Number(progress);
    const steps = arg('steps', null);
    if (steps !== null) payload.steps = Number(steps);
    const outputs = arg('outputs', '');
    if (outputs) payload.outputs = String(outputs).split(',').map((s) => s.trim()).filter(Boolean);
    const r = await request('POST', '/task', payload);
    if (r.status === 200 && r.body && r.body.ok) {
      console.log('已汇报给 MOMO：' + title + ' · ' + payload.phase + (progress !== null ? ' · ' + Number(progress) + '%' : ''));
    } else {
      console.error('汇报失败：', JSON.stringify(r.body));
      process.exit(1);
    }
  } catch (e) {
    console.error('连接 MOMO 桥接服务失败（端口 ' + PORT + '），请确认桌宠正在运行：' + e.message);
    process.exit(1);
  }
})();
