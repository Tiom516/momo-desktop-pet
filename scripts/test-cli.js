/*
 * MOMO 桌宠 · 开源分发 / CLI / 路径 / 启动器 单元测试
 * 运行：node scripts/test-cli.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const paths = require('../electron/paths');
const hookInstaller = require('../electron/hook-installer');
const startupWatcher = require('../electron/startup-watcher');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + String(extra).slice(0, 300) : '')); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-cli-test-'));
const cli = path.join(ROOT, 'bin', 'momo-pet.js');
function runCli(args, envExtra) {
  const home = path.join(tmp, 'fake-home');
  const env = Object.assign({}, process.env, { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') }, envExtra || {});
  delete env.MOMO_USER_DATA;
  delete env.MOMO_BRIDGE_PORT;
  const r = spawnSync(process.execPath, [cli].concat(args), { encoding: 'utf8', env: env, timeout: 30000 });
  let json = null;
  try { json = JSON.parse((r.stdout || '').trim()); } catch (e) { json = null; }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', json: json };
}

/* 1) 跨平台 userData 路径 */
{
  const win = paths.defaultUserDataDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32');
  check('win userData path matches legacy layout', /momo-desktop-pet$/.test(win) && win.indexOf('AppData') >= 0, win);
  const mac = paths.defaultUserDataDir({ HOME: '/Users/a' }, 'darwin');
  check('mac userData path under Application Support', mac === path.join('/Users/a', 'Library', 'Application Support', 'momo-desktop-pet'), mac);
  const linux = paths.defaultUserDataDir({ HOME: '/home/a' }, 'linux');
  check('linux userData path under .config', linux === path.join('/home/a', '.config', 'momo-desktop-pet'), linux);
  const override = paths.userDataDir({ MOMO_USER_DATA: path.join(tmp, 'custom-ud') });
  check('MOMO_USER_DATA overrides default', override === path.resolve(tmp, 'custom-ud'), override);
}

/* 2) arsar unpack 映射 */
{
  const p = path.join(tmp, 'resources', 'app.asar', 'electron', 'hook-bridge.js');
  const up = paths.unpackedPath(p);
  check('unpackedPath maps app.asar to app.asar.unpacked', up.indexOf('app.asar.unpacked') >= 0 && up.indexOf('hook-bridge.js') >= 0, up);
  check('unpackedPath leaves non-asar path unchanged', paths.unpackedPath('F:\\proj\\electron\\hook-bridge.js') === 'F:\\proj\\electron\\hook-bridge.js');
}

/* 3) Hook 启动器生成（Windows / POSIX） */
{
  const ud = path.join(tmp, 'ud-launcher');
  const electron = path.join(tmp, 'electron bin', 'electron.exe');
  const built = paths.buildHookLauncherContent({ platform: 'win32', userDataDir: ud, electronPath: electron, hookBridgeScript: path.join(tmp, 'app dir', 'hook-bridge.js') });
  check('win launcher sets RUN_AS_NODE + user data + quoted args',
    built.ok && /ELECTRON_RUN_AS_NODE/.test(built.content) && built.content.indexOf(ud) >= 0 && built.content.indexOf('hook-bridge.js') >= 0 && /"%\*"|%\\\*|%\*/.test(built.content) && built.content.indexOf(paths.LAUNCHER_MARKER) >= 0,
    built.content);
  const posix = paths.buildHookLauncherContent({ platform: 'darwin', userDataDir: '/Users/a/Library/Application Support/momo-desktop-pet', electronPath: '/Applications/MOMO.app/Contents/MacOS/MOMO', hookBridgeScript: '/Applications/MOMO.app/Contents/Resources/app.asar.unpacked/electron/hook-bridge.js', packaged: true });
  check('posix launcher shebang + exec + packaged flag',
    posix.ok && /^#!\/bin\/sh/.test(posix.content) && /exec '/.test(posix.content) && /MOMO_PACKAGED="1"/.test(posix.content) && /ELECTRON_RUN_AS_NODE/.test(posix.content),
    posix.content);
  const noEl = paths.buildHookLauncherContent({ userDataDir: ud, electronPath: '' });
  check('launcher reports ELECTRON_NOT_FOUND without electron', noEl.ok === false && noEl.error === 'ELECTRON_NOT_FOUND');

  const file = paths.launcherPath(ud, 'win32');
  const w1 = paths.writeHookLauncher({ platform: 'win32', userDataDir: ud, electronPath: electron, hookBridgeScript: path.join(tmp, 'electron', 'hook-bridge.js') });
  const w2 = paths.writeHookLauncher({ platform: 'win32', userDataDir: ud, electronPath: electron, hookBridgeScript: path.join(tmp, 'electron', 'hook-bridge.js') });
  check('writeHookLauncher writes file then is idempotent', w1.ok && w1.updated === true && w2.ok && w2.updated === false && fs.existsSync(file), JSON.stringify({ w1: w1.updated, w2: w2.updated }));
  const w3 = paths.writeHookLauncher({ platform: 'win32', userDataDir: ud, electronPath: path.join(tmp, 'new-electron.exe'), hookBridgeScript: path.join(tmp, 'electron', 'hook-bridge.js') });
  check('writeHookLauncher self-heals when electron path changes', w3.ok && w3.updated === true && fs.readFileSync(file, 'utf8').indexOf('new-electron.exe') >= 0);
}

