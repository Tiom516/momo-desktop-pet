/* 多语言词典完整性与 i18n 工具单元测试 */
'use strict';

const LOCALES = require('../src/shared/locales.js');
const I18n = require('../src/shared/i18n.js');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

const zh = LOCALES['zh-CN'] || {};
const en = LOCALES['en-US'] || {};
const zhKeys = Object.keys(zh).sort();
const enKeys = Object.keys(en).sort();

check('zh-CN and en-US dictionaries exist', zhKeys.length > 0 && enKeys.length > 0, zhKeys.length + ' / ' + enKeys.length);
const missingInEn = zhKeys.filter((k) => !(k in en));
const missingInZh = enKeys.filter((k) => !(k in zh));
check('all zh-CN keys exist in en-US', missingInEn.length === 0, missingInEn.join(', '));
check('all en-US keys exist in zh-CN', missingInZh.length === 0, missingInZh.join(', '));

const emptyZh = zhKeys.filter((k) => !String(zh[k] || '').trim());
const emptyEn = enKeys.filter((k) => !String(en[k] || '').trim());
check('no empty translations', emptyZh.length === 0 && emptyEn.length === 0, emptyZh.concat(emptyEn).join(', '));

const placeholderMismatch = [];
function placeholders(str) {
  const m = String(str || '').match(/\{\w+\}/g) || [];
  return m.sort().join(',');
}
for (const k of zhKeys) {
  if (k in en && placeholders(zh[k]) !== placeholders(en[k])) placeholderMismatch.push(k);
}
check('placeholders match between locales', placeholderMismatch.length === 0, placeholderMismatch.join(', '));

const zi = I18n.create('zh-CN', 'en-US');
check('explicit zh-CN locale wins over system locale', zi.locale === 'zh-CN' && zi.t('common.next') === '下一步');
const enObj = I18n.create('en-US', 'zh-CN');
check('explicit en-US locale translates', enObj.locale === 'en-US' && enObj.t('common.next') === 'Next');
const autoZh = I18n.create('auto', 'zh-CN');
const autoEn = I18n.create('auto', 'en-US');
check('auto resolves from system locale', autoZh.locale === 'zh-CN' && autoEn.locale === 'en-US', autoZh.locale + ' / ' + autoEn.locale);
check('interpolation replaces variables', zi.t('settings.about.available', { version: '9.9.9' }).indexOf('9.9.9') >= 0 && zi.t('settings.about.available', { version: '9.9.9' }).indexOf('{version}') < 0);
check('unknown key falls back to key itself', zi.t('no.such.key') === 'no.such.key');

console.log('\n--- RESULT ---');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
