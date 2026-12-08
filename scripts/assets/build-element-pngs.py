#!/usr/bin/env python3
"""
Production anime cutout pipeline using SkyTNT's `isnet-anime` neural matting model
(`rembg`) + per-image paper-color decontamination for crisp, halo-free transparent PNGs.

Run via:
  uv run --with "rembg[cpu]" --with onnxruntime --with pillow --with numpy --with scipy \
    python3 scripts/assets/build-element-pngs.py
"""
import glob
import os
import sys
import numpy as np
from PIL import Image
from rembg import new_session, remove
from scipy import ndimage

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC_DIR = os.path.join(ROOT_DIR, "art-sources", "elements")
OUT_DIR = os.path.join(ROOT_DIR, "public", "assets", "elements")
os.makedirs(OUT_DIR, exist_ok=True)


def process_one(session, src_path: str, out_path: str) -> tuple[np.ndarray, float]:
    orig = Image.open(src_path).convert("RGB")
    arr = np.asarray(orig, dtype=np.float32)

    # Measure exact yellowish paper background RGB from 12px border ring for edge decontamination
    border = np.concatenate([
        arr[:12, :, :].reshape(-1, 3),
        arr[-12:, :, :].reshape(-1, 3),
        arr[:, :12, :].reshape(-1, 3),
        arr[:, -12:, :].reshape(-1, 3),
    ], axis=0)
    bg = np.median(border, axis=0)

    # Run `isnet-anime` neural segmentation (trained specifically on 2D anime illustrations!)
    cut = remove(orig, session=session, post_process_mask=True)
    cut_rgba = np.asarray(cut.convert("RGBA"), dtype=np.float32)
    alpha = cut_rgba[:, :, 3] / 255.0

    # 1. Rescue large detached foreground props (e.g., floating balloons) that `isnet-anime`
    #    sometimes drops when separated from the main character silhouette.
    #    Restrict hole-filling strictly to detached components so enclosed background pockets
    #    (between hair strands or legs) stay 100% transparent.
    dist = np.linalg.norm(arr - bg[None, None, :], axis=2)
    conn8 = np.ones((3, 3), dtype=int)
    fg_seed = dist > 20.0
    detached_seed = fg_seed & (alpha < 0.15)
    detached_filled = ndimage.binary_fill_holes(detached_seed)
    labeled, n_comp = ndimage.label(detached_filled, structure=conn8)
    if n_comp > 0:
        counts = np.bincount(labeled.ravel())
        counts[0] = 0
        large_ids = np.where(counts >= 2000)[0]
        if len(large_ids) > 0:
            large_mask = np.isin(labeled, large_ids)
            prop_dilated = ndimage.binary_dilation(large_mask, iterations=1)
            edge_alpha = np.clip((dist - 8.0) / 14.0, 0.0, 1.0)
            prop_alpha = np.where(large_mask, 1.0, np.where(prop_dilated, edge_alpha, 0.0))
            alpha = np.maximum(alpha, prop_alpha)

    # 2. Rescue thin continuous protruding strokes (e.g., balloon strings) that are
    #    8-connected to the character or a rescued prop on flat cream paper.
    #    Keep ONLY stroke components that actually protrude beyond the 3px perimeter of the
    #    neural mask so we never thicken the silky anti-aliased edge around hair/legs/clothes!
    anchor = alpha > 0.5
    stroke_cand = (dist > 13.0) | anchor
    stroke_lbl, _ = ndimage.label(stroke_cand, structure=conn8)
    anchor_ids = np.unique(stroke_lbl[anchor & (stroke_lbl > 0)])
    if len(anchor_ids) > 0:
        all_connected = np.isin(stroke_lbl, anchor_ids) & (~anchor) & (dist > 13.0)
        far_from_anchor = all_connected & (~ndimage.binary_dilation(anchor, iterations=3))
        if np.any(far_from_anchor):
            # Only keep stroke sub-components that actually extend into `far_from_anchor`
            sub_lbl, _ = ndimage.label(all_connected, structure=conn8)
            protruding_ids = np.unique(sub_lbl[far_from_anchor & (sub_lbl > 0)])
            protruding_strokes = np.isin(sub_lbl, protruding_ids)
            stroke_dilated = ndimage.binary_dilation(protruding_strokes, iterations=1)
            stroke_edge = np.clip((dist - 7.0) / 14.0, 0.0, 1.0)
            stroke_alpha = np.where(
                protruding_strokes,
                np.clip((dist - 6.0) / 12.0, 0.45, 1.0),
                np.where(stroke_dilated, stroke_edge, 0.0),
            )
            alpha = np.maximum(alpha, stroke_alpha)

    # Clean tiny dust alpha noise (< 3%) and keep full opacity where model is confident (> 97%)
    alpha = np.where(alpha < 0.03, 0.0, alpha)
    alpha = np.where(alpha > 0.97, 1.0, alpha)

    # Decontaminate yellowish paper color bleed ONLY on semi-transparent boundary pixels
    out_rgb = arr.copy()
    semi = (alpha > 0.03) & (alpha < 0.97)
    if np.any(semi):
        a_s = alpha[semi][:, None]
        decontam = (arr[semi] - (1.0 - a_s) * bg[None, :]) / np.maximum(a_s, 0.15)
        out_rgb[semi] = np.clip(decontam, 0.0, 255.0)

    out_rgb[alpha == 0.0] = 0.0
    rgba = np.dstack([out_rgb.astype(np.uint8), np.round(alpha * 255.0).astype(np.uint8)])
    Image.fromarray(rgba, mode="RGBA").save(out_path, optimize=True)
    return bg, 100.0 * float((alpha == 0.0).mean())


