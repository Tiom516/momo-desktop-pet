/*
 * 角色 / 皮肤管理器测试：内置 MOMO 包、皮肤切换、自定义角色创建/删除、安全校验
 * 运行：node scripts/test-characters.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CharacterManager } = require('../electron/character/character-manager');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-char-test-'));
function check(name, ok, extra) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!ok) process.exitCode = 1;
}
const cm = new CharacterManager({
  userDataDir: tmp,
  builtinDir: path.resolve(__dirname, '..', 'characters')
});

const list0 = cm.list();
const momo = list0.find((c) => c.id === 'momo');
check('builtin momo pack loaded with 3 skins', !!(momo && momo.builtin && momo.skins.length === 3 && momo.active), momo ? JSON.stringify(momo.skins) : 'none');
const active = cm.getActivePayload();
check('active payload carries sprite data url + theme + face patches', !!(active && active.id === 'momo' && /^data:image\/png;base64,/.test(active.spriteDataUrl) && active.facePatches && active.facePatches.eyeLeft && active.theme.pink === '#ff88b8' && active.hitArea && active.hitArea.w === 288),
  active ? JSON.stringify({ id: active.id, skin: active.skinId, patches: Object.keys(active.facePatches || {}) }) : 'none');

const night = cm.apply('momo', 'night');
check('apply builtin skin night overrides theme + lines', !!(night.ok && night.payload.skinId === 'night' && night.payload.theme.pink === '#8b7dff' && night.payload.lines.greeting[0].indexOf('夜色') >= 0),
  night.ok ? JSON.stringify({ skinName: night.payload.skinName, pink: night.payload.theme.pink }) : JSON.stringify(night));
const badSkin = cm.apply('momo', 'not-exist');
check('unknown skin falls back to default skin', !!(badSkin.ok && badSkin.payload.skinId === 'default'), badSkin.ok ? badSkin.payload.skinId : JSON.stringify(badSkin));
cm.apply('momo', 'night');
check('list reflects active skin', cm.list().find((c) => c.id === 'momo').skinId === 'night');

// --- v3 内置角色包：5 个 3D Q 版角色（3 套皮肤 + 分层微动 rig + 角色动作映射） ---
const NEW_PACKS = {
  taotao: { name: '桃桃', skins: ['default', 'mint', 'night'], actions: { dance: 'twirl', cheer: 'heart' }, base: { idle: 'bouncyIdle', working: 'bouncyWork' }, layers: ['aura', 'sparkle'] },
  ache: { name: '阿澈', skins: ['default', 'mint', 'winter'], actions: { dance: 'skate', cheer: 'highfive' }, base: { idle: 'bouncyIdle', working: 'bouncyWork' }, layers: ['aura', 'sparkle'] },
  yunbao: { name: '云宝', skins: ['default', 'night', 'sakura'], actions: { dance: 'float', cheer: 'roar', jump: 'float' }, base: { idle: 'floatIdle', working: 'floatWork', sleep: 'floatSleep' }, layers: ['aura', 'cloud', 'sparkle'] },
  ruirui: { name: '瑞瑞', skins: ['default', 'jade', 'moon'], actions: { dance: 'trot', cheer: 'roar', jump: 'trot' }, base: { idle: 'bouncyIdle', working: 'bouncyWork' }, layers: ['aura', 'ring', 'sparkle'] },
  naitang: { name: '奶糖', skins: ['default', 'ragdoll', 'black'], actions: { dance: 'roll', cheer: 'stretch', pat: 'purr' }, base: { idle: 'bouncyIdle', working: 'bouncyWork' }, layers: ['aura', 'sparkle'] }
};
const listNew = cm.list();
for (const [id, spec] of Object.entries(NEW_PACKS)) {
  const item = listNew.find((c) => c.id === id);
  check(`'${id}' pack loaded with ${spec.skins.length} skins`,
    !!(item && item.builtin && item.name === spec.name && spec.skins.every((s) => item.skins.some((x) => x.id === s)) && /^data:image\/png;base64,/.test(item.thumbDataUrl || '')),
    item ? JSON.stringify(item.skins.map((s) => s.id + ':' + s.name)) : 'none');
  const first = cm.apply(id, 'default');
  const P = first.ok ? first.payload : null;
  const layers = P && P.rig && Array.isArray(P.rig.layers) ? P.rig.layers : [];
  const rigOk = layers.length === spec.layers.length && spec.layers.every((lid, i) => layers[i].id === lid && layers[i].shape && layers[i].motion);
  const baseOk = !!P && Object.keys(spec.base).every((k) => P.motions && P.motions.base && P.motions.base[k] === spec.base[k]);
  const actOk = !!P && Object.keys(spec.actions).every((k) => P.motions && P.motions.actions && P.motions.actions[k] === spec.actions[k]);
  const spriteOk = !!P && /^data:image\/png;base64,/.test(P.spriteDataUrl) && P.sprite && P.sprite.width > 100 && P.sprite.height > 300 && P.hitArea && P.hitArea.w > 100;
  check(`'${id}' payload: sprite + rig layers + base motions + action aliases`,
    !!(spriteOk && rigOk && baseOk && actOk && P.facePatches && Object.keys(P.facePatches).length === 0 && Array.isArray(P.particles.shapes) && P.particles.shapes.length >= 2),
    P ? JSON.stringify({ layers: layers.map((l) => l.id + ':' + l.motion), base: P.motions.base, actions: P.motions.actions, sprite: P.sprite }) : JSON.stringify(first));
  let skinsOk = true;
  const seen = new Set();
  const detail = [];
  for (const skinId of spec.skins) {
    const r = cm.apply(id, skinId);
    const ok = !!(r.ok && r.payload.id === id && r.payload.skinId === skinId && /^data:image\/png;base64,/.test(r.payload.spriteDataUrl) && r.payload.theme && /^#[0-9a-f]{6}$/i.test(r.payload.theme.pink));
    if (!ok) { skinsOk = false; detail.push(skinId + ':FAIL'); } else { seen.add(r.payload.spriteDataUrl); detail.push(skinId + '=' + r.payload.skinName); }
  }
  check(`'${id}' all skins switch with distinct sprites`, skinsOk && seen.size === spec.skins.length, detail.join(', '));
}

// 非法 rig / motions 字段被白名单过滤，越界图片路径被拒绝
const badDir = path.join(tmp, 'builtin-bad');
const badPackDir = path.join(badDir, 'bad');
fs.mkdirSync(path.join(badPackDir, 'sprites'), { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'characters', 'momo', 'sprites', 'character.png'), path.join(badPackDir, 'sprites', 'character.png'));
fs.writeFileSync(path.join(badPackDir, 'manifest.json'), JSON.stringify({
  id: 'bad', name: 'bad', version: '1.0.0', engine: 'css-patches', builtin: true,
  sprite: { file: 'sprites/character.png', width: 244, height: 468, offsetX: 98, offsetY: 160 },
  facePatches: {},
  rig: { layers: [
    { id: 'ok', shape: 'aura', motion: 'auraFloat', x: 0, y: 0, w: 440, h: 680 },
    { id: 'bad-shape', shape: 'not-a-shape', motion: 'nope' },
    { id: 'bad-file', file: '../../outside.png' }
  ] },
  motions: { base: { idle: 'floatIdle', working: 'evilMotion', sleep: 'floatSleep' }, actions: { dance: 'twirl', cheer: '<script>' } },
  lines: { greeting: ['hi'] },
  skins: [{ id: 'default', name: '默认' }]
}));
const cmBad = new CharacterManager({ userDataDir: path.join(tmp, 'ud-bad'), builtinDir: badDir });
const badRes = cmBad.apply('bad', 'default');
const badP = badRes.ok ? badRes.payload : null;
check('invalid rig layers / motions are filtered by whitelist',
  !!(badP && badP.rig.layers.length === 1 && badP.rig.layers[0].id === 'ok' && badP.rig.layers[0].shape === 'aura'
    && badP.motions.base.idle === 'floatIdle' && badP.motions.base.sleep === 'floatSleep' && badP.motions.base.working === undefined
    && badP.motions.actions.dance === 'twirl' && badP.motions.actions.cheer === undefined),
  badP ? JSON.stringify({ layers: badP.rig.layers.map((l) => l.id), base: badP.motions.base, actions: badP.motions.actions }) : JSON.stringify(badRes));

// 用内置立绘创建一个自定义角色
const imgBuf = fs.readFileSync(path.join(__dirname, '..', 'characters', 'momo', 'sprites', 'character.png'));
const dataUrl = 'data:image/png;base64,' + imgBuf.toString('base64');
const created = cm.createFromImage({ name: '小橘', dataUrl: dataUrl });
check('create custom character from image', !!(created.ok && /^custom-/.test(created.payload.id) && created.payload.name === '小橘' && created.payload.skinId === 'default' && created.payload.builtin === false),
  created.ok ? created.payload.id : JSON.stringify(created));
check('custom character has no face patches (hidden layer) and sensible hit area', !!(created.ok && created.payload.facePatches && Object.keys(created.payload.facePatches).length === 0 && created.payload.hitArea && created.payload.hitArea.w > 0 && created.payload.lines.greeting.length > 0),
  created.ok ? JSON.stringify(created.payload.hitArea) : 'none');
check('created custom character becomes active and listed', !!(created.ok && cm.getActivePayload().id === created.payload.id && cm.list().some((c) => c.id === created.payload.id && !c.builtin)));

const inv = cm.createFromImage({ name: 'bad', dataUrl: 'data:text/html;base64,AAAA' });
check('rejects non-image data url', !inv.ok && inv.error === 'INVALID_IMAGE_DATA', JSON.stringify(inv));

const delBuiltin = cm.delete('momo');
check('cannot delete builtin character', !delBuiltin.ok && delBuiltin.error === 'CANNOT_DELETE_BUILTIN', JSON.stringify(delBuiltin));
const delCustom = cm.delete(created.payload.id);
check('delete custom character falls back to momo', !!(delCustom.ok && delCustom.payload && delCustom.payload.id === 'momo' && !cm.list().some((c) => c.id === created.payload.id)),
  delCustom.ok ? delCustom.payload.id : JSON.stringify(delCustom));

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\n--- RESULT ---');
console.log(process.exitCode ? 'SOME TESTS FAILED' : 'ALL CHARACTER TESTS PASSED');
