#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MOMO 桌宠 · 角色素材处理管线（开发工具，运行需要 pillow + numpy）

用法：
  python scripts/build-character-assets.py --src <生成的纯白底图目录>

功能：
  1. 纯白底抠图（从边缘 flood fill + 边缘去白边羽化）→ RGBA 透明
  2. 自动裁切透明边距
  3. 按 manifest 显示盒（2x 超采样）写入 characters/<id>/sprites/<file>.png
  4. 生成 512×512 头像（头部裁切 + 主题渐变底）写入 characters/<id>/sprites/avatar.png

显示盒规范：舞台 440×680，脚底对齐 bottom=52（即 y=628）。
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 每个角色的生成图（相对 --src）与显示盒高度 / 头像渐变
CHARACTERS = {
    'taotao': {
        'h': 462, 'avatar': ('#ffe3ee', '#ffb3d1'),
        'sprites': [('character.png', '桃桃.png'), ('character-mint.png', '桃桃-薄荷.png'), ('character-night.png', '桃桃-睡衣.png')],
    },
    'ache': {
        'h': 468, 'avatar': ('#dcefff', '#8fc7ff'),
        'sprites': [('character.png', '阿澈.png'), ('character-mint.png', '阿澈-极光绿.png'), ('character-winter.png', '阿澈-冬夜红.png')],
    },
    'yunbao': {
        'h': 440, 'avatar': ('#e6f7ff', '#9bdcff'),
        'sprites': [('character.png', '云宝.png'), ('character-night.png', '云宝-星夜紫.png'), ('character-sakura.png', '云宝-樱花粉.png')],
    },
    'ruirui': {
        'h': 420, 'avatar': ('#fff1d9', '#ffc386'),
        'sprites': [('character.png', '瑞瑞.png'), ('character-jade.png', 'ruirui-jade.png'), ('character-moon.png', 'ruirui-moon.png')],
    },
    'naitang': {
        'h': 400, 'avatar': ('#fff4e4', '#ffcf9f'),
        'sprites': [('character.png', '奶糖.png'), ('character-ragdoll.png', '奶糖-布偶蓝.png'), ('character-black.png', '奶糖-黑糖.png')],
    },
}


def remove_white_bg(im: Image.Image, tol: int = 244) -> Image.Image:
    """纯白底抠图：边缘连通域判背景 + 边缘 alpha 羽化 + 去白边。"""
    rgb = np.asarray(im.convert('RGB')).astype(np.float32)
    h, w, _ = rgb.shape
    # 候选背景：三通道都很亮
    from scipy import ndimage
    bright = (rgb[..., 0] >= tol) & (rgb[..., 1] >= tol) & (rgb[..., 2] >= tol)
    # 从四边连通域传播（scipy C 实现，毫秒级）
    seed = np.zeros((h, w), dtype=bool)
    seed[0, :] = bright[0, :]
    seed[-1, :] = bright[-1, :]
    seed[:, 0] = bright[:, 0]
    seed[:, -1] = bright[:, -1]
    bg = ndimage.binary_propagation(seed, mask=bright)
    alpha = np.where(bg, 0.0, 255.0)
    # 边缘羽化：对 alpha 做轻微模糊，得到 1~2px 过渡
    a_img = Image.fromarray(alpha.astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(1.1))
    a = np.asarray(a_img).astype(np.float32)
    a[bg & (a > 200)] = 0  # 背景内部保持干净
    # 去白边：半透明像素去掉白色底贡献
    af = np.clip(a / 255.0, 0.0, 1.0)
    safe = np.clip(af, 0.08, 1.0)[..., None]
    out_rgb = np.where(af[..., None] > 0.001, (rgb - 255.0 * (1.0 - af[..., None])) / safe, 0.0)
    out_rgb = np.clip(out_rgb, 0, 255)
    # 去掉与主体不相连的细小噪点（阴影碎片、水印残点等）
    from scipy import ndimage as ndi
    solid = (a > 60)
    lab, n = ndi.label(solid)
    if n > 0:
        sizes = ndi.sum(solid, lab, range(1, n + 1))
        keep_ids = [i + 1 for i, sz in enumerate(sizes) if sz >= max(120, sizes.max() * 0.02)]
        keep = np.isin(lab, keep_ids)
        # 允许保留像素附近的半透明羽化边
        near = ndi.binary_dilation(keep, iterations=3)
        a = np.where(near, a, 0.0)
    rgba = np.dstack([out_rgb, a]).astype(np.uint8)
    return Image.fromarray(rgba, 'RGBA')