def main():
    filters = sys.argv[1:]
    base_files = sorted(glob.glob(os.path.join(SRC_DIR, "el-*.jpg")))
    suit_files = sorted(glob.glob(os.path.join(SRC_DIR, "suits", "el-*.jpg")))
    all_files = base_files + suit_files
    if filters:
        files = [f for f in all_files if any(flt in os.path.relpath(f, SRC_DIR) for flt in filters)]
    else:
        files = all_files

    if not files:
        print(f"No source JPGs matched in {SRC_DIR}", file=sys.stderr)
        sys.exit(1)

    print(f"Loading isnet-anime neural anime matting model for {len(files)} file(s)...")
    session = new_session("isnet-anime")

    outputs = []
    for src in files:
        rel = os.path.relpath(src, SRC_DIR).replace(".jpg", ".png")
        dst = os.path.join(OUT_DIR, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        bg, pct = process_one(session, src, dst)
        print(f"{rel:28s} bg=({bg[0]:.1f},{bg[1]:.1f},{bg[2]:.1f}) trans={pct:.1f}%", flush=True)
        outputs.append((rel, dst))

    audit_dir = os.environ.get("AUDIT_DIR")
    if audit_dir:
        os.makedirs(audit_dir, exist_ok=True)
        for batch_idx in range(0, len(outputs), 5):
            batch = outputs[batch_idx : batch_idx + 5]
            cw, ch = 360, 520
            sheet = Image.new("RGB", (len(batch) * cw, ch), "#1d2747")
            for i, (_, p) in enumerate(batch):
                im = Image.open(p).convert("RGBA")
                im.thumbnail((cw - 16, ch - 16), Image.Resampling.LANCZOS)
                x = i * cw + (cw - im.width) // 2
                y = (ch - im.height) // 2
                sheet.paste(im, (x, y), im)
            sheet.save(os.path.join(audit_dir, f"isnet-dark-{batch_idx // 5 + 1}.jpg"), quality=93)

        # Also ivory 5x3 overview sheet
        cols, rows, cw, ch = 5, 3, 260, 380
        iv = Image.new("RGB", (cols * cw, rows * ch), "#fffdf8")
        for idx, (_, p) in enumerate(outputs):
            r, c = divmod(idx, cols)
            im = Image.open(p).convert("RGBA")
            im.thumbnail((cw - 16, ch - 16), Image.Resampling.LANCZOS)
            iv.paste(im, (c * cw + (cw - im.width) // 2, r * ch + (ch - im.height) // 2), im)
        iv.save(os.path.join(audit_dir, "isnet-ivory.jpg"), quality=93)
        print(f"Saved isnet-anime audit sheets to {audit_dir}")


if __name__ == "__main__":
    main()
