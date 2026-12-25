/* Electron 冒烟脚本：由 `electron . --smoke` 触发
 * 验证：透明桌宠 / 真实 Claude 实时状态 / 固定窗口缩放 / 复位到底部 / 拖动约束 / 任务台 / 本地桥接 / 内存占用
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function capture(win, file) {
  return win.webContents.capturePage().then((image) => {
    fs.writeFileSync(file, image.toPNG());
    console.log('[smoke] saved', path.basename(file));
  });
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port: port,
      path: urlPath,
      method: method,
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

async function run(ctx) {
  // 打包后 __dirname 位于只读 app.asar 内，截图改写到可写的用户数据目录；开发模式仍写入仓库 screenshots/
  const out = process.env.MOMO_SMOKE_OUT || (ctx.app.isPackaged ? path.join(ctx.app.getPath('userData'), 'smoke-screenshots') : path.join(__dirname, '..', 'screenshots'));
  fs.mkdirSync(out, { recursive: true });
  let failed = false;
  const results = [];
  const check = (name, ok, extra) => {
    results.push({ name, ok: !!ok, extra: extra || '' });
    console.log((ok ? 'PASS ' : 'FAIL ') + '[smoke] ' + name + (extra ? ' — ' + extra : ''));
  };

  try {
    const pet = ctx.getPetWin();
    if (!pet) throw new Error('pet window missing');
    if (pet.webContents.isLoading()) {
      await new Promise((resolve) => pet.webContents.once('did-finish-load', resolve));
    }
    await delay(1800);

    await capture(pet, path.join(out, 'electron-pet-main.png'));

    // 若从 Claude 会话内启动测试，固定追踪当前会话，避免其他同时运行的会话抢占焦点
    if (process.env.CLAUDE_CODE_SESSION_ID && ctx.watcher) {
      ctx.watcher().setForcedSession(process.env.CLAUDE_CODE_SESSION_ID);
      await delay(900);
    }

    // ---- 1. 真实 Claude 实时状态（本次测试运行在 Claude 会话中，应能读到当前会话）----
    const realState = await pet.webContents.executeJavaScript('window.__momoDemo.state()');
    console.log('[smoke] live state:', JSON.stringify({
      source: realState && realState.source,
      status: realState && realState.status,
      title: realState && realState.shortTitle,
      phase: realState && realState.phaseLabel,
      detail: realState && realState.phaseDetail,
      progressKnown: realState && realState.progressKnown,
      stepsCompleted: realState && realState.stepsCompleted,
      sessionId: realState && realState.sessionId
    }));
    check('pet receives real Claude work state', !!(realState && realState.source === 'claude' && realState.sessionId && realState.title),
      (realState && realState.source) + ' / ' + (realState && realState.status));
    if (realState && realState.status === 'working') {
      check('live state reflects current activity or steps', !!(realState.phaseLabel && (realState.phaseDetail || realState.stepsCompleted >= 0)),
        realState.phaseLabel + ' · ' + realState.phaseDetail);
    }

    // ---- 2. 缩放：固定窗口尺寸不变，只改 CSS 缩放比例 ----
    const geomBefore = pet.getContentBounds();
    const meta = await pet.webContents.executeJavaScript('window.petAPI.getMeta()');
    const requestedScale = await pet.webContents.executeJavaScript('window.__momoDemo.setScale(1.25)');
    await delay(350);
    const geomScaled = pet.getContentBounds();
    const cssScale = await pet.webContents.executeJavaScript('window.__momoDemo.scale()');
    console.log('[smoke] pet scale:', JSON.stringify({ requested: 1.25, applied: requestedScale, cssScale, maxScale: meta.maxPetScale, geomBefore, geomScaled }));
    check('scale clamped to screen max and applied in CSS', Math.abs(cssScale - requestedScale) < 0.002 && Math.abs(cssScale - meta.maxPetScale) < 0.002,
      'css=' + Number(cssScale).toFixed(3) + ' max=' + Number(meta.maxPetScale).toFixed(3));
    check('window size stays fixed during scale change', geomScaled.width === geomBefore.width && geomScaled.height === geomBefore.height && geomScaled.x === geomBefore.x && geomScaled.y === geomBefore.y,
      geomScaled.width + 'x' + geomScaled.height);
    await capture(pet, path.join(out, 'electron-pet-scaled.png'));

    await pet.webContents.executeJavaScript('window.__momoDemo.setScale(0.1)');
    await delay(300);
    const lowScale = await pet.webContents.executeJavaScript('window.__momoDemo.scale()');
    const smallUI = await pet.webContents.executeJavaScript('(function(){var h=document.querySelector("#petResize").getBoundingClientRect(); var p=document.querySelector("#taskPill").getBoundingClientRect(); var f=document.querySelector("#petFloat").getBoundingClientRect(); return {handleW:Math.round(h.width),handleH:Math.round(h.height),pillW:Math.round(p.width),pillH:Math.round(p.height),pillBottom:Math.round(p.bottom),petTop:Math.round(f.top),compact:document.querySelector("#petWorld").classList.contains("is-compact-ui"),inv:getComputedStyle(document.documentElement).getPropertyValue("--pet-ui-inv").trim()};})()');
    check('scale can shrink to 20%', Math.abs(lowScale - 0.2) < 0.002, Number(lowScale).toFixed(2));
    check('floating UI stays usable at 20%', smallUI.inv === '4.000' && smallUI.handleW >= 22 && smallUI.handleH >= 22 && smallUI.pillW >= 110 && smallUI.pillH >= 20 && smallUI.compact,
      JSON.stringify(smallUI));
    check('compact progress pill does not cover pet at 20%', smallUI.pillBottom <= smallUI.petTop + 6,
      'pillBottom=' + smallUI.pillBottom + ' petTop=' + smallUI.petTop);
    await pet.webContents.executeJavaScript('window.__momoDemo.setScale(1)');
    await delay(300);

    // ---- 3. 复位到桌面右下角 + 拖动（按可见桌宠区域放置，透明边距可在屏幕外）----
    const { screen } = require('electron');
    const wa = screen.getPrimaryDisplay().workArea;
    const visibleOf = async () => {
      const b = pet.getBounds();
      const s = await pet.webContents.executeJavaScript('window.__momoDemo.scale()');
      return { win: b, s: s, x: b.x + (b.width - 440 * s) / 2, y: b.y + b.height - 680 * s, right: b.x + (b.width + 440 * s) / 2, bottom: b.y + b.height, w: 440 * s, h: 680 * s };
    };
    const reset = ctx.resetPetPosition();
    await delay(250);
    const afterReset = pet.getBounds();
    const vReset = await visibleOf();
    console.log('[smoke] reset window bounds:', JSON.stringify(afterReset), 'visible:', JSON.stringify({ x: Math.round(vReset.x), y: Math.round(vReset.y), right: Math.round(vReset.right), bottom: Math.round(vReset.bottom) }), 'workArea:', JSON.stringify(wa));
    check('reset position lands at desktop bottom', Math.abs(vReset.bottom - (wa.y + wa.height)) <= 1.5 && vReset.bottom <= wa.y + wa.height + 1,
      'visibleBottom=' + vReset.bottom.toFixed(1) + ' waBottom=' + (wa.y + wa.height));
    check('reset position lands at desktop right', Math.abs(vReset.right - (wa.x + wa.width - 12)) <= 1.5, 'visibleRight=' + vReset.right.toFixed(1) + ' expect=' + (wa.x + wa.width - 12));
    check('reset position reported bounds match actual', reset && reset.x === afterReset.x && reset.y === afterReset.y, JSON.stringify(reset));

    await pet.webContents.executeJavaScript('window.petAPI.dragPet(-160, -120); true;');
    await delay(220);
    const afterDrag = pet.getBounds();
    check('window drag moves pet position', afterDrag.x === afterReset.x - 160 && afterDrag.y === afterReset.y - 120,
      'dx=' + (afterDrag.x - afterReset.x) + ' dy=' + (afterDrag.y - afterReset.y));
    await pet.webContents.executeJavaScript('window.petAPI.endDragPet(); true;');
    await delay(220);

    // ---- 3b. 拖到左下角 / 顶部 / 右下角 / 左上角都能停住，不会弹回原位 ----
    const dragTo = async (dx, dy) => {
      await pet.webContents.executeJavaScript('window.petAPI.dragPet(' + dx + ',' + dy + '); window.petAPI.endDragPet(); true;');
      await delay(260);
      return visibleOf();
    };
    let v = await dragTo(-3000, 1500); // 左下角
    check('drag to bottom-left corner stays there', Math.abs(v.x - wa.x) <= 1.5 && Math.abs(v.bottom - (wa.y + wa.height)) <= 1.5,
      'visible=(' + v.x.toFixed(1) + ',' + v.bottom.toFixed(1) + ')');
    v = await dragTo(3000, -3000); // 右上角
    check('drag to top-right corner stays there', Math.abs(v.y - wa.y) <= 1.5 && Math.abs(v.right - (wa.x + wa.width)) <= 1.5,
      'visible top=' + v.y.toFixed(1) + ' right=' + v.right.toFixed(1));
    v = await dragTo(-3000, 0); // 左上角
    check('drag to top-left corner stays there', Math.abs(v.x - wa.x) <= 1.5 && Math.abs(v.y - wa.y) <= 1.5,
      'visible=(' + v.x.toFixed(1) + ',' + v.y.toFixed(1) + ')');
    v = await dragTo(3000, 3000); // 右下角
    check('drag to bottom-right corner stays there', Math.abs(v.right - (wa.x + wa.width)) <= 1.5 && Math.abs(v.bottom - (wa.y + wa.height)) <= 1.5,
      'visible right=' + v.right.toFixed(1) + ' bottom=' + v.bottom.toFixed(1));
    v = await dragTo(-80, -40); // 普通位置
    const placed = v;
    await delay(300);
    const persistedRaw = JSON.parse(fs.readFileSync(path.join(ctx.app.getPath('userData'), 'momo-desktop-state.json'), 'utf8'));
    check('dragged placement is persisted', persistedRaw.petBounds && Math.abs(persistedRaw.petBounds.x - v.win.x) <= 2 && Math.abs(persistedRaw.petBounds.y - v.win.y) <= 2,
      JSON.stringify(persistedRaw.petBounds) + ' vs ' + v.win.x + ',' + v.win.y);
    ctx.resetPetPosition();
    await delay(200);

    // ---- 4. 右键菜单 / 互动 / 聊天 ----
    await pet.webContents.executeJavaScript('window.__momoDemo.closeAll(); window.__momoDemo.openMenu(); true;');
    await delay(420);
    const menuSkin = await pet.webContents.executeJavaScript('({ wrapHidden: document.querySelector("#ctxSkinsWrap").hidden, chips: document.querySelectorAll("#ctxSkins .ctx-skin-chip").length, active: document.querySelector("#ctxSkins .ctx-skin-chip.is-on") ? document.querySelector("#ctxSkins .ctx-skin-chip.is-on").textContent : "" })');
    check('pet context menu exposes quick skin buttons', !!(menuSkin.wrapHidden === false && menuSkin.chips >= 2 && menuSkin.active), JSON.stringify(menuSkin));
    await capture(pet, path.join(out, 'electron-pet-menu.png'));

    await pet.webContents.executeJavaScript("window.__momoDemo.closeAll(); window.__momoDemo.action('pat'); true;");
    await delay(330);
    await capture(pet, path.join(out, 'electron-pet-pat.png'));

    await pet.webContents.executeJavaScript("window.__momoDemo.closeAll(); window.__momoDemo.openChat(); document.querySelector('#chatInput').value = '你在忙什么？'; document.querySelector('#chatForm').requestSubmit(); true;");
    await delay(1400);
    const chatReply = await pet.webContents.executeJavaScript("(function(){var m=document.querySelectorAll('#chatMsgs .msg-pet'); return m[m.length-1] ? m[m.length-1].textContent : '';})()");
    check('chat replies with real work status', /正在|完成|空闲|步骤|进度/.test(chatReply), chatReply.slice(0, 60));
    await capture(pet, path.join(out, 'electron-pet-chat.png'));

    // ---- 5. 内存占用（仅桌宠常驻，任务台未打开）----
    const memPetOnly = await pet.webContents.executeJavaScript('window.petAPI.getMemory()');
    console.log('[smoke] memory (pet only):', JSON.stringify(memPetOnly));
    check('pet-only memory is lean (< 260MB private)', memPetOnly.totalPrivateMb > 0 && memPetOnly.totalPrivateMb < 260,
      'private=' + memPetOnly.totalPrivateMb + 'MB workingSet=' + memPetOnly.totalMb + 'MB ' + JSON.stringify(memPetOnly.metrics));

    // ---- 6. 任务台窗口显示同一份实时状态 ----
    await pet.webContents.executeJavaScript('window.__momoDemo.closeAll(); window.__momoDemo.openTask({}); true;');
    await delay(2000);
    const task = ctx.getTaskWin();
    if (!task) throw new Error('task window did not open');
    if (task.webContents.isLoading()) {
      await new Promise((resolve) => task.webContents.once('did-finish-load', resolve));
      await delay(700);
    }
    const taskInfo = await task.webContents.executeJavaScript("({ title: document.querySelector('#heroTitle').textContent, source: document.querySelector('#heroSourceText').textContent, status: document.querySelector('.status-pill #heroStatusText').textContent, vw: window.innerWidth, vh: window.innerHeight, stepsOverflow: (function(){var e=document.querySelector('#stepsList'); return e ? e.scrollHeight - e.clientHeight : -1;})() })");
    console.log('[smoke] task window:', JSON.stringify(taskInfo));
    check('task window opens and mirrors live title', !!(taskInfo.title && realState && taskInfo.title === realState.title), taskInfo.title.slice(0, 40));
    check('task window labels real source', /Claude/.test(taskInfo.source), taskInfo.source);
    const skinBtn = await task.webContents.executeJavaScript('(function(){var b=document.querySelector("#btnCharacters"); if(!b) return null; var r=b.getBoundingClientRect(); return { display: getComputedStyle(b).display, text: b.textContent.trim(), w: Math.round(r.width) };})()');
    check('task titlebar shows visible skin button', !!(skinBtn && skinBtn.display !== 'none' && skinBtn.w > 20 && /换肤|角色/.test(skinBtn.text)), JSON.stringify(skinBtn));
    check('task window viewport fits without steps overflow', taskInfo.vw >= 980 && taskInfo.vh >= 640 && taskInfo.stepsOverflow <= 1, taskInfo.vw + 'x' + taskInfo.vh + ' overflow=' + taskInfo.stepsOverflow);
    await capture(task, path.join(out, 'electron-task.png'));

    // ---- 5b. 系统健康监控（CPU / 内存 / 温度 / 磁盘 / 健康评级）----
    await delay(900);
    const sys = await task.webContents.executeJavaScript('window.petAPI.getSystemState()');
    check('system monitor reports CPU/memory/disk/health', !!(sys && sys.cpu && sys.cpu.cores > 0 && typeof sys.cpu.pct === 'number' && Array.isArray(sys.cpu.perCore) && sys.cpu.perCore.length === sys.cpu.cores && sys.memory && sys.memory.totalGB > 0 && sys.memory.pct > 0 && sys.disk && sys.disk.available && sys.disk.pct > 0 && sys.health && sys.health.label),
      JSON.stringify(sys ? { cpu: sys.cpu.pct, cores: sys.cpu.cores, mem: sys.memory.pct, memGB: [sys.memory.usedGB, sys.memory.totalGB], disk: sys.disk.pct, diskGB: [sys.disk.freeGB, sys.disk.totalGB], health: sys.health } : null));
    check('temperature sensor handled gracefully', !!(sys && sys.temperature && (sys.temperature.available ? typeof sys.temperature.celsius === 'number' : sys.temperature.status === 'unavailable' && typeof sys.temperature.message === 'string' && sys.temperature.message.length > 0)),
      JSON.stringify(sys && sys.temperature ? { status: sys.temperature.status, celsius: sys.temperature.celsius, msg: sys.temperature.message } : null));
    const healthDom = await task.webContents.executeJavaScript('({ cpu: document.querySelector("#cpuPct").textContent, mem: document.querySelector("#memPct").textContent, memMeta: document.querySelector("#memMeta").textContent, temp: document.querySelector("#tempVal").textContent, disk: document.querySelector("#diskPct").textContent, health: document.querySelector("#healthText").textContent, cores: document.querySelectorAll("#coreBars .core-col").length, uptime: document.querySelector("#healthUptime").textContent })');
    check('task window health card renders live metrics', /^\d+%$/.test(healthDom.cpu) && /^\d+%$/.test(healthDom.mem) && /^\d+%$/.test(healthDom.disk) && healthDom.cores === sys.cpu.cores && healthDom.health.length > 0 && healthDom.uptime.indexOf('已运行') >= 0 && /GB/.test(healthDom.memMeta),
      JSON.stringify(healthDom));
    const sysHttp = await request(ctx.bridgePort, 'GET', '/system');
    check('HTTP /system exposes health state', sysHttp.status === 200 && sysHttp.body && sysHttp.body.health && sysHttp.body.memory && sysHttp.body.cpu, JSON.stringify(sysHttp.body ? { health: sysHttp.body.health, mem: sysHttp.body.memory && sysHttp.body.memory.pct } : null));

    // ---- 5c. 多 Agent 桥接会话 + 多会话面板 + 等待审批提醒 ----
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'doubao', sessionId: 'db-smoke', type: 'prompt.submitted', payload: { title: '豆包测试会话', project: '豆包', windowTitle: 'Doubao' } });
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'doubao', sessionId: 'db-smoke', type: 'tool.started', payload: { id: 'db-t1', name: 'WebSearch', input: { query: '桌面宠物' } } });
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'doubao', sessionId: 'db-smoke', type: 'tool.finished', payload: { id: 'db-t1' } });
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'doubao', sessionId: 'db-smoke', type: 'todo.updated', payload: { todos: [{ id: 1, content: '整理结果', status: 'completed' }, { id: 2, content: '输出回复', status: 'in_progress' }] } });
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'antigravity', sessionId: 'ag-smoke', type: 'prompt.submitted', payload: { title: 'Antigravity 测试会话', project: 'Antigravity' } });
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'workbuddy', sessionId: 'wb-smoke', type: 'prompt.submitted', payload: { title: 'WorkBuddy 桥接会话', project: 'WorkBuddy' } });
    await delay(500);
    const sessionsResp = await request(ctx.bridgePort, 'GET', '/sessions');
    const agentsInSessions = (sessionsResp.body && sessionsResp.body.sessions || []).map((x) => x.agentId);
    check('HTTP /event supports doubao/antigravity/workbuddy bridge sessions', ['claude', 'doubao', 'antigravity', 'workbuddy'].every((id) => agentsInSessions.indexOf(id) >= 0), agentsInSessions.join(','));
    const adaptersResp = await request(ctx.bridgePort, 'GET', '/adapters');
    const adapterIds = (adaptersResp.body && adaptersResp.body.adapters || []).map((a) => a.id);
    check('adapters info includes claude/codex/workbuddy/antigravity/doubao/bridge', ['claude', 'codex', 'workbuddy', 'antigravity', 'doubao', 'bridge'].every((id) => adapterIds.indexOf(id) >= 0), adapterIds.join(','));
    await delay(350);
    const taskSessionsDom = await task.webContents.executeJavaScript('({ count: document.querySelectorAll("[data-session-key]").length, text: document.querySelector("#taskList") ? document.querySelector("#taskList").textContent : "" })');
    check('task window multi-session panel lists multiple agents', taskSessionsDom.count >= 4 && /豆包/.test(taskSessionsDom.text) && /Antigravity/.test(taskSessionsDom.text) && /WorkBuddy/.test(taskSessionsDom.text),
      'cards=' + taskSessionsDom.count + ' text=' + String(taskSessionsDom.text).slice(0, 60).replace(/\s+/g, ' '));
    await capture(task, path.join(out, 'electron-task-sessions.png'));

    // 等待审批：通过 /event 给当前 Claude 会话注入审批请求（等同 hooks 事件）
    const claudeSid = realState && realState.sessionId;
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'claude', sessionId: claudeSid, type: 'approval.requested', payload: { id: 'smoke-ap-1', title: '允许执行命令 npm test', detail: 'npm test', tool: 'Bash' } });
    await delay(800);
    const appr = await pet.webContents.executeJavaScript('({ visible: !document.querySelector("#approvalBar").hidden, text: document.querySelector("#approvalText").textContent, stateStatus: window.__momoDemo.state().status, pending: (window.__momoDemo.state().pendingApprovals || []).length })');
    check('approval request shows pet alert bar + awaiting state', !!(appr.visible && /等你确认/.test(appr.text) && appr.stateStatus === 'awaiting_approval' && appr.pending >= 1), JSON.stringify(appr));
    await capture(pet, path.join(out, 'electron-pet-approval.png'));
    await request(ctx.bridgePort, 'POST', '/event', { agentId: 'claude', sessionId: claudeSid, type: 'approval.resolved', payload: {} });
    await delay(700);
    const appr2 = await pet.webContents.executeJavaScript('({ visible: !document.querySelector("#approvalBar").hidden, stateStatus: window.__momoDemo.state().status })');
    check('approval resolved clears alert bar and resumes', !appr2.visible && appr2.stateStatus !== 'awaiting_approval' && appr2.stateStatus !== 'awaiting_input', JSON.stringify(appr2));

    // ---- 5d. 角色与皮肤切换 ----
    const chars = await pet.webContents.executeJavaScript('window.petAPI.listCharacters()');
    check('character gallery lists builtin momo with skins', !!(Array.isArray(chars) && chars.some((c) => c.id === 'momo' && c.skins && c.skins.length >= 2)), JSON.stringify((chars || []).map((c) => c.id)));
    const nightRes = await pet.webContents.executeJavaScript("window.petAPI.applyCharacter('momo','night')");
    await delay(450);
    const nightPink = await pet.webContents.executeJavaScript('getComputedStyle(document.documentElement).getPropertyValue("--pink").trim()');
    check('switch skin updates pet theme + sprite payload', !!(nightRes && nightRes.ok && nightRes.payload.skinId === 'night' && nightPink === '#8b7dff'), 'pink=' + nightPink);
    await capture(pet, path.join(out, 'electron-pet-skin-night.png'));
    await task.webContents.executeJavaScript("document.querySelector('#btnCharacters').click(); true;");
    await delay(600);
    const charDom = await task.webContents.executeJavaScript('({ open: !document.querySelector("#charModal").hidden, cards: document.querySelectorAll(".char-card").length, skins: document.querySelectorAll(".char-skin-chip").length, text: document.querySelector("#charGrid").textContent.slice(0, 80) })');
    check('task window character gallery modal opens', !!(charDom.open && charDom.cards >= 1 && charDom.skins >= 2), JSON.stringify(charDom));
    await capture(task, path.join(out, 'electron-task-characters.png'));
    await task.webContents.executeJavaScript("document.querySelector('#charClose').click(); true;");
    const backRes = await pet.webContents.executeJavaScript("window.petAPI.applyCharacter('momo','default')");
    await delay(350);
    const backPink = await pet.webContents.executeJavaScript('getComputedStyle(document.documentElement).getPropertyValue("--pink").trim()');
    check('switch skin back restores default theme', !!(backRes && backRes.ok && backPink === '#ff88b8'), 'pink=' + backPink);

    // ---- 6. 本地桥接：health / state / 手动汇报 ----
    const health = await request(ctx.bridgePort, 'GET', '/health');
    console.log('[smoke] bridge health:', JSON.stringify(health.body));
    check('bridge health ok', health.status === 200 && health.body && health.body.ok === true, JSON.stringify(health.body).slice(0, 80));
    const posted = await request(ctx.bridgePort, 'POST', '/task', {
      title: '外部任务 · 周报数据核对', phase: '交叉验证', progress: 66, status: 'working'
    });
    console.log('[smoke] bridge post:', JSON.stringify(posted));
    await delay(800);
    const extState = await pet.webContents.executeJavaScript('window.__momoDemo.state()');
    console.log('[smoke] external state:', JSON.stringify({ title: extState.title, progress: extState.progress, phase: extState.phaseLabel, source: extState.source, status: extState.status }));
    check('manual bridge report shows on pet', extState.source === 'external' && Math.round(extState.progress) === 66 && extState.phaseLabel === '交叉验证', extState.source + ' ' + extState.progress + '%');
    await capture(pet, path.join(out, 'electron-pet-external.png'));
    await capture(task, path.join(out, 'electron-task-external.png'));
    await request(ctx.bridgePort, 'POST', '/task', { status: 'idle' });
    await delay(600);

    // ---- 8. 内存占用（含任务台窗口，仅记录）----
    const memWithTask = await pet.webContents.executeJavaScript('window.petAPI.getMemory()');
    console.log('[smoke] memory (with task window):', JSON.stringify(memWithTask));

    // 恢复演示：等待下一次真实状态推送即可
    const failedChecks = results.filter((r) => !r.ok);
    console.log('\n--- SMOKE RESULT ---');
    console.log(results.length + ' checks, ' + failedChecks.length + ' failed');
    if (failedChecks.length) throw new Error('smoke assertions failed');
    console.log('[smoke] OK');
  } catch (err) {
    failed = true;
    console.error('[smoke] FAILED:', err && err.stack ? err.stack : err);
  } finally {
    if (failed) ctx.app.exitCode = 1;
    setTimeout(() => ctx.app.quit(), 250);
  }
}

module.exports = { run };
