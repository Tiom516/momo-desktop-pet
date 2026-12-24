/* 实机桌面截图：`electron . --live-shot` 会在真实桌面上启动透明的 MOMO，并抓取整屏画面用于检查合成效果 */
const fs = require('fs');
const path = require('path');
const { desktopCapturer, screen } = require('electron');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(ctx) {
  const out = path.join(__dirname, '..', 'screenshots');
  fs.mkdirSync(out, { recursive: true });
  try {
    const pet = ctx.getPetWin();
    if (pet && pet.webContents.isLoading()) {
      await new Promise((resolve) => pet.webContents.once('did-finish-load', resolve));
    }
    await delay(3800);
    const display = screen.getPrimaryDisplay();
    const w = Math.round(display.size.width * display.scaleFactor);
    const h = Math.round(display.size.height * display.scaleFactor);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
    const primary = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!primary) throw new Error('no screen source');
    const file = path.join(out, 'live-desktop.png');
    fs.writeFileSync(file, primary.thumbnail.toPNG());
    console.log('[live-shot] saved', file, 'size', w + 'x' + h, 'display', JSON.stringify(display.bounds), 'scale', display.scaleFactor);
    console.log('[live-shot] petBounds', JSON.stringify(pet.getBounds()), 'visible', pet.isVisible(), 'onTop', pet.isAlwaysOnTop());
  } catch (err) {
    console.error('[live-shot] failed:', err && err.stack ? err.stack : err);
    ctx.app.exitCode = 1;
  } finally {
    setTimeout(() => ctx.app.quit(), 200);
  }
}

module.exports = { run };
