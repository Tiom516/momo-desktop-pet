/*
 * MOMO 桌宠 · 角色与皮肤管理器
 * - 内置角色包位于 app/characters/<id>/manifest.json（只读）
 * - 用户自定义角色位于 <userData>/characters/<id>/
 * - 角色包为声明式 JSON，不含可执行脚本；切换角色/皮肤无需重启
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const RIG_MOTIONS = new Set(['auraFloat', 'cloudDrift', 'sparkleTwinkle', 'ringPulse', 'tailSway', 'wingFlap', 'earTwitch', 'maneFlow', 'hairSway', 'bellSwing', 'heartBeat']);
const RIG_SHAPES = new Set(['aura', 'ring', 'cloud', 'sparkle', 'flame', 'halo']);
const BASE_MOTION_NAMES = new Set(['bouncyIdle', 'bouncyWork', 'floatIdle', 'floatWork', 'floatSleep']);
const ACTION_NAMES = new Set(['float', 'roar', 'trot', 'roll', 'stretch', 'twirl', 'heart', 'skate', 'purr', 'highfive',
  'jump', 'pat', 'tilt', 'shy', 'cheer', 'wiggle', 'dance', 'eat', 'nod', 'wake', 'celebrate', 'oops']);

function num(v, def) { const n = Number(v); return isFinite(n) ? n : def; }
function clampNum(v, a, b, def) { const n = num(v, def); return Math.max(a, Math.min(b, n)); }
function cleanId(v, def) { const s = cleanText(v, 24).replace(/[^a-zA-Z0-9_-]/g, ''); return s || def; }
function cleanColor(v) { return (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v.trim())) ? v.trim() : null; }


function safeStat(p) { try { return fs.statSync(p); } catch (e) { return null; } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
function cleanText(s, n) { s = String(s == null ? '' : s).trim(); return s.length > n ? s.slice(0, n) : s; }
function deepMerge(a, b) {
  if (!b || typeof b !== 'object') return a;
  const out = Object.assign({}, a || {});
  for (const k of Object.keys(b)) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) {
      out[k] = deepMerge(a[k], b[k]);
    } else {
      out[k] = b[k];
    }
  }
  return out;
}

function defaultTheme() {
  return {
    pink: '#ff88b8', pinkDeep: '#f0679e', sky: '#73b4ff', skyDeep: '#4b8fe6',
    lilac: '#b7a4ff', navy: '#1e294d', navy2: '#283563', navy3: '#35457b',
    ring: ['#ff8fbd', '#b8a4ff', '#6fb8ff'],
    pillFrom: '#232f58', pillTo: '#17203f'
  };
}

function defaultLines(name) {
  const n = cleanText(name || '新朋友', 12);
  return {
    greeting: ['嗨，我是 ' + n + '！今天也一起加油呀～'],
    workingAmbient: ['我在认真推进任务哦～', '进度在慢慢往前走啦。'],
    done: ['任务完成啦！快去看成果～'],
    pat: ['嘿嘿，被你摸到头啦～', '好舒服呀～'],
    feed: ['谢谢投喂！能量满满～'],
    dance: ['看我跳一支舞！♪'],
    cheer: ['你超棒的！我陪着你～'],
    sleep: ['那我眯一小会儿…有事就戳戳我'],
    wake: ['我醒啦！现在满血复活～'],
    drag: ['呼…换个位置继续陪你！']
  };
}

function pngSize(buf) {
  if (buf.length < 24) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return null;
}
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}
function imageSize(buf) {
  return pngSize(buf) || jpegSize(buf) || { width: 600, height: 800 };
}

class CharacterManager {
  constructor(opts) {
    opts = opts || {};
    this.builtinDir = opts.builtinDir || path.join(__dirname, '..', '..', 'characters');
    this.userDataDir = opts.userDataDir;
    this.userDir = path.join(this.userDataDir, 'characters');
    this.statePath = path.join(this.userDataDir, 'active-character.json');
    this.activeState = this.loadState();
    this._dataUrlCache = new Map();
  }

  loadState() {
    const raw = readJson(this.statePath);
    if (raw && typeof raw === 'object' && raw.characterId) {
      return { characterId: String(raw.characterId), skinId: String(raw.skinId || 'default') };
    }
    return { characterId: 'momo', skinId: 'default' };
  }

  saveState() {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.activeState), 'utf8');
    } catch (e) { /* ignore */ }
  }

  listPackDirs() {
    const out = [];
    const scanDir = (dir, builtin) => {
      if (!safeStat(dir)) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const packDir = path.join(dir, ent.name);
        const manifest = readJson(path.join(packDir, 'manifest.json'));
        if (!manifest || typeof manifest !== 'object') continue;
        const id = String(manifest.id || ent.name);
        // 用户目录与内置同 id 时：用户目录优先
        const existingIdx = out.findIndex((x) => x.id === id);
        const item = { id, manifest, packDir, builtin };
        if (existingIdx >= 0) { if (!builtin) out[existingIdx] = item; }
        else out.push(item);
      }
    };
    scanDir(this.userDir, false);
    scanDir(this.builtinDir, true);
    return out;
  }

  findPack(id) {
    const packs = this.listPackDirs();
    return packs.find((p) => p.id === id) || null;
  }

  resolveInside(packDir, rel) {
    if (!rel || typeof rel !== 'string') return null;
    const full = path.resolve(packDir, rel);
    const root = path.resolve(packDir) + path.sep;
    if (!full.startsWith(root)) return null;
    return full;
  }

  fileToDataUrl(packDir, rel) {
    const full = this.resolveInside(packDir, rel);
    if (!full) return null;
    const st = safeStat(full);
    if (!st || !st.isFile() || st.size > MAX_IMAGE_BYTES) return null;
    const ext = path.extname(full).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const cacheKey = full + ':' + st.mtimeMs + ':' + st.size;
    const hit = this._dataUrlCache.get(cacheKey);
    if (hit) return hit;
    try {
      const buf = fs.readFileSync(full);
      const url = 'data:' + mime + ';base64,' + buf.toString('base64');
      if (this._dataUrlCache.size > 40) this._dataUrlCache.clear();
      this._dataUrlCache.set(cacheKey, url);
      return url;
    } catch (e) { return null; }
  }

  resolveVariant(pack, skinId) {
    const manifest = pack.manifest;
    const skins = Array.isArray(manifest.skins) && manifest.skins.length ? manifest.skins.map((s) => ({ id: String(s.id || 'default'), name: String(s.name || s.id || '默认'), file: s.file || null })) : [{ id: 'default', name: '默认', file: null }];
    let skinMeta = skins.find((s) => s.id === skinId) || skins[0];
    let override = {};
    if (skinMeta && skinMeta.file) {
      const full = this.resolveInside(pack.packDir, skinMeta.file);
      const json = full ? readJson(full) : null;
      if (json && typeof json === 'object') override = json.overrides || json;
    }
    const sprite = deepMerge(manifest.sprite || {}, override.sprite || {});
    const theme = deepMerge(defaultTheme(), deepMerge(manifest.theme || {}, override.theme || {}));
    const lines = deepMerge({}, deepMerge(manifest.lines || {}, override.lines || {}));
    const facePatches = override.facePatches !== undefined ? override.facePatches : (manifest.facePatches || {});
    const rig = deepMerge(manifest.rig || {}, override.rig || {});
    const motions = deepMerge(manifest.motions || {}, override.motions || {});
    const particles = deepMerge(manifest.particles || { palette: ['#ff7fae', '#b49bff', '#69b1ff'], enabled: true }, override.particles || {});
    return {
      skin: skinMeta,
      skins: skins,
      sprite,
      theme,
      lines,
      facePatches,
      rig: rig && Array.isArray(rig.layers) && rig.layers.length ? rig : null,
      motions: motions && typeof motions === 'object' ? motions : {},
      particles: particles,
      skinFilter: override.spriteFilter || manifest.spriteFilter || '',
      description: override.description || manifest.description || '',
      displayName: override.name || manifest.name || pack.id
    };
  }

  // 分层微动（rig.layers）校验与图片读取：只接受白名单形状/微动名，文件必须位于角色包内
  buildRig(packDir, rawRig) {
    const src = rawRig && Array.isArray(rawRig.layers) ? rawRig.layers.slice(0, 10) : [];
    const layers = [];
    for (const L of src) {
      if (!L || typeof L !== 'object') continue;
      const id = cleanId(L.id, 'layer' + layers.length);
      const layer = {
        id: id,
        x: clampNum(L.x, -440, 440, 0),
        y: clampNum(L.y, -340, 680, 0),
        w: clampNum(L.w, 4, 880, 100),
        h: clampNum(L.h, 4, 1360, 100),
        z: L.z === 'back' ? 'back' : 'front',
        motion: RIG_MOTIONS.has(L.motion) ? L.motion : null,
        duration: clampNum(L.duration, 0.4, 20, 3),
        delay: clampNum(L.delay, 0, 10, 0),
        opacity: clampNum(L.opacity, 0, 1, 1),
        color: cleanColor(L.color),
        color2: cleanColor(L.color2),
        origin: Array.isArray(L.origin) ? [clampNum(L.origin[0], 0, 1, 0.5), clampNum(L.origin[1], 0, 1, 0.5)] : null
      };
      if (L.file && typeof L.file === 'string') {
        const url = this.fileToDataUrl(packDir, L.file);
        if (url) { layer.file = L.file; layer.dataUrl = url; layer.shape = null; }
      }
      if (!layer.dataUrl) {
        if (!RIG_SHAPES.has(L.shape)) continue;
        layer.shape = L.shape;
      }
      layers.push(layer);
    }
    return { layers: layers };
  }

  // 角色动作映射：base 基础循环（idle/working/paused/sleep）与 actions 别名
  sanitizeMotions(raw) {
    const out = { base: {}, actions: {} };
    if (!raw || typeof raw !== 'object') return out;
    const base = raw.base && typeof raw.base === 'object' ? raw.base : {};
    for (const k of ['idle', 'working', 'paused', 'sleep']) {
      if (typeof base[k] === 'string' && BASE_MOTION_NAMES.has(base[k])) out.base[k] = base[k];
    }
    const actions = raw.actions && typeof raw.actions === 'object' ? raw.actions : {};
    for (const k of Object.keys(actions)) {
      if (typeof actions[k] === 'string' && ACTION_NAMES.has(actions[k])) out.actions[k] = actions[k];
    }
    return out;
  }

  buildPayload(pack, requestedSkinId) {
    const manifest = pack.manifest;
    const v = this.resolveVariant(pack, requestedSkinId);
    const spriteRel = v.sprite.file || 'sprites/character.png';
    let spriteDataUrl = this.fileToDataUrl(pack.packDir, spriteRel);
    if (!spriteDataUrl) spriteDataUrl = this.fileToDataUrl(pack.packDir, manifest.sprite && manifest.sprite.file) || null;
    const avatarRel = manifest.avatar && manifest.avatar.file ? manifest.avatar.file : (manifest.avatar === false ? null : spriteRel);
    const avatarDataUrl = (avatarRel && this.fileToDataUrl(pack.packDir, avatarRel)) || spriteDataUrl;
    const hit = manifest.interaction && manifest.interaction.hitArea ? manifest.interaction.hitArea : null;
    const dragAnchor = manifest.interaction && Array.isArray(manifest.interaction.dragAnchor) ? manifest.interaction.dragAnchor : [0.5, 0.94];
    const patches = v.facePatches && typeof v.facePatches === 'object' ? v.facePatches : null;
    return {
      schemaVersion: manifest.schemaVersion || 1,
      id: manifest.id || pack.id,
      name: manifest.name || pack.id,
      displayName: v.displayName || manifest.name || pack.id,
      version: manifest.version || '1.0.0',
      author: manifest.author || (pack.builtin ? 'builtin' : 'user'),
      builtin: !!pack.builtin,
      description: v.description || '',
      engine: manifest.engine || 'css-patches',
      skinId: v.skin.id,
      skinName: v.skin.name,
      skins: v.skins.map((s) => ({ id: s.id, name: s.name })),
      spriteDataUrl: spriteDataUrl,
      avatarDataUrl: avatarDataUrl,
      sprite: {
        width: Number(v.sprite.width) || 244,
        height: Number(v.sprite.height) || 469,
        offsetX: Number(v.sprite.offsetX != null ? v.sprite.offsetX : 98),
        offsetY: Number(v.sprite.offsetY != null ? v.sprite.offsetY : 159)
      },
      stage: manifest.stage || { width: 440, height: 680, anchor: 'bottom-center' },
      hitArea: hit ? { x: Number(hit.x), y: Number(hit.y), w: Number(hit.w), h: Number(hit.h) } : null,
      dragAnchor: dragAnchor,
      facePatches: patches,
      theme: v.theme,
      skinFilter: v.skinFilter,
      lines: v.lines,
      particles: v.particles,
      rig: this.buildRig(pack.packDir, v.rig),
      motions: this.sanitizeMotions(v.motions)
    };
  }

  list() {
    const packs = this.listPackDirs();
    const active = this.activeState;
    return packs.map((pack) => {
      const manifest = pack.manifest;
      const skins = Array.isArray(manifest.skins) && manifest.skins.length ? manifest.skins.map((s) => ({ id: String(s.id || 'default'), name: String(s.name || s.id || '默认') })) : [{ id: 'default', name: '默认' }];
      const activeSkin = active.characterId === pack.id ? active.skinId : (skins[0] && skins[0].id) || 'default';
      let thumbDataUrl = null;
      try {
        const v = this.resolveVariant(pack, activeSkin);
        const rel = manifest.avatar && manifest.avatar.file ? manifest.avatar.file : (manifest.avatar === false ? null : (v.sprite.file || 'sprites/character.png'));
        thumbDataUrl = rel ? this.fileToDataUrl(pack.packDir, rel) : null;
      } catch (e) { thumbDataUrl = null; }
      return {
        id: String(manifest.id || pack.id),
        name: String(manifest.name || pack.id),
        version: String(manifest.version || '1.0.0'),
        author: String(manifest.author || (pack.builtin ? 'builtin' : 'user')),
        builtin: !!pack.builtin,
        description: String(manifest.description || ''),
        active: active.characterId === pack.id,
        skinId: activeSkin,
        skins: skins,
        thumbDataUrl: thumbDataUrl,
        engine: manifest.engine || 'css-patches',
        hasFacePatches: !!(manifest.facePatches && Object.keys(manifest.facePatches).length)
      };
    });
  }

  getActivePayload() {
    let pack = this.findPack(this.activeState.characterId);
    if (!pack) {
      this.activeState = { characterId: 'momo', skinId: 'default' };
      pack = this.findPack('momo');
    }
    if (!pack) return null;
    const skins = Array.isArray(pack.manifest.skins) ? pack.manifest.skins.map((s) => String(s.id)) : ['default'];
    let skinId = this.activeState.skinId || 'default';
    if (skins.length && skins.indexOf(skinId) < 0) skinId = skins[0];
    return this.buildPayload(pack, skinId);
  }

  apply(characterId, skinId) {
    const pack = this.findPack(String(characterId || ''));
    if (!pack) return { ok: false, error: 'CHARACTER_NOT_FOUND' };
    const skins = Array.isArray(pack.manifest.skins) && pack.manifest.skins.length ? pack.manifest.skins.map((s) => String(s.id)) : ['default'];
    let sid = skinId ? String(skinId) : 'default';
    if (skins.length && skins.indexOf(sid) < 0) sid = skins[0];
    this.activeState = { characterId: pack.id, skinId: sid };
    this.saveState();
    return { ok: true, payload: this.buildPayload(pack, sid) };
  }

  createFromImage(opts) {
    opts = opts || {};
    const name = cleanText(opts.name || '我的角色', 20) || '我的角色';
    const dataUrl = String(opts.dataUrl || '');
    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!m) return { ok: false, error: 'INVALID_IMAGE_DATA' };
    const fmt = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase();
    let buf;
    try { buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); } catch (e) { return { ok: false, error: 'INVALID_BASE64' }; }
    if (!buf || buf.length < 64) return { ok: false, error: 'IMAGE_TOO_SMALL' };
    if (buf.length > MAX_IMAGE_BYTES) return { ok: false, error: 'IMAGE_TOO_LARGE' };
    // 基础魔数校验
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
    const isWebp = buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    if (!isPng && !isJpg && !isWebp) return { ok: false, error: 'UNSUPPORTED_IMAGE' };
    const ext = fmt === 'png' ? 'png' : (fmt === 'webp' ? 'webp' : 'jpg');
    if (ext === 'png' && !isPng) return { ok: false, error: 'INVALID_IMAGE' };
    if (ext === 'jpg' && !isJpg) return { ok: false, error: 'INVALID_IMAGE' };
    const dim = imageSize(buf);
    const id = 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const packDir = path.join(this.userDir, id);
    const spritesDir = path.join(packDir, 'sprites');
    try {
      fs.mkdirSync(spritesDir, { recursive: true });
      fs.writeFileSync(path.join(spritesDir, 'character.' + ext), buf);
    } catch (e) {
      return { ok: false, error: 'WRITE_FAILED' };
    }
    // 适配 440×680 舞台：底部居中，脚底与内置角色一致（世界底边上方 52px）
    const maxH = 469;
    const maxW = 360;
    let h = maxH;
    let w = Math.round((dim.width / Math.max(1, dim.height)) * h);
    if (w > maxW) { w = maxW; h = Math.round((dim.height / Math.max(1, dim.width)) * w); }
    if (w < 40) w = 40;
    if (h < 40) h = 40;
    const offsetX = Math.round((440 - w) / 2);
    const offsetY = 680 - 52 - h;
    const manifest = {
      schemaVersion: 1,
      id: id,
      name: name,
      version: '1.0.0',
      author: 'user',
      builtin: false,
      description: '用户自定义角色（单张立绘 + 内置动作预设）',
      stage: { width: 440, height: 680, anchor: 'bottom-center' },
      engine: 'css-patches',
      sprite: { file: 'sprites/character.' + ext, width: w, height: h, offsetX: offsetX, offsetY: offsetY },
      interaction: {
        hitArea: { x: offsetX, y: offsetY, w: w, h: h },
        dragAnchor: [0.5, 0.94]
      },
      facePatches: {},
      expressions: {},
      animations: { actionPreset: 'builtin' },
      particles: { palette: ['#ff7fae', '#b49bff', '#69b1ff'], enabled: true },
      lines: defaultLines(name),
      skins: [{ id: 'default', name: '默认' }],
      theme: defaultTheme()
    };
    try {
      fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    } catch (e) {
      return { ok: false, error: 'WRITE_FAILED' };
    }
    this.activeState = { characterId: id, skinId: 'default' };
    this.saveState();
    const pack = { id: id, manifest: manifest, packDir: packDir, builtin: false };
    return { ok: true, payload: this.buildPayload(pack, 'default') };
  }

  delete(characterId) {
    const pack = this.findPack(String(characterId || ''));
    if (!pack) return { ok: false, error: 'CHARACTER_NOT_FOUND' };
    if (pack.builtin) return { ok: false, error: 'CANNOT_DELETE_BUILTIN' };
    try { fs.rmSync(pack.packDir, { recursive: true, force: true }); } catch (e) { return { ok: false, error: 'DELETE_FAILED' }; }
    if (this.activeState.characterId === pack.id) {
      this.activeState = { characterId: 'momo', skinId: 'default' };
      this.saveState();
      return { ok: true, payload: this.getActivePayload() };
    }
    return { ok: true, payload: this.getActivePayload() };
  }
}

module.exports = { CharacterManager, defaultTheme, defaultLines };
