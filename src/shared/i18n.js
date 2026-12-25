/* MOMO 桌宠 · 轻量多语言工具（浏览器与主进程共用，零依赖） */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MomoI18n = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  var LOCALES = (typeof module === 'object' && module.exports) ? require('./locales.js') : (typeof window !== 'undefined' ? window.MomoLocales : null);
  var SUPPORTED = ['zh-CN', 'en-US'];
  var DEFAULT = 'zh-CN';

  function resolveLocale(locale, systemLocale) {
    if (locale === 'zh-CN' || locale === 'en-US') return locale;
    var sys = String(systemLocale || '').toLowerCase();
    if (sys.indexOf('zh') === 0) return 'zh-CN';
    if (sys) return 'en-US';
    return DEFAULT;
  }

  function createI18n(locale, systemLocale) {
    var current = resolveLocale(locale || 'auto', systemLocale);
    function lookup(dict, key) {
      return dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : null;
    }
    return {
      locale: current,
      t: function (key, vars) {
        var text = lookup(LOCALES[current], key);
        if (text == null) text = lookup(LOCALES[DEFAULT], key);
        if (text == null) text = key;
        if (vars && typeof vars === 'object') {
          text = String(text).replace(/\{(\w+)\}/g, function (m, k) {
            return vars[k] != null ? String(vars[k]) : m;
          });
        }
        return text;
      },
      applyDom: function (rootEl) {
        var el = rootEl || (typeof document !== 'undefined' ? document : null);
        if (!el || !el.querySelectorAll) return;
        var self = this;
        el.querySelectorAll('[data-i18n]').forEach(function (n) { n.textContent = self.t(n.getAttribute('data-i18n')); });
        el.querySelectorAll('[data-i18n-html]').forEach(function (n) { n.innerHTML = self.t(n.getAttribute('data-i18n-html')); });
        el.querySelectorAll('[data-i18n-placeholder]').forEach(function (n) { n.setAttribute('placeholder', self.t(n.getAttribute('data-i18n-placeholder'))); });
        el.querySelectorAll('[data-i18n-title]').forEach(function (n) { n.setAttribute('title', self.t(n.getAttribute('data-i18n-title'))); });
        el.querySelectorAll('[data-i18n-aria]').forEach(function (n) { n.setAttribute('aria-label', self.t(n.getAttribute('data-i18n-aria'))); });
      }
    };
  }

  return { LOCALES: LOCALES, SUPPORTED: SUPPORTED, DEFAULT: DEFAULT, resolveLocale: resolveLocale, create: createI18n };
});
