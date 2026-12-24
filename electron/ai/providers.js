/*
 * MOMO 桌宠 · AI Provider 适配
 * 支持 OpenAI 兼容协议（OpenAI / DeepSeek / 通义 / Kimi / OpenRouter / Ollama / LM Studio）
 * 与 Anthropic Messages API；统一返回 { text, usage, model }，可选流式 onDelta。
 */
'use strict';

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => (typeof b === 'string' ? b : (b && (b.text || b.content)) || '')).join('');
  }
  return '';
}

async function readError(res) {
  let txt = '';
  try { txt = await res.text(); } catch (e) { txt = ''; }
  let msg = txt.slice(0, 300);
  try {
    const j = JSON.parse(txt);
    if (j && j.error && j.error.message) msg = String(j.error.message);
    else if (j && j.message) msg = String(j.message);
  } catch (e) { /* keep text */ }
  return 'HTTP ' + res.status + (msg ? '：' + msg : '');
}

async function consumeSSE(res, onData) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  while (true) {
    const r = await reader.read();
    if (r.done) break;
    buf += decoder.decode(r.value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (!line) continue;
      if (line.indexOf('data:') === 0) {
        const data = line.slice(5).trim();
        if (data && data !== '[DONE]') {
          try { onData(JSON.parse(data)); } catch (e) { /* ignore */ }
        }
      }
    }
  }
}

async function callOpenAI(cfg, req) {
  const base = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('未填写 Base URL');
  if (!cfg.model) throw new Error('未填写模型名称');
  const url = /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
  const messages = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of (req.messages || [])) {
    if (m && m.role && typeof m.content === 'string') messages.push({ role: m.role, content: m.content });
  }
  const body = {
    model: cfg.model,
    messages: messages,
    temperature: typeof req.temperature === 'number' ? req.temperature : 0.4,
    max_tokens: Math.max(16, Number(req.maxTokens) || 800),
    stream: !!req.onDelta
  };
  if (req.responseFormat === 'json') body.response_format = { type: 'json_object' };
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const res = await fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: req.signal });
  if (!res.ok) {
    const err = new Error(await readError(res));
    err.status = res.status;
    throw err;
  }
  let text = '';
  let usage = { promptTokens: 0, completionTokens: 0 };
  let responseModel = '';
  if (req.onDelta) {
    await consumeSSE(res, (ev) => {
      if (ev.model && typeof ev.model === 'string') responseModel = ev.model;
      if (ev.usage) {
        usage.promptTokens = Number(ev.usage.prompt_tokens) || usage.promptTokens;
        usage.completionTokens = Number(ev.usage.completion_tokens) || usage.completionTokens;
      }
      const ch = ev.choices && ev.choices[0];
      if (ch && ch.model && typeof ch.model === 'string') responseModel = ch.model;
      const delta = ch && ch.delta;
      if (delta) {
        const piece = typeof delta.content === 'string' ? delta.content : textOfContent(delta.content);
        if (piece) { text += piece; try { req.onDelta(piece); } catch (e) { /* ignore */ } }
      }
    });
  } else {
    const data = await res.json();
    if (data.model && typeof data.model === 'string') responseModel = data.model;
    const ch = data.choices && data.choices[0];
    text = ch && ch.message ? textOfContent(ch.message.content) : '';
    if (data.usage) {
      usage.promptTokens = Number(data.usage.prompt_tokens) || 0;
      usage.completionTokens = Number(data.usage.completion_tokens) || 0;
    }
  }
  return { text: text, usage: usage, model: responseModel || cfg.model };
}

async function callAnthropic(cfg, req) {
  let base = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) base = 'https://api.anthropic.com';
  const url = /\/v1\/messages$/i.test(base) ? base : (/\/v1$/i.test(base) ? base + '/messages' : base + '/v1/messages');
  if (!cfg.model) throw new Error('未填写模型名称');
  const messages = [];
  for (const m of (req.messages || [])) {
    if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
      messages.push({ role: m.role, content: m.content });
    }
  }
  if (!messages.length) messages.push({ role: 'user', content: '你好' });
  if (messages[0].role !== 'user') messages.unshift({ role: 'user', content: '你好' });
  const body = {
    model: cfg.model,
    max_tokens: Math.max(16, Number(req.maxTokens) || 800),
    temperature: typeof req.temperature === 'number' ? req.temperature : 0.4,
    messages: messages,
    stream: !!req.onDelta
  };
  if (req.system) body.system = req.system;
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': cfg.apiKey || '',
    'anthropic-version': '2023-06-01'
  };
  const res = await fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: req.signal });
  if (!res.ok) {
    const err = new Error(await readError(res));
    err.status = res.status;
    throw err;
  }
  let text = '';
  let usage = { promptTokens: 0, completionTokens: 0 };
  let responseModel = '';
  if (req.onDelta) {
    await consumeSSE(res, (ev) => {
      if (ev.type === 'message_start' && ev.message) {
        if (ev.message.model && typeof ev.message.model === 'string') responseModel = ev.message.model;
        if (ev.message.usage) usage.promptTokens = Number(ev.message.usage.input_tokens) || 0;
      } else if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta.text === 'string') {
        text += ev.delta.text;
        try { req.onDelta(ev.delta.text); } catch (e) { /* ignore */ }
      } else if (ev.type === 'message_delta' && ev.usage) {
        usage.completionTokens = Number(ev.usage.output_tokens) || usage.completionTokens;
      }
    });
  } else {
    const data = await res.json();
    if (data.model && typeof data.model === 'string') responseModel = data.model;
    text = Array.isArray(data.content) ? data.content.map((b) => (b && b.text) || '').join('') : '';
    if (data.usage) {
      usage.promptTokens = Number(data.usage.input_tokens) || 0;
      usage.completionTokens = Number(data.usage.output_tokens) || 0;
    }
  }
  return { text: text, usage: usage, model: responseModel || cfg.model };
}

async function callChat(cfg, req) {
  if (!cfg) throw new Error('缺少 AI 配置');
  if (cfg.provider === 'anthropic') return callAnthropic(cfg, req || {});
  return callOpenAI(cfg, req || {});
}

module.exports = { callChat, callOpenAI, callAnthropic };
