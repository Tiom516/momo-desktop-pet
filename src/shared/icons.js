/*
 * MOMO 桌宠 · 统一图标库
 * 线性图标采用圆角 1.9px 描边，保持软萌、干净的视觉语言。
 */
(function (root) {
  const ICONS = {
    hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
    candy: '<path d="m9.5 7.5-2 2a4.95 4.95 0 1 0 7 7l2-2a4.95 4.95 0 1 0-7-7Z"/><path d="M14 6.5v10"/><path d="M10 7.5v10"/><path d="m16 7 1-5 1.5 3L21 4l-2 5"/><path d="m8 17-1 5-1.5-3L3 20l2-5"/>',
    chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeX: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
    power: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" x2="12" y1="2" y2="12"/>',
    arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
    arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    square: '<rect width="13" height="13" x="5.5" y="5.5" rx="2.5"/>',
    restore: '<rect x="8" y="8" width="11" height="11" rx="2.2"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H16"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1.4" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1.4" fill="currentColor" stroke="none"/>',
    play: '<path d="M7 4.6a1 1 0 0 1 1.52-.85l11 7.4a1 1 0 0 1 0 1.7l-11 7.4A1 1 0 0 1 7 19.4Z" fill="currentColor" stroke="none"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    checkCircle: '<circle cx="12" cy="12" r="9.2"/><path d="m8.2 12.4 2.6 2.6 5-5.4"/>',
    circle: '<circle cx="12" cy="12" r="9"/>',
    rotate: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    clock: '<circle cx="12" cy="12" r="9.2"/><polyline points="12 7 12 12 15.5 14"/>',
    star: '<path d="M12 3.1l2.65 5.37 5.93.86-4.29 4.18 1.01 5.9L12 16.62l-5.3 2.79 1.01-5.9L3.42 9.33l5.93-.86L12 3.1Z"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/>',
    cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
    drop: '<path d="M12 3.2c3.4 4.3 6.8 8.2 6.8 12.2a6.8 6.8 0 0 1-13.6 0c0-4 3.4-7.9 6.8-12.2Z"/>',
    orb: '<circle cx="12" cy="12" r="7"/><path d="M9.4 9.6a3.4 3.4 0 0 1 2.6-1.5" fill="none" stroke="#fff" stroke-width="1.6" opacity="0.85"/>',
    flame: '<path d="M12 2.6c2.9 3.6 5.9 6.4 5.9 10.5a5.9 5.9 0 0 1-11.8 0c0-1.8.8-3.4 1.9-5 .3 1.5 1.1 2.4 2 3 .1-3.2.7-6 2-8.5Z"/>',
    paw: '<ellipse cx="12" cy="15.4" rx="4.5" ry="3.7"/><circle cx="5.7" cy="10.8" r="2"/><circle cx="9.5" cy="7.2" r="2.1"/><circle cx="14.5" cy="7.2" r="2.1"/><circle cx="18.3" cy="10.8" r="2"/>',
    petal: '<path d="M12 2.8c3.9 2.2 6.4 5.9 6.4 9.6a6.2 6.2 0 0 1-3.4 5.6c.6-2.2-.2-4.4-3-6.7-2.8 2.3-3.6 4.5-3 6.7A6.2 6.2 0 0 1 5.6 12.4c0-3.7 2.5-7.4 6.4-9.6Z"/>',
    plane: '<path d="M21.5 3.2 2.8 10.4l6.1 2.4 2.3 6.2 3-4.9 5.6 1.9 1.7-12.8Z"/>',
    yarn: '<circle cx="12" cy="12" r="8.2"/><path d="M5.2 9.2c4.6 1.8 9.2 1.5 13.4-1.2M5.6 14.8c4-2.6 8.6-2.4 12.8.4M9 4.4c1.8 5.2 5 8.7 9.8 11"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    resize: '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="M9 21H3v-6"/><path d="m3 21 7-7"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    smile: '<circle cx="12" cy="12" r="9.2"/><path d="M8.2 14.2a4.4 4.4 0 0 0 7.6 0"/><path d="M9 9.6h.01"/><path d="M15 9.6h.01"/>',
    code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/><path d="M9 7h7"/><path d="M9 11h5"/>',
    fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    coffee: '<path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4Z"/><line x1="6" x2="6" y1="2" y2="4"/><line x1="10" x2="10" y1="2" y2="4"/><line x1="14" x2="14" y1="2" y2="4"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'
  };

  const FILLED = new Set(['heart', 'star', 'cloud', 'play', 'pause', 'sparkles', 'drop', 'orb', 'flame', 'paw', 'petal', 'plane']);

  function icon(name, cls) {
    const body = ICONS[name] || ICONS.sparkles;
    const filled = FILLED.has(name);
    return `<svg class="ic${cls ? ' ' + cls : ''}${filled ? ' ic--filled' : ''}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function particleShape(name) {
    if (name === 'zzz') return '<span class="zzz-glyph">Z</span>';
    const map = { heart: 'heart', star: 'star', sparkle: 'sparkles', note: 'music', q: 'chat', candy: 'candy', pop: 'sparkles',
      cloud: 'cloud', drop: 'drop', orb: 'orb', flame: 'flame', paw: 'paw', petal: 'petal', plane: 'plane', yarn: 'yarn' };
    return icon(map[name] || 'sparkles');
  }

  root.MomoIcons = { ICONS, icon, particleShape };
})(window);