def trim(im: Image.Image, pad: int = 6, alpha_min: int = 24):
    a = np.asarray(im.split()[-1])
    ys, xs = np.where(a > alpha_min)
    if len(xs) == 0:
        return im
    x0, x1 = max(0, xs.min() - pad), min(im.width, xs.max() + 1 + pad)
    y0, y1 = max(0, ys.min() - pad), min(im.height, ys.max() + 1 + pad)
    return im.crop((x0, y0, x1, y1))


def fit_box(im: Image.Image, box_w: int, box_h: int, ss: int = 2) -> Image.Image:
    """等比缩放到显示盒（ss 倍超采样），底部居中放入透明画布。"""
    tw, th = box_w * ss, box_h * ss
    scale = min(tw / im.width, th / im.height)
    nw, nh = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    resized = im.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new('RGBA', (tw, th), (0, 0, 0, 0))
    canvas.paste(resized, ((tw - nw) // 2, th - nh), resized)
    return canvas


def make_avatar(im: Image.Image, colors, size: int = 512) -> Image.Image:
    """头部裁切 + 主题渐变底 512 头像。"""
    w, h = im.size
    side = int(min(w * 1.02, h * 0.56))
    # 水平居中、顶部略留白
    left = max(0, (w - side) // 2)
    top = max(0, int(h * 0.015))
    crop = im.crop((left, top, min(w, left + side), min(h, top + side)))
    bg = Image.new('RGB', (size, size), colors[0])
    # 竖向渐变
    top_c = tuple(int(colors[0][i:i + 2], 16) for i in (1, 3, 5))
    bot_c = tuple(int(colors[1][i:i + 2], 16) for i in (1, 3, 5))
    arr = np.zeros((size, size, 3), dtype=np.uint8)
    for y in range(size):
        t = y / (size - 1)
        arr[y, :, 0] = int(top_c[0] + (bot_c[0] - top_c[0]) * t)
        arr[y, :, 1] = int(top_c[1] + (bot_c[1] - top_c[1]) * t)
        arr[y, :, 2] = int(top_c[2] + (bot_c[2] - top_c[2]) * t)
    bg = Image.fromarray(arr, 'RGB')
    # 柔光高光
    glow = Image.new('L', (size, size), 0)
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-size * 0.15, -size * 0.35, size * 1.25, size * 0.72), fill=160)
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.16))
    bg = Image.composite(Image.new('RGB', (size, size), (255, 255, 255)), bg, glow)
    # 人物缩放到略大于头像框，底部对底
    scale = size / crop.height * 1.06
    cw, ch = round(crop.width * scale), round(crop.height * scale)
    person = crop.resize((cw, ch), Image.LANCZOS)
    canvas = bg.copy()
    canvas.paste(person, ((size - cw) // 2, size - ch), person)
    # 轻微底部暗角让头像更聚焦
    return canvas


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default=os.path.join(os.path.dirname(ROOT), '..', 'generated-images'))
    ap.add_argument('--only', default='')
    args = ap.parse_args()
    src = os.path.abspath(args.src)
    meta = {}
    for cid, cfg in CHARACTERS.items():
        if args.only and cid not in args.only.split(','):
            continue
        out_dir = os.path.join(ROOT, 'characters', cid, 'sprites')
        os.makedirs(out_dir, exist_ok=True)
        info = {'id': cid, 'sprites': []}
        for idx, (out_name, src_name) in enumerate(cfg['sprites']):
            path = os.path.join(src, src_name)
            if not os.path.isfile(path):
                print('MISSING', path)
                continue
            im = Image.open(path).convert('RGB')
            rgba = remove_white_bg(im)
            cut = trim(rgba)
            aspect = cut.width / cut.height
            if idx == 0:
                h_disp = cfg['h']
                w_disp = min(360, max(120, round(h_disp * aspect)))
                info['aspect'] = round(aspect, 4)
                info['w'] = w_disp
                info['h'] = h_disp
                info['offsetX'] = round((440 - w_disp) / 2)
                info['offsetY'] = 628 - h_disp
                # 头像取默认立绘
                av = make_avatar(cut, cfg['avatar'])
                av.save(os.path.join(out_dir, 'avatar.png'), optimize=True)
            box = fit_box(cut, info['w'], info['h'])
            out_path = os.path.join(out_dir, out_name)
            box.save(out_path, optimize=True)
            size_kb = round(os.path.getsize(out_path) / 1024)
            print(f'{cid:8s} {out_name:24s} <- {src_name}  trimmed={cut.width}x{cut.height} aspect={aspect:.3f} box={info["w"]}x{info["h"]} off=({info["offsetX"]},{info["offsetY"]}) {size_kb}KB')
            info['sprites'].append(out_name)
        meta[cid] = info
    print(json.dumps(meta, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