/* 4) Hook 安装器：稳定启动器条目 + 旧条目兼容 */
{
  const claudeDir = path.join(tmp, 'claude-launcher');
  const launcher = path.join(tmp, 'ud-hook', 'bin', 'momo-hook.cmd');
  const ins = hookInstaller.install({ claudeDir: claudeDir, scriptPath: path.join(ROOT, 'electron', 'hook-bridge.js'), launcherPath: launcher });
  const data = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
  const permCmd = data.hooks.PermissionRequest[0].hooks[0].command;
  const startCmd = data.hooks.SessionStart[0].hooks[0].command;
  check('launcher hook command points at stable launcher + flags',
    ins.ok && permCmd.indexOf('momo-hook.cmd') >= 0 && /--event PermissionRequest/.test(permCmd) && permCmd.indexOf('--ensure-pet') < 0 &&
    startCmd.indexOf('momo-hook.cmd') >= 0 && /--event SessionStart --ensure-pet/.test(startCmd),
    JSON.stringify({ permCmd: permCmd, startCmd: startCmd }));
  check('launcher hook recognized by inspect', hookInstaller.inspect({ claudeDir: claudeDir }).installed === true);
  const ins2 = hookInstaller.install({ claudeDir: claudeDir, launcherPath: launcher });
  check('launcher hook install is idempotent', ins2.ok && ins2.already === true);
  const un = hookInstaller.uninstall({ claudeDir: claudeDir });
  const after = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
  check('launcher hook uninstall removes both entries', un.ok && un.removed === 2 && !after.hooks, JSON.stringify(un));

  check('legacy hook-bridge.js command still recognized for uninstall',
    hookInstaller.isMomoEntry({ hooks: [{ type: 'command', command: '"node" "C:\\old\\electron\\hook-bridge.js" --event PermissionRequest' }] }) &&
    hookInstaller.isMomoEntry({ hooks: [{ type: 'command', command: '"/home/u/.config/momo-desktop-pet/bin/momo-hook" --event SessionStart --ensure-pet' }] }) &&
    !hookInstaller.isMomoEntry({ hooks: [{ type: 'command', command: 'echo hello' }] }));
  check('legacy hookCommand signature still works', /hook-bridge\.js/.test(hookInstaller.hookCommand('/x/hook-bridge.js', 'node', 'PermissionRequest', false)));
}

/* 5) 登录自启：macOS LaunchAgent / Linux autostart */
{
  const base = path.join(tmp, 'startup');
  const macOpts = { platform: 'darwin', launchAgentDir: path.join(base, 'LaunchAgents'), userDataDir: '/Users/a/Library/Application Support/momo-desktop-pet', electronPath: '/Applications/MOMO.app/Contents/MacOS/MOMO', watchScript: '/Applications/MOMO.app/Contents/Resources/app.asar.unpacked/electron/agent-watch.js', packaged: true, skipLaunchctl: true };
  const plist = startupWatcher.buildPlist(macOpts);
  check('mac plist contains label/program args/env', /com\.momo\.desktoppet\.watcher/.test(plist) && /<string>\/Applications\/MOMO\.app/.test(plist) && /ELECTRON_RUN_AS_NODE/.test(plist) && /agent-watch\.js/.test(plist) && /MOMO_PACKAGED/.test(plist));
  const macIns = startupWatcher.install(macOpts);
  check('mac LaunchAgent installs + inspects + removes', macIns.ok && macIns.installed && startupWatcher.inspect(macOpts).installed === true && fs.existsSync(startupWatcher.launchAgentPath(macOpts)) && startupWatcher.remove(macOpts).ok && startupWatcher.inspect(macOpts).installed === false, JSON.stringify(macIns));

  const linOpts = { platform: 'linux', autostartDir: path.join(base, 'autostart'), env: { HOME: '/home/a' }, userDataDir: '/home/a/.config/momo-desktop-pet', electronPath: '/opt/momo/electron', watchScript: '/opt/momo/electron/agent-watch.js' };
  const desktop = startupWatcher.buildDesktop(linOpts);
  check('linux desktop entry has Exec with env + paths', /^\[Desktop Entry\]/.test(desktop) && /^Exec=env /m.test(desktop) && desktop.indexOf('/opt/momo/electron') >= 0 && desktop.indexOf('ELECTRON_RUN_AS_NODE=1') >= 0, desktop);
  const linIns = startupWatcher.install(linOpts);
  check('linux autostart installs + inspects + removes', linIns.ok && linIns.installed && startupWatcher.inspect(linOpts).installed === true && startupWatcher.remove(linOpts).ok && startupWatcher.inspect(linOpts).installed === false, JSON.stringify(linIns));
}

