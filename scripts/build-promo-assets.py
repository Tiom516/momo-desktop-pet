#!/usr/bin/env python3
"""
生成 MOMO 桌宠宣传素材：docs/images/social-preview.png（1280x640，GitHub Social Preview）
依赖：Pillow（python -m pip install pillow）
用法：python scripts/build-promo-assets.py

素材来源：
  - 桌宠透明立绘截图：screenshots/electron-pet-main.png（本地开发目录）
    若不存在则回退到 docs/images/pet-main.webp（黑底自动抠成透明）
  - 中文字体：Windows 微软雅黑（C:/Windows/Fonts/msyh*.ttc）；macOS/Linux 可改 FONT_CN/FONT_BOLD
"""
import os
import random
import sys

try:
    from PIL import Image, ImageDraw, ImageFont, ImageFilter
except ImportError:
    print('缺少 Pillow，请先执行：python -m pip install pillow')
    sys.exit(1)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'images', 'social-preview.png')
W, H = 1280, 640


def pick_font(candidates, size):
    for p in candidates:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


FONT_BOLD_C = ['C:/Windows/Fonts/msyhbd.ttc', '/System/Library/Fonts/PingFang.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc']
FONT_CN_C = ['C:/Windows/Fonts/msyh.ttc', '/System/Library/Fonts/PingFang.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc']
FONT_MONO_C = ['C:/Windows/Fonts/consolab.ttf', '/System/Library/Fonts/Menlo.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf']


def load_pet():
    png = os.path.join(ROOT, 'screenshots', 'electron-pet-main.png')
    if os.path.exists(png):
        pet = Image.open(png).convert('RGBA')
        return pet.crop(pet.getbbox())
    # 回退：webp 黑底抠透明
    webp = os.path.join(ROOT, 'docs', 'images', 'pet-main.webp')
    im = Image.open(webp).convert('RGB')
    rgba = im.convert('RGBA')
    px = rgba.load()
    for y in range(rgba.height):
        for x in range(rgba.width):
            r, g, b, _ = px[x, y]
            m = max(r, g, b)
            if m < 10:
                px[x, y] = (0, 0, 0, 0)
            elif m < 40:
                px[x, y] = (r, g, b, int(255 * (m - 10) / 30))
    return rgba.crop(rgba.getbbox())


def build_bg():
    bg = Image.new('RGB', (W, H))
    px = bg.load()
    c1, c2, c3 = (12, 17, 38), (35, 23, 74), (16, 32, 66)
    for y in range(H):
        for x in range(W):
            t, u = y / H, x / W
            r = int(c1[0] * (1 - t) + c2[0] * t + (c3[0] - c1[0]) * 0.25 * u * (1 - t))
            g = int(c1[1] * (1 - t) + c2[1] * t + (c3[1] - c1[1]) * 0.25 * u * (1 - t))
            b = int(c1[2] * (1 - t) + c2[2] * t)
            px[x, y] = (max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))
    bg = bg.convert('RGBA')
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    g.ellipse((-120, 60, 520, 700), fill=(255, 110, 170, 70))
    g.ellipse((640, -240, 1100, 220), fill=(90, 120, 255, 50))
    g.ellipse((880, 360, 1420, 820), fill=(80, 210, 255, 40))
    bg = Image.alpha_composite(bg, glow.filter(ImageFilter.GaussianBlur(120)))
    star = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(star)
    random.seed(7)
    for _ in range(90):
        x, y, r = random.randint(0, W - 1), random.randint(0, H - 1), random.choice([1, 1, 1, 2])
        sd.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, random.randint(40, 120)))
    return Image.alpha_composite(bg, star)


def draw_icon(d, x, y, idx, color):
    d.rounded_rectangle((x, y, x + 40, y + 40), radius=12, fill=color)
    w = (255, 255, 255, 255)
    if idx == 0:
        d.polygon([(x + 15, y + 11), (x + 15, y + 29), (x + 30, y + 20)], fill=w)
    elif idx == 1:
        d.line([(x + 11, y + 21), (x + 18, y + 28), (x + 30, y + 13)], fill=w, width=4, joint='curve')
    elif idx == 2:
        f_ai = pick_font(FONT_MONO_C, 18)
        tb = d.textbbox((0, 0), 'AI', font=f_ai)
        d.text((x + 20 - (tb[2] - tb[0]) / 2 - tb[0], y + 20 - (tb[3] - tb[1]) / 2 - tb[1]), 'AI', font=f_ai, fill=w)
    else:
        d.ellipse((x + 9, y + 10, x + 21, y + 22), fill=w)
        d.ellipse((x + 19, y + 10, x + 31, y + 22), fill=w)
        d.polygon([(x + 10, y + 18), (x + 30, y + 18), (x + 20, y + 32)], fill=w)


