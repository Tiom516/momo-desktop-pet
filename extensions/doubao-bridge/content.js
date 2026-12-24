/*
 * 豆包网页端 → MOMO 桌宠桥接（最佳努力适配，豆包页面改版时按需调整选择器）
 * 通过通用 DOM 启发式检测：发送提问 / 正在生成 / 回复完成 / 等待输入
 */
(function () {
  'use strict';
  var BRIDGE = 'http://127.0.0.1:47321/event';
  var AGENT = 'doubao';
  var sessionId = 'doubao-' + (location.pathname.match(/chat\/(\d+)/) ? location.pathname.match(/chat\/(\d+)/)[1] : 'web');
  var busy = false;
  var lastChange = 0;
  var lastReply = '';
  var replySentAt = 0;
  var lastPrompt = '';
  var idleTimer = null;
  var typingTimer = null;

  function send(type, payload) {
    try {
      fetch(BRIDGE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: AGENT, sessionId: sessionId, type: type, ts: Date.now(),
          payload: payload || {}
        })
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function eventData(payload) {
    return { title: lastPrompt || '豆包对话', project: '豆包', windowTitle: document.title || '豆包', detail: payload || '' };
  }

  function findInput() {
    var list = document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]');
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].offsetParent !== null) return list[i];
    }
    return null;
  }
  function inputText(node) {
    if (!node) return '';
    return String(node.value || node.innerText || node.textContent || '').trim();
  }
  function latestReplyText() {
    var nodes = document.querySelectorAll('[data-testid*="message"], [class*="message-content"], [class*="markdown"], [class*="chat-content"]');
    if (nodes.length) return String(nodes[nodes.length - 1].innerText || '').trim();
    return '';
  }

  function onPromptSubmit() {
    var input = findInput();
    var text = inputText(input);
    if (!text) return;
    lastPrompt = text.slice(0, 60);
    busy = true;
    lastChange = Date.now();
    send('prompt.submitted', eventData(lastPrompt));
    scheduleIdle();
  }

  function scheduleIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      if (!busy) return;
      busy = false;
      var summary = (latestReplyText() || lastReply || '').slice(0, 80);
      send('turn.finished', { summary: summary, title: lastPrompt, project: '豆包', windowTitle: document.title || '豆包' });
    }, 2600);
  }

  function onDomActivity() {
    if (!busy) return;
    lastChange = Date.now();
    var reply = latestReplyText();
    if (reply && reply !== lastReply) {
      lastReply = reply;
      if (Date.now() - replySentAt > 900) {
        replySentAt = Date.now();
        send('agent.replying', { text: reply.slice(0, 80), title: lastPrompt, project: '豆包', windowTitle: document.title || '豆包' });
      }
    }
    scheduleIdle();
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    var input = findInput();
    if (input && (e.target === input || (input.contains && input.contains(e.target)))) {
      setTimeout(onPromptSubmit, 60);
    }
  }, true);

  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest && e.target.closest('button, [role="button"]');
    if (!btn) return;
    var label = (btn.getAttribute('aria-label') || btn.innerText || btn.title || '').trim();
    if (/发送|send/i.test(label)) setTimeout(onPromptSubmit, 60);
  }, true);

  var observer = new MutationObserver(function () {
    if (typingTimer) return;
    typingTimer = setTimeout(function () { typingTimer = null; onDomActivity(); }, 180);
  });
  try { observer.observe(document.body, { childList: true, subtree: true, characterData: true }); } catch (e) {}

  // 周期性兜底：若页面正在持续变化但未触发发送（例如继续生成），保持工作态并延时完成
  setInterval(function () {
    if (busy) {
      var reply = latestReplyText();
      if (reply !== lastReply) onDomActivity();
    }
  }, 1200);

  send('session.started', { title: '豆包对话', project: '豆包', windowTitle: document.title || '豆包' });
})();
