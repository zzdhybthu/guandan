"""Plot benchmark results into publication-quality figures.

Usage:
    python3 scripts/ai/plot.py [directory]

Reads guandan.json, doudizhu.json, and bashifen.json from [directory]
(defaults to <repo>/benchmarks) and generates:
  - strength.png  : 3x2 curve dashboard (Full-Round Win Rate vs N + Exhaustive Endgame Hit Rate vs N)
  - breakdown.png : 3x2 opponent-breakdown win rate & decision latency dashboard
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from itertools import product
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.ticker as mtick
import numpy as np
from matplotlib import font_manager

GAMES = [
    ("guandan", "掼蛋 · 2v2 双副牌", "DanLM / 1st-lalala"),
    ("doudizhu", "四人斗地主 · 1v3 双副牌", "Shanghai Java 引擎"),
    ("bashifen", "八十分 · 2v2 双副牌", "ChannonTian / 80fen"),
]
VIEWS = ["none", "teammate", "all"]
VIEW_META = {
    "none": {"label": "仅记牌 (none)", "color": "#2563eb", "marker": "o", "ls": "-"},
    "teammate": {"label": "队友可见 (teammate)", "color": "#059669", "marker": "s", "ls": "--"},
    "all": {"label": "全知视角 (all)", "color": "#d97706", "marker": "^", "ls": "-."},
}

BG_FIG = "#f8fafc"
BG_AX = "#ffffff"
INK = "#0f172a"
MUTED = "#475569"
GRID = "#e2e8f0"
BORDER = "#cbd5e1"


def configure_fonts() -> None:
    for family in ["Noto Sans CJK SC", "Noto Sans CJK JP", "Microsoft YaHei", "PingFang SC", "Droid Sans Fallback"]:
        try:
            font_manager.findfont(family, fallback_to_default=False)
            plt.rcParams["font.family"] = family
            break
        except ValueError:
            continue
    else:
        raise SystemExit("Install a Chinese font (e.g. Noto Sans CJK SC) before plotting")

    plt.rcParams.update({
        "axes.unicode_minus": False,
        "text.color": INK,
        "axes.labelcolor": INK,
        "xtick.color": MUTED,
        "ytick.color": MUTED,
        "axes.edgecolor": BORDER,
        "axes.linewidth": 0.9,
        "figure.facecolor": BG_FIG,
        "axes.facecolor": BG_AX,
    })


def load_game(directory: Path, game: str) -> dict:
    data = json.loads((directory / f"{game}.json").read_text(encoding="utf-8"))
    depths = data["depths"]
    if data["game"] != game or data["views"] != VIEWS or not depths:
        raise ValueError(f"{game}: unexpected axes")

    keys = list(product(VIEWS, depths))
    n_deals = len(data["rounds"])
    if not n_deals or len({r["seed"] for r in data["rounds"]}) != n_deals:
        raise ValueError(f"{game}: empty or duplicate round deals")

    wins = np.zeros((len(VIEWS), len(depths)), dtype=float)
    margins = np.zeros((len(VIEWS), len(depths)), dtype=float)
    max_ms_samples = [[[] for _ in depths] for _ in VIEWS]
    opp_wins: dict[str, np.ndarray] = defaultdict(lambda: np.zeros((len(VIEWS), len(depths)), dtype=float))
    opp_games: dict[str, np.ndarray] = defaultdict(lambda: np.zeros((len(VIEWS), len(depths)), dtype=float))

    for deal in data["rounds"]:
        opp = deal["opponent"]
        by_key = {(row["vision"], row["depthN"]): row for row in deal["cells"]}
        if len(deal["cells"]) != len(keys) or set(by_key) != set(keys):
            raise ValueError(f"{game}: missing or duplicate round cell")
        for vi, v in enumerate(VIEWS):
            for di, d in enumerate(depths):
                row = by_key[(v, d)]
                pair = row["wins"]
                if len(pair) != 2 or any(x not in (0, 1) for x in pair):
                    raise ValueError(f"{game}: invalid win pair")
                w = sum(pair)
                wins[vi, di] += w
                margins[vi, di] += row.get("margin", 0)
                max_ms_samples[vi][di].append(row.get("maxMs", 0))
                opp_wins[opp][vi, di] += w
                opp_games[opp][vi, di] += 2

    total_games = 2 * n_deals
    rates = wins / total_games
    ses = np.sqrt(np.clip(rates * (1.0 - rates), 0.0, 1.0) / total_games)

    n_end = len(data["endgames"])
    if not n_end or len({r["seed"] for r in data["endgames"]}) != n_end:
        raise ValueError(f"{game}: empty or duplicate endgames")
    hits = np.zeros((len(VIEWS), 120), dtype=float)
    for deal in data["endgames"]:
        rows = deal["hits"]
        if len(rows) != len(VIEWS) or any(len(r) != 120 or set(r) - {"0", "1"} for r in rows):
            raise ValueError(f"{game}: invalid endgame bitstring")
        hits += [[int(ch) for ch in r] for r in rows]
    endgame_rates = hits / n_end

    p95_ms = np.array([[np.percentile(samples, 95) for samples in row] for row in max_ms_samples])
    med_ms = np.array([[np.median(samples) for samples in row] for row in max_ms_samples])

    return {
        "depths": depths,
        "n_deals": n_deals,
        "total_games_per_cell": total_games,
        "n_endgames": n_end,
        "rates": rates,
        "ses": ses,
        "margins": margins,
        "endgame_rates": endgame_rates,
        "opp_wins": opp_wins,
        "opp_games": opp_games,
        "p95_ms": p95_ms,
        "med_ms": med_ms,
    }


def style_axis(ax: plt.Axes) -> None:
    ax.grid(True, linestyle="--", linewidth=0.7, color=GRID, zorder=0)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.tick_params(labelsize=9.5)


def plot_strength(directory: Path, loaded: dict[str, dict]) -> None:
    fig, axes = plt.subplots(3, 2, figsize=(15.2, 12.0), gridspec_kw={"width_ratios": [1.18, 1.0]})
    fig.subplots_adjust(left=0.068, right=0.972, top=0.835, bottom=0.060, wspace=0.17, hspace=0.36)

    first_game = loaded[GAMES[0][0]]
    depths = first_game["depths"]
    n_cells_games = first_game["total_games_per_cell"]
    total_rounds = sum(loaded[g]["total_games_per_cell"] * len(loaded[g]["depths"]) * len(VIEWS) for g, _, _ in GAMES)
    total_endgames = sum(loaded[g]["n_endgames"] for g, _, _ in GAMES)

    fig.suptitle(
        "愚者牌庄 AI 策略全维度实测曲线（稠密推演步数 N × 三档信息视野）",
        fontsize=17,
        fontweight="bold",
        color=INK,
        y=0.968,
    )
    fig.text(
        0.5,
        0.930,
        f"全矩阵共 {total_rounds:,} 局换边完整 4 人对局（每格 {n_cells_games} 局，阴影为 ±1 SE 标准误） + "
        f"{total_endgames} 个四手明牌穷举残局（N = 1..120 逐档验证）",
        ha="center",
        fontsize=10.5,
        color=MUTED,
    )

    # Shared clean top legend
    handles = [
        plt.Line2D(
            [0],
            [0],
            color=VIEW_META[v]["color"],
            marker=VIEW_META[v]["marker"],
            linestyle=VIEW_META[v]["ls"],
            linewidth=2.3,
            markersize=6.5,
            label=VIEW_META[v]["label"],
        )
        for v in VIEWS
    ]
    fig.legend(
        handles=handles,
        loc="upper center",
        bbox_to_anchor=(0.5, 0.905),
        ncol=3,
        frameon=True,
        facecolor=BG_AX,
        edgecolor=BORDER,
        fontsize=10.2,
        columnspacing=2.2,
    )

    x_idx = np.arange(len(depths))
    x_end = np.arange(1, 121)

    for row_i, (game, title, ext_name) in enumerate(GAMES):
        info = loaded[game]
        ax_l, ax_r = axes[row_i]
        style_axis(ax_l)
        style_axis(ax_r)

        # ---- Left subplot: Full-Round Win Rate vs Dense N ----
        ax_l.axhline(0.5, color="#94a3b8", linestyle=":", linewidth=1.2, zorder=1)
        y_min_val = float(np.min(info["rates"] - info["ses"]))
        y_max_val = float(np.max(info["rates"] + info["ses"]))
        lo = max(0.35, np.floor((y_min_val - 0.04) * 20) / 20)
        hi = min(1.00, np.ceil((y_max_val + 0.05) * 20) / 20)
        ax_l.set_ylim(lo, hi)

        end_labels: list[tuple[float, str, str]] = []
        for vi, v in enumerate(VIEWS):
            meta = VIEW_META[v]
            y = info["rates"][vi]
            se = info["ses"][vi]
            ax_l.fill_between(x_idx, np.clip(y - se, 0, 1), np.clip(y + se, 0, 1), color=meta["color"], alpha=0.11, zorder=2)
            ax_l.plot(
                x_idx,
                y,
                color=meta["color"],
                marker=meta["marker"],
                linestyle=meta["ls"],
                linewidth=2.3,
                markersize=6.0,
                markeredgecolor="white",
                markeredgewidth=0.7,
                zorder=4,
            )
            end_labels.append((float(y[-1]), f"{y[-1]:.1%}", meta["color"]))

        # De-conflict right-edge N=120 annotations vertically
        end_labels.sort(key=lambda t: t[0])
        min_gap = (hi - lo) * 0.085
        placed_y: list[float] = []
        for raw_y, txt, col in end_labels:
            py = raw_y
            if placed_y and py - placed_y[-1] < min_gap:
                py = placed_y[-1] + min_gap
            py = min(py, hi - (hi - lo) * 0.04)
            placed_y.append(py)
            ax_l.annotate(
                txt,
                xy=(x_idx[-1], raw_y),
                xytext=(x_idx[-1] + 0.24, py),
                fontsize=9.2,
                fontweight="bold",
                color=col,
                va="center",
                ha="left",
                arrowprops={"arrowstyle": "-", "color": col, "lw": 0.7, "alpha": 0.5} if abs(py - raw_y) > 0.004 else None,
            )

        # Annotate N=1 for 'none' vision cleanly to highlight total gain
        y_n1 = float(info["rates"][0, 0])
        ax_l.annotate(
            f"N=1: {y_n1:.1%}",
            xy=(0, y_n1),
            xytext=(0.15, max(lo + (hi - lo) * 0.08, y_n1 - (hi - lo) * 0.16)),
            fontsize=8.6,
            color=VIEW_META["none"]["color"],
            fontweight="bold",
            bbox={"boxstyle": "round,pad=0.22", "fc": "#eff6ff", "ec": "#bfdbfe", "lw": 0.8},
            arrowprops={"arrowstyle": "->", "color": VIEW_META["none"]["color"], "lw": 0.8},
        )

        ax_l.set_xlim(-0.35, len(depths) - 0.15 + 1.05)
        ax_l.set_xticks(x_idx)
        ax_l.set_xticklabels([str(d) for d in depths])
        ax_l.yaxis.set_major_formatter(mtick.PercentFormatter(1.0, decimals=0))
        ax_l.set_ylabel("整局阵营胜率", fontsize=10, fontweight="bold")
        ax_l.set_title(f"{title} — 整局胜率曲线（含外部引擎 {ext_name}）", fontsize=11.5, fontweight="bold", loc="left", pad=8)

        # ---- Right subplot: Exhaustive Endgame Hit Rate (N = 1..120) ----
        ax_r.set_ylim(0.38, 1.04)
        ax_r.set_xlim(1, 125)
        ax_r.set_xticks([1, 16, 32, 48, 64, 80, 96, 120])
        ax_r.yaxis.set_major_formatter(mtick.PercentFormatter(1.0, decimals=0))
        ax_r.set_ylabel("最优首着命中率", fontsize=10, fontweight="bold")
        ax_r.set_title(f"{title} — 残局穷举最优解命中率（{info['n_endgames']} 局）", fontsize=11.5, fontweight="bold", loc="left", pad=8)

        end_r_labels: list[tuple[float, str, str]] = []
        for vi, v in enumerate(VIEWS):
            meta = VIEW_META[v]
            y_e = info["endgame_rates"][vi]
            ax_r.step(
                x_end,
                y_e,
                where="post",
                color=meta["color"],
                linestyle=meta["ls"],
                linewidth=2.3,
                alpha=0.95,
                zorder=4,
            )
            ax_r.scatter([1, 120], [y_e[0], y_e[-1]], color=meta["color"], s=28, zorder=5, edgecolors="white", linewidths=0.6)
            end_r_labels.append((float(y_e[-1]), f"{y_e[-1]:.1%}", meta["color"]))

        # Clean right-edge labels for endgame hit rate at N=120
        if len({round(t[0], 4) for t in end_r_labels}) == 1:
            val0 = end_r_labels[0][0]
            ax_r.text(
                120.0,
                val0 - 0.065,
                f"三视野均 {val0:.1%}",
                fontsize=9.2,
                fontweight="bold",
                color=INK,
                va="top",
                ha="right",
                bbox={"boxstyle": "round,pad=0.25", "fc": "#f1f5f9", "ec": BORDER, "lw": 0.8},
            )
        else:
            # Sort descending and de-conflict downward from top so labels never pile at 100%
            end_r_labels.sort(key=lambda t: t[0], reverse=True)
            placed_r: list[float] = []
            for raw_y, txt, col in end_r_labels:
                py = raw_y
                if placed_r and placed_r[-1] - py < 0.068:
                    py = placed_r[-1] - 0.068
                placed_r.append(py)
                ax_r.text(121.2, py, txt, fontsize=9.1, fontweight="bold", color=col, va="center", ha="left")

        if row_i == 2:
            ax_l.set_xlabel("推演步数上限 N（稠密实测档位）", fontsize=10.5, fontweight="bold", labelpad=6)
            ax_r.set_xlabel("推演步数上限 N（1 至 120 逐档穷举）", fontsize=10.5, fontweight="bold", labelpad=6)

    out_path = directory / "strength.png"
    fig.savefig(out_path, dpi=220, facecolor=BG_FIG)
    plt.close(fig)
    print(f"Saved {out_path}")


def plot_breakdown(directory: Path, loaded: dict[str, dict]) -> None:
    fig, axes = plt.subplots(2, 3, figsize=(15.0, 7.6), gridspec_kw={"height_ratios": [1.35, 1.0]})
    fig.subplots_adjust(left=0.065, right=0.975, top=0.84, bottom=0.095, wspace=0.20, hspace=0.35)

    fig.suptitle(
        "分对手类型胜率拆解（仅记牌视角）与单步决策耗时分布",
        fontsize=16,
        fontweight="bold",
        color=INK,
        y=0.955,
    )
    fig.text(
        0.5,
        0.902,
        "上排：仅记牌视角 (none) 对抗「外部开源强引擎」vs「内置牌桌策略」的胜率随 N 变化曲线；"
        "下排：三种视野下单局最慢单步耗时中位数与 P95（ms）",
        ha="center",
        fontsize=10.2,
        color=MUTED,
    )

    for col_i, (game, title, ext_name) in enumerate(GAMES):
        info = loaded[game]
        depths = info["depths"]
        x_idx = np.arange(len(depths))

        # ---- Top row: Opponent breakdown (none vision) ----
        ax_top = axes[0, col_i]
        style_axis(ax_top)
        ax_top.axhline(0.5, color="#94a3b8", linestyle=":", linewidth=1.1, zorder=1)

        ext_key = next((k for k in info["opp_wins"] if k not in ("table", "aggressive", "cautious")), None)
        opp_series = []
        if ext_key:
            opp_series.append((ext_key, f"外部引擎 ({ext_key})", "#dc2626", "o", "-"))
        if "table" in info["opp_wins"]:
            opp_series.append(("table", "内置标准桌 (table)", "#2563eb", "s", "--"))
        if "aggressive" in info["opp_wins"]:
            opp_series.append(("aggressive", "内置激进桌 (aggressive)", "#059669", "^", "-."))

        for key, lbl, col, mk, ls in opp_series:
            y = info["opp_wins"][key][0] / np.maximum(1, info["opp_games"][key][0])
            ax_top.plot(
                x_idx,
                y,
                color=col,
                marker=mk,
                linestyle=ls,
                linewidth=2.2,
                markersize=5.5,
                markeredgecolor="white",
                markeredgewidth=0.6,
                label=f"{lbl}: {y[-1]:.1%}",
                zorder=4,
            )

        ax_top.set_ylim(0.35, 1.03)
        ax_top.set_xticks(x_idx)
        ax_top.set_xticklabels([str(d) for d in depths], fontsize=8.5)
        ax_top.yaxis.set_major_formatter(mtick.PercentFormatter(1.0, decimals=0))
        ax_top.set_title(title, fontsize=11.5, fontweight="bold", pad=8)
        if col_i == 0:
            ax_top.set_ylabel("仅记牌胜率", fontsize=10, fontweight="bold")
        ax_top.legend(loc="lower right", frameon=True, facecolor=BG_AX, edgecolor=BORDER, fontsize=8.5)

        # ---- Bottom row: Latency vs N (Median + P95 per-game maxMs) ----
        ax_bot = axes[1, col_i]
        style_axis(ax_bot)
        for vi, v in enumerate(VIEWS):
            meta = VIEW_META[v]
            med = info["med_ms"][vi]
            p95 = info["p95_ms"][vi]
            ax_bot.fill_between(x_idx, med, p95, color=meta["color"], alpha=0.10, zorder=2)
            ax_bot.plot(
                x_idx,
                med,
                color=meta["color"],
                marker=meta["marker"],
                linestyle=meta["ls"],
                linewidth=2.0,
                markersize=4.8,
                label=meta["label"],
                zorder=4,
            )
        ax_bot.set_xticks(x_idx)
        ax_bot.set_xticklabels([str(d) for d in depths], fontsize=8.5)
        ax_bot.set_xlabel("推演步数上限 N", fontsize=9.8, fontweight="bold")
        if col_i == 0:
            ax_bot.set_ylabel("单局最慢单步耗时 (ms)\n实线=中位数 · 阴影=P95", fontsize=9.5, fontweight="bold")
        if col_i == 2:
            ax_bot.legend(loc="upper left", frameon=True, facecolor=BG_AX, edgecolor=BORDER, fontsize=8.3)

    out_path = directory / "breakdown.png"
    fig.savefig(out_path, dpi=220, facecolor=BG_FIG)
    plt.close(fig)
    print(f"Saved {out_path}")


def main() -> None:
    configure_fonts()
    directory = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "benchmarks"
    loaded = {game: load_game(directory, game) for game, _, _ in GAMES}
    plot_strength(directory, loaded)
    plot_breakdown(directory, loaded)


if __name__ == "__main__":
    main()