/* 6) CLI：doctor / setup / hooks / uninstall（全部隔离在临时目录，不触碰真实用户配置） */
{
  const ud = path.join(tmp, 'cli-ud');
  const claudeDir = path.join(tmp, 'cli-claude');
  const fakeAppData = path.join(tmp, 'appdata');
  fs.mkdirSync(fakeAppData, { recursive: true });

  const doc = runCli(['doctor', '--json', '--user-data', ud], { APPDATA: fakeAppData });
  const docJson = doc.json;
  check('doctor --json returns structured checks', doc.status === 0 && docJson && docJson.ok === true && Array.isArray(docJson.checks) && docJson.checks.some((c) => c.name === 'electron' && c.status === 'ok') && docJson.checks.some((c) => c.name === 'node' && (c.status === 'ok' || c.status === 'warn')), doc.stdout.slice(0, 300));

  const dry = runCli(['setup', '--dry-run', '--json', '--user-data', ud, '--claude-dir', claudeDir, '--only', 'hooks'], { APPDATA: fakeAppData });
  check('setup --dry-run makes no changes', dry.status === 0 && dry.json && dry.json.dryRun === true && dry.json.plan.some((p) => p.step === 'claude-hooks') && !fs.existsSync(ud) && !fs.existsSync(path.join(claudeDir, 'settings.json')), dry.stdout.slice(0, 300));

  const app = runCli(['setup', '--yes', '--json', '--user-data', ud, '--claude-dir', claudeDir, '--only', 'hooks'], { APPDATA: fakeAppData });
  const settingsFile = path.join(claudeDir, 'settings.json');
  const hookData = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
  const hookCmd = hookData.hooks && hookData.hooks.PermissionRequest && hookData.hooks.PermissionRequest[0].hooks[0].command || '';
  check('setup --yes installs token + launcher + hooks', app.status === 0 && app.json && app.json.ok === true && fs.existsSync(paths.tokenPath(ud)) && fs.existsSync(paths.launcherPath(ud, process.platform)) && hookCmd.indexOf('momo-hook') >= 0 && fs.existsSync(paths.setupManifestPath(ud)), app.stdout.slice(0, 400));

  const st = runCli(['hooks', 'status', '--json', '--claude-dir', claudeDir], { APPDATA: fakeAppData });
  check('hooks status reports installed after setup', st.status === 0 && st.json && st.json.installed === true);

  // 模拟已有用户 hooks，验证 setup 保留原有配置并备份
  const existingClaude = path.join(tmp, 'cli-claude-existing');
  fs.mkdirSync(existingClaude, { recursive: true });
  fs.writeFileSync(path.join(existingClaude, 'settings.json'), JSON.stringify({ model: 'keep-me', hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'echo keep' }] }] } }, null, 2));
  const app2 = runCli(['setup', '--yes', '--json', '--user-data', path.join(tmp, 'cli-ud2'), '--claude-dir', existingClaude, '--only', 'hooks'], { APPDATA: fakeAppData });
  const merged = JSON.parse(fs.readFileSync(path.join(existingClaude, 'settings.json'), 'utf8'));
  check('setup preserves existing claude settings and creates backup',
    app2.status === 0 && merged.model === 'keep-me' && merged.hooks.PreToolUse.length === 1 && merged.hooks.PermissionRequest.length === 1 && app2.json && app2.json.facts.hooks.backup && fs.existsSync(app2.json.facts.hooks.backup),
    JSON.stringify(app2.json && app2.json.facts && app2.json.facts.hooks));

  const un = runCli(['uninstall', '--yes', '--json', '--user-data', ud, '--claude-dir', claudeDir], { APPDATA: fakeAppData });
  const afterUn = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  check('uninstall removes hooks and launcher, keeps user data', un.status === 0 && un.json && un.json.hooks.ok && un.json.hooks.removed === 2 && !afterUn.hooks && !fs.existsSync(paths.launcherPath(ud, process.platform)) && fs.existsSync(ud) && un.json.purged === false, un.stdout.slice(0, 300));

  const purge = runCli(['uninstall', '--yes', '--purge', '--json', '--user-data', ud, '--claude-dir', claudeDir], { APPDATA: fakeAppData });
  check('uninstall --purge deletes momo user data dir', purge.status === 0 && purge.json && purge.json.purged === true && !fs.existsSync(ud), purge.stdout.slice(0, 300));

  const ent = runCli(['ensure', '--dry-run', '--json'], { APPDATA: fakeAppData, MOMO_BRIDGE_PORT: '1' });
  check('ensure --dry-run reports intent without launching', ent.status === 0 && ent.json && (ent.json.dryRun === true || ent.json.already === true || ent.json.started === false), ent.stdout.slice(0, 300));
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
console.log('\n--- RESULT ---');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