def main():
    bg = build_bg()
    pet = load_pet()
    target_h = 560
    pet = pet.resize((int(pet.width * target_h / pet.height), target_h), Image.LANCZOS)
    px_x, px_y = 80, H - target_h - 24
    halo = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo)
    hd.ellipse((px_x - 40, px_y + 80, px_x + pet.width + 40, H + 40), fill=(255, 150, 200, 85))
    bg = Image.alpha_composite(bg, halo.filter(ImageFilter.GaussianBlur(60)))
    bg.alpha_composite(pet, (px_x, px_y))
    d = ImageDraw.Draw(bg)

    F_CN = pick_font(FONT_BOLD_C, 86)
    F_SUB = pick_font(FONT_BOLD_C, 38)
    F_BODY = pick_font(FONT_CN_C, 27)
    F_SMALL = pick_font(FONT_CN_C, 21)
    F_PILL = pick_font(FONT_BOLD_C, 21)
    F_URL = pick_font(FONT_MONO_C, 23)

    X = 470
    pill_text = 'OPEN SOURCE  ·  MIT  ·  ELECTRON'
    pw = d.textlength(pill_text, font=F_PILL)
    d.rounded_rectangle((X, 72, X + pw + 44, 118), radius=23, fill=(255, 255, 255, 22), outline=(255, 255, 255, 70), width=1)
    d.text((X + 22, 82), pill_text, font=F_PILL, fill=(190, 215, 255, 255))
    d.text((X - 4, 134), 'MOMO 桌宠', font=F_CN, fill=(255, 255, 255, 255))

    sub = 'Desktop Pet for AI Agents'
    sub_img = Image.new('RGBA', (900, 60), (0, 0, 0, 0))
    ImageDraw.Draw(sub_img).text((0, 0), sub, font=F_SUB, fill=(255, 255, 255, 255))
    col = Image.new('RGBA', sub_img.size, (0, 0, 0, 0))
    cp = col.load()
    for y in range(col.height):
        for x in range(col.width):
            t = x / max(1, col.width - 1)
            cp[x, y] = (int(255 * (1 - t) + 110 * t), int(140 * (1 - t) + 220 * t), int(210 * (1 - t) + 255 * t), 255)
    col.putalpha(sub_img.split()[3])
    bg.alpha_composite(col, (X, 246))
    d = ImageDraw.Draw(bg)
    d.line((X, 322, X + 700, 322), fill=(255, 255, 255, 45), width=2)

    bullets = [
        ('实时进度：Claude Code / Codex / WorkBuddy 一眼看清', (255, 110, 170, 235)),
        ('审批闭环：权限确认直接弹到桌面，一键放行或拒绝', (80, 190, 255, 235)),
        ('AI 总结 · 专注计时 · 系统健康告警与提醒', (160, 120, 255, 235)),
        ('6 个原创角色 × 18 套皮肤，摸摸头 / 投喂 / 聊天', (255, 160, 90, 235)),
    ]
    by = 348
    for i, (text, c) in enumerate(bullets):
        draw_icon(d, X, by, i, c)
        d.text((X + 56, by + 4), text, font=F_BODY, fill=(232, 238, 255, 245))
        by += 54

    url = 'github.com/Tiom516/momo-desktop-pet'
    uw = d.textlength(url, font=F_URL)
    d.rounded_rectangle((X, 576, X + uw + 40, 620), radius=14, fill=(12, 16, 32, 200), outline=(120, 180, 255, 150), width=1)
    d.text((X + 20, 588), url, font=F_URL, fill=(150, 215, 255, 255))
    hint = 'Windows · macOS · Linux'
    hw = d.textlength(hint, font=F_SMALL)
    d.text((1230 - hw, 589), hint, font=F_SMALL, fill=(200, 210, 235, 225))

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bg.convert('RGB').save(OUT, 'PNG', optimize=True)
    print('saved', OUT, os.path.getsize(OUT) // 1024, 'KB')


if __name__ == '__main__':
    main()
