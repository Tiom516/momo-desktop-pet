/*
 * MOMO 桌宠 · 模型费用估算
 * 价格表为本地配置文件（默认 <userData>/model-pricing.json），单位：元 / 百万 tokens。
 * 未配置对应模型单价时，明确返回 estimated:null，不伪造费用。
 */
'use strict';

const fs = require('fs');

const DEFAULT_PRICING = { currency: 'CNY', models: {} };

function loadPricing(pricingPath) {
  if (!pricingPath) return DEFAULT_PRICING;
  try {
    const raw = JSON.parse(fs.readFileSync(pricingPath, 'utf8'));
    if (!raw || typeof raw !== 'object') return DEFAULT_PRICING;
    const models = raw.models && typeof raw.models === 'object' ? raw.models : {};
    return { currency: raw.currency || 'CNY', models: models, source: pricingPath };
  } catch (e) {
    return DEFAULT_PRICING;
  }
}

function estimateCost(tokens, model, pricing) {
  const currency = (pricing && pricing.currency) || 'CNY';
  if (!tokens) return { estimated: null, currency: currency, reason: '暂无 Token 数据' };
  if (!model) return { estimated: null, currency: currency, reason: '未知模型' };
  if (!pricing || !pricing.models) return { estimated: null, currency: currency, reason: '未配置模型单价' };
  const rates = pricing.models[model] ||
    pricing.models[String(model).toLowerCase()] ||
    null;
  if (!rates || (typeof rates.input !== 'number' && typeof rates.output !== 'number')) {
    return { estimated: null, currency: currency, reason: '未配置模型单价' };
  }
  const inputRate = Number(rates.input) || 0;
  const outputRate = Number(rates.output) || 0;
  const cacheReadRate = typeof rates.cacheRead === 'number' ? rates.cacheRead : inputRate;
  const cacheWriteRate = typeof rates.cacheWrite === 'number' ? rates.cacheWrite : inputRate;
  const input = Number(tokens.inputTotal) || 0;
  const cacheRead = Number(tokens.cacheReadTotal) || 0;
  const cacheWrite = Number(tokens.cacheWriteTotal) || 0;
  const output = Number(tokens.outputTotal) || 0;
  const estimated = (input * inputRate + cacheRead * cacheReadRate + cacheWrite * cacheWriteRate + output * outputRate) / 1000000;
  return {
    estimated: Math.round(estimated * 10000) / 10000,
    currency: currency,
    pricingSource: pricing.source ? 'model-pricing.json' : 'local',
    breakdown: {
      input: Math.round((input * inputRate / 1000000) * 10000) / 10000,
      cacheRead: Math.round((cacheRead * cacheReadRate / 1000000) * 10000) / 10000,
      cacheWrite: Math.round((cacheWrite * cacheWriteRate / 1000000) * 10000) / 10000,
      output: Math.round((output * outputRate / 1000000) * 10000) / 10000
    }
  };
}

module.exports = { DEFAULT_PRICING, loadPricing, estimateCost };
