#!/usr/bin/env python3
"""
Production anime cutout pipeline using SkyTNT's `isnet-anime` neural matting model
(`rembg`) + per-image paper-color decontamination for crisp, halo-free transparent PNGs.

Run via:
  uv run --with "rembg[cpu]" --with onnxruntime --with pillow --with numpy --with scipy \
    python3 scripts/build-element-pngs.py
"""
import glob
import os
import sys
import numpy as np
from PIL import Image
from rembg import new_session, remove
from scipy import ndimage

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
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

    # Rescue large detached foreground props (e.g., floating balloons + thin connecting strings)
    # that `isnet-anime` sometimes drops when separated from the main character silhouette.
    # Restrict hole-filling strictly to components detached from the neural character mask so
    # enclosed background pockets (between hair strands or legs) stay 100% transparent!
    dist = np.linalg.norm(arr - bg[None, None, :], axis=2)
    fg_seed = dist > 20.0
    detached_seed = fg_seed & (alpha < 0.15)
    detached_filled = ndimage.binary_fill_holes(detached_seed)
    labeled, n_comp = ndimage.label(detached_filled)
    if n_comp > 0:
        counts = np.bincount(labeled.ravel())
        counts[0] = 0
        # Keep only substantial detached props (>= 2000 px, ignores tiny background sparkles)
        large_ids = np.where(counts >= 2000)[0]
        if len(large_ids) > 0:
            large_mask = np.isin(labeled, large_ids)
            # Also include thin connecting lines (e.g., balloon string) touching any large prop
            bridge_seed = (dist > 14.0) & (alpha < 0.5)
            bridge_lbl, _ = ndimage.label(bridge_seed)
            touching_ids = np.unique(bridge_lbl[large_mask & (bridge_lbl > 0)])
            if len(touching_ids) > 0:
                rescue_hard = np.isin(bridge_lbl, touching_ids) | large_mask
            else:
                rescue_hard = large_mask
            prop_dilated = ndimage.binary_dilation(rescue_hard, iterations=1)
            edge_alpha = np.clip((dist - 8.0) / 14.0, 0.0, 1.0)
            prop_alpha = np.where(rescue_hard, 1.0, np.where(prop_dilated, edge_alpha, 0.0))
            alpha = np.maximum(alpha, prop_alpha)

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
