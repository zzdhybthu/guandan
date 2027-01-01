"""Generate publication-quality round-robin benchmark figures for all three games.

Usage:
    python3 scripts/ai/plot.py [benchmarks_dir]

Reads `guandan-roundrobin.json`, `doudizhu-roundrobin.json`, and
`bashifen-roundrobin.json` from [benchmarks_dir] (default: benchmarks/) and emits:
  - guandan-roundrobin.png
  - doudizhu-roundrobin.png
  - bashifen-roundrobin.png
  - overview-ladders.png
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import numpy as np
from matplotlib import font_manager

GAMES = [
    ("guandan", "掼蛋 · 2v2 双副牌", "#2563eb"),
    ("doudizhu", "四人斗地主 · 1v3 双副牌", "#d97706"),
    ("bashifen", "八十分 · 2v2 双副牌", "#059669"),
]

BG_FIG = "#f8fafc"
BG_AX = "#ffffff"
INK = "#0f172a"
MUTED = "#475569"
GRID = "#e2e8f0"
BORDER = "#cbd5e1"


def configure_fonts() -> None:
    for family in [
        "Noto Sans CJK SC",
        "Noto Sans CJK JP",
        "Microsoft YaHei",
        "PingFang SC",
        "Droid Sans Fallback",
    ]:
        try:
            font_manager.findfont(family, fallback_to_default=False)
            plt.rcParams["font.family"] = family
            break
        except ValueError:
            continue

    plt.rcParams.update(
        {
            "axes.unicode_minus": False,
            "text.color": INK,
            "axes.labelcolor": INK,
            "xtick.color": MUTED,
            "ytick.color": MUTED,
            "axes.edgecolor": BORDER,
            "axes.linewidth": 0.9,
            "figure.facecolor": BG_FIG,
            "axes.facecolor": BG_AX,
        }
    )


def short_label(row: dict) -> str:
    rank = row["rankWeakToStrong"]
    name = row["name"]
    if len(name) > 20:
        name = name[:19] + "…"
    return f"T{rank} {name}"


def plot_game_matrix(directory: Path, game_id: str, title_zh: str, accent: str, data: dict) -> None:
    standings = data["standings"]
    n = len(standings)
    mat_raw = data["pairwiseWinRate"]
    mat = np.full((n, n), np.nan, dtype=float)
    for i in range(n):
        for j in range(n):
            if i != j and mat_raw[i][j] is not None:
                mat[i, j] = float(mat_raw[i][j])

    labels = [short_label(s) for s in standings]
    short_cols = [f"T{s['rankWeakToStrong']}" for s in standings]
    win_rates = np.array([s["avgWinRate"] / 100.0 for s in standings])
    elos = [s["elo"] for s in standings]
    latencies = [s["avgMs"] for s in standings]
    games_per_pair = data["gamesPerPair"]
    total_games = data["totalGames"]

    # Scale canvas height smoothly for uncapped 20..30-bot matrices
    fig_h = max(8.2, 0.36 * n + 2.4)
    fig_w = max(17.5, 0.44 * n + 8.0)
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=180)
    gs = fig.add_gridspec(
        1,
        2,
        width_ratios=[1.22, 1.0],
        wspace=0.22,
        left=0.135,
        right=0.97,
        top=0.885,
        bottom=0.075,
    )
    ax_hm = fig.add_subplot(gs[0, 0])
    ax_bar = fig.add_subplot(gs[0, 1])

    # Title Banner
    fig.suptitle(
        f"{title_zh} — {n} 档零偷看开源 AI 两两镜像循环赛",
        fontsize=16.0,
        fontweight="bold",
        y=0.962,
    )
    fig.text(
        0.5,
        0.922,
        f"共 {total_games:,} 局镜像对局（每对 {games_per_pair:,} 局，单 AI 参与 {games_per_pair * (n - 1):,} 局） · 按 Bradley-Terry Elo 从弱 (T1) 到强 (T{n}) 排序",
        ha="center",
        fontsize=10.5,
        color=MUTED,
    )

    # Panel 1: N x N Pairwise Win-Rate Heatmap
    cmap = plt.get_cmap("RdYlGn").copy()
    cmap.set_bad(color="#e2e8f0")
    norm = mcolors.TwoSlopeNorm(vmin=10.0, vcenter=50.0, vmax=90.0)
    im = ax_hm.imshow(mat, cmap=cmap, norm=norm, aspect="equal")

    tick_fs = 7.4 if n >= 22 else 8.6
    cell_fs = 5.6 if n >= 24 else 6.4 if n >= 18 else 7.8

    ax_hm.set_xticks(range(n))
    ax_hm.set_xticklabels(short_cols, fontsize=tick_fs, fontweight="bold", rotation=45, ha="right")
    ax_hm.set_yticks(range(n))
    ax_hm.set_yticklabels(labels, fontsize=tick_fs + 0.4)
    ax_hm.set_xlabel("对手档位（列） · 单元格数值 = 行 AI 胜率 (%)", fontsize=9.8, labelpad=8)
    ax_hm.set_title(f"{n} × {n} 两两对战胜率矩阵 (%)", fontsize=12.0, fontweight="bold", pad=10)

    ax_hm.set_xticks(np.arange(-0.5, n, 1), minor=True)
    ax_hm.set_yticks(np.arange(-0.5, n, 1), minor=True)
    ax_hm.grid(which="minor", color="#ffffff", linestyle="-", linewidth=0.7)
    ax_hm.tick_params(which="minor", bottom=False, left=False)

    for i in range(n):
        for j in range(n):
            if i == j:
                ax_hm.text(j, i, "—", ha="center", va="center", fontsize=cell_fs + 1.0, color="#64748b")
            elif not np.isnan(mat[i, j]):
                val = mat[i, j]
                txt_color = "#ffffff" if (val <= 24.0 or val >= 78.0) else "#0f172a"
                fmt = f"{val:.0f}" if n >= 20 else f"{val:.1f}"
                ax_hm.text(
                    j,
                    i,
                    fmt,
                    ha="center",
                    va="center",
                    fontsize=cell_fs,
                    fontweight="bold" if abs(val - 50.0) >= 15.0 else "normal",
                    color=txt_color,
                )

    cbar = fig.colorbar(im, ax=ax_hm, fraction=0.038, pad=0.025)
    cbar.set_label("行 AI 对列 AI 胜率 (%)", fontsize=9.5)
    cbar.ax.tick_params(labelsize=8.2)

    # Panel 2: Non-Uniform 0-1 Win-Rate Ladder + Elo + Latency
    y_pos = np.arange(n)
    ax_bar.axvline(0.50, color="#94a3b8", linestyle="--", linewidth=1.2, zorder=1)
    ax_bar.grid(True, axis="x", linestyle=":", linewidth=0.8, color=GRID, zorder=0)

    colors = [mcolors.to_rgba(accent, 0.30 + 0.67 * (i / max(1, n - 1))) for i in range(n)]
    bars = ax_bar.barh(y_pos, win_rates, height=0.68, color=colors, edgecolor=accent, linewidth=0.6, zorder=2)

    ax_bar.set_yticks(y_pos)
    ax_bar.set_yticklabels([f"T{s['rankWeakToStrong']}" for s in standings], fontsize=tick_fs + 0.4, fontweight="bold")
    ax_bar.set_xlim(0.0, 1.16)
    ax_bar.set_xticks([0.0, 0.25, 0.50, 0.75, 1.00])
    ax_bar.set_xticklabels(["0.00", "0.25", "0.50\n(均值)", "0.75", "1.00"], fontsize=9.2)
    ax_bar.set_xlabel(f"{n} 档内实测胜率（界面滑条按此等比例缩放到 0–1）", fontsize=9.8, labelpad=6)
    ax_bar.set_title(f"{n} 档实力阶梯 · 0–1 胜率 / Elo / 耗时", fontsize=12.0, fontweight="bold", pad=10)
    ax_bar.spines["top"].set_visible(False)
    ax_bar.spines["right"].set_visible(False)
    ax_bar.invert_yaxis()

    bar_fs = 7.4 if n >= 22 else 8.4
    for idx, (bar, wr, elo, ms) in enumerate(zip(bars, win_rates, elos, latencies)):
        ms_txt = f"{ms:.1f}ms" if ms >= 1.0 else f"{ms:.2f}ms"
        ax_bar.text(
            wr + 0.012,
            bar.get_y() + bar.get_height() / 2.0,
            f"{wr:.3f} · Elo {elo} · {ms_txt}",
            va="center",
            ha="left",
            fontsize=bar_fs,
            fontweight="bold" if idx in (0, n - 1) else "normal",
            color=INK,
            bbox=dict(facecolor="#ffffff", edgecolor="none", alpha=0.82, pad=0.6),
            zorder=4,
        )

    out_path = directory / f"{game_id}-roundrobin.png"
    fig.savefig(out_path, dpi=180)
    plt.close(fig)
    print(f"Saved {out_path}")


def plot_overview_ladders(directory: Path, loaded: dict[str, dict]) -> None:
    total_bots = sum(len(d["standings"]) for d in loaded.values())
    total_all_games = sum(d["totalGames"] for d in loaded.values())
    fig, axes = plt.subplots(len(GAMES), 1, figsize=(15.5, 6.8), dpi=180, sharex=True)
    fig.subplots_adjust(left=0.145, right=0.965, top=0.84, bottom=0.10, hspace=0.52)

    fig.suptitle(
        f"愚者牌庄 · 三玩法共 {total_bots} 档零偷看开源 AI 胜率滑条分布（等比例缩放到 0–1）",
        fontsize=14.8,
        fontweight="bold",
        y=0.96,
    )
    fig.text(
        0.5,
        0.90,
        f"全量不限档收录（累计 {total_all_games:,} 局镜像循环赛）· 最弱档取 0、最强档取 1、中间按实测胜率等比例缩放（虚线为各玩法 50% 均值基准）",
        ha="center",
        fontsize=10.0,
        color=MUTED,
    )

    for ax, (game_id, title_zh, accent) in zip(axes, GAMES):
        data = loaded.get(game_id)
        if not data:
            continue
        standings = data["standings"]
        n = len(standings)
        wrs = [s["avgWinRate"] / 100.0 for s in standings]
        min_wr, max_wr = wrs[0], wrs[-1]
        span = max(1e-9, max_wr - min_wr)
        xs = [(w - min_wr) / span for w in wrs]
        mid50 = (0.50 - min_wr) / span

        ax.axhline(0, color="#cbd5e1", linewidth=4.5, solid_capstyle="round", zorder=1)
        if 0.0 < mid50 < 1.0:
            ax.axvline(mid50, color="#94a3b8", linestyle="--", linewidth=1.0, zorder=0)
            ax.text(mid50, 0.96, "50% 均值", ha="center", va="bottom", fontsize=7.5, color="#64748b")
        ax.plot([0.0, 1.0], [0, 0], color=accent, linewidth=5.0, alpha=0.55, solid_capstyle="round", zorder=2)

        # Plot every single bot's scaled slider dot
        for idx, xp in enumerate(xs):
            is_end = idx in (0, n - 1)
            ax.scatter(
                [xp],
                [0],
                s=95 if is_end else 44,
                color=accent,
                edgecolor="#ffffff",
                linewidth=1.5 if is_end else 1.0,
                zorder=5 if is_end else 4,
            )

        # Select well-spaced milestone labels (always T1, T_last & key jumps)
        chosen: list[int] = [0]
        min_x_gap = 0.095
        for idx in range(1, n - 1):
            if xs[idx] - xs[chosen[-1]] >= min_x_gap and 1.0 - xs[idx] >= min_x_gap * 0.85:
                chosen.append(idx)
        chosen.append(n - 1)

        def spread_positions(vals: list[float], min_gap: float = 0.085) -> list[float]:
            if len(vals) <= 1:
                return list(vals)
            pos = list(vals)
            for _ in range(50):
                moved = False
                for k in range(len(pos) - 1):
                    gap = pos[k + 1] - pos[k]
                    if gap < min_gap:
                        shift = (min_gap - gap) * 0.5
                        pos[k] = max(0.02, pos[k] - shift)
                        pos[k + 1] = min(0.98, pos[k + 1] + shift)
                        moved = True
                if not moved:
                    break
            return pos

        above_list = [idx for pos_i, idx in enumerate(chosen) if pos_i % 2 == 0]
        below_list = [idx for pos_i, idx in enumerate(chosen) if pos_i % 2 == 1]
        above_x = dict(zip(above_list, spread_positions([xs[i] for i in above_list])))
        below_x = dict(zip(below_list, spread_positions([xs[i] for i in below_list])))

        for pos_i, idx in enumerate(chosen):
            s = standings[idx]
            xp = xs[idx]
            wr = wrs[idx]
            is_above = pos_i % 2 == 0
            lx = above_x[idx] if is_above else below_x[idx]
            y_off = 0.42 if is_above else -0.45
            va = "bottom" if is_above else "top"
            ax.plot([xp, lx], [0, y_off * 0.78], color=accent, linewidth=0.9, alpha=0.65, zorder=3)
            label_name = s["name"][:18] if idx in (0, n - 1) else f"T{s['rankWeakToStrong']}"
            txt = f"T{s['rankWeakToStrong']} {label_name}\n{wr*100:.1f}%" if idx in (0, n - 1) else f"T{s['rankWeakToStrong']}\n{wr*100:.1f}%"
            ax.text(
                lx,
                y_off,
                txt,
                ha="center",
                va=va,
                fontsize=7.8,
                fontweight="bold" if idx in (0, n - 1) else "normal",
                color=INK,
            )

        ax.set_ylim(-1.15, 1.15)
        ax.set_yticks([])
        ax.set_ylabel(
            f"{title_zh}\n({n} 档 · {data['totalGames']:,} 局)",
            rotation=0,
            ha="right",
            va="center",
            fontsize=9.3,
            fontweight="bold",
            labelpad=12,
        )
        for sp in ("top", "right", "left", "bottom"):
            ax.spines[sp].set_visible(False)

    axes[-1].set_xlim(-0.02, 1.02)
    axes[-1].set_xticks([0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0])
    axes[-1].set_xticklabels([f"{x:.1f}" for x in np.linspace(0, 1, 11)], fontsize=9.5)
    axes[-1].set_xlabel("滑条等比例缩放位置（0.0 = 本玩法最弱档，1.0 = 本玩法最强档）", fontsize=10.5, labelpad=8)

    out_path = directory / "overview-ladders.png"
    fig.savefig(out_path, dpi=180)
    plt.close(fig)
    print(f"Saved {out_path}")


def main() -> None:
    configure_fonts()
    directory = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("benchmarks")
    loaded: dict[str, dict] = {}
    for game_id, title_zh, accent in GAMES:
        path = directory / f"{game_id}-roundrobin.json"
        if not path.exists():
            print(f"Skipping {game_id}: {path} not found yet")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        loaded[game_id] = data
        plot_game_matrix(directory, game_id, title_zh, accent, data)
    if loaded:
        plot_overview_ladders(directory, loaded)


if __name__ == "__main__":
    main()
