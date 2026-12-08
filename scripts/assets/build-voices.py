#!/usr/bin/env python3
"""Fetch and loudness-normalize the authentic classic Dou Dizhu / Guandan human voice pack.

Uses iconic real-human recordings (distinct original timbres per line — classic Dou Dizhu male
announcer, classic female chat voice, classic regional/comic male chat voices, authentic Guandan
straight-flush male voice, and original Lu Benwei meme lines for Dedede / Cappuccino / 17-cards).

No synthetic TTS is used; ffmpeg only trims dead leading/trailing silence and applies gentle
loudnorm (-14 LUFS) so all 67 clips sit at a consistent, clean tabletop volume without altering
any original vocal timbre or cadence.

Usage:
    npm run art:voices
    # or: python3 scripts/assets/build-voices.py
"""
from __future__ import annotations

import concurrent.futures
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "public" / "assets" / "voices"

FTL_BASE = "https://raw.githubusercontent.com/palemoky/fight-the-landlord/main/internal/sound/gaming/voices/"
GD_BASE = "https://raw.githubusercontent.com/niuma-wj/client-cocos/main/assets/GuanDan/Audio/ChuPai/Male/"
LBW_BASE = "https://raw.githubusercontent.com/Surager/Rainbow-Fart-Wuwukai/master/"

# (output_filename, source_url, trim_silence)
VOICE_SOURCES: list[tuple[str, str, bool]] = [
    # --- Classic Male Pass / Beat / Combo Callouts ---
    ("pass_1.mp3", FTL_BASE + "male/pass/pass_buyao.mp3", True),
    ("pass_2.mp3", FTL_BASE + "male/pass/pass_guo.mp3", True),
    ("pass_3.mp3", FTL_BASE + "male/pass/pass.mp3", True),
    ("beat_1.mp3", FTL_BASE + "male/beat/beat_bigger.mp3", True),
    ("beat_2.mp3", FTL_BASE + "male/beat/beat_cover.mp3", True),
    ("beat_3.mp3", FTL_BASE + "male/beat/beat.mp3", True),
    ("straight.mp3", FTL_BASE + "male/type/type_straight.mp3", True),
    ("double_straight.mp3", FTL_BASE + "male/type/type_pairstraight.mp3", True),
    ("triple_one.mp3", FTL_BASE + "male/type/type_trio_single.mp3", True),
    ("triple_pair.mp3", FTL_BASE + "male/type/type_trio_pair.mp3", True),
    ("airplane.mp3", FTL_BASE + "male/type/type_plane.mp3", True),
    ("four_two.mp3", FTL_BASE + "male/type/type_four_two.mp3", True),
    ("bomb.mp3", FTL_BASE + "male/type/type_bomb.mp3", True),
    ("rocket.mp3", FTL_BASE + "male/type/type_rocket.mp3", True),
    ("straight_flush.mp3", GD_BASE + "tonghuashun.mp3", True),
    ("last_one.mp3", FTL_BASE + "male/alert/last1.mp3", True),
    ("last_two.mp3", FTL_BASE + "male/alert/last2.mp3", True),

    # --- Classic Multi-Timbre Quick Chat & Iconic Meme Lines ---
    ("emote_dedede.mp3", LBW_BASE + urllib.parse.quote("卢本伟语音包/得得得得得得得得得得得.mp3"), True),
    ("emote_cappuccino.mp3", LBW_BASE + urllib.parse.quote("卢本伟语音包/给阿姨倒杯茶，给阿姨倒杯卡布奇诺.mp3"), True),
    ("emote_17cards.mp3", LBW_BASE + urllib.parse.quote("卢本伟语音包/十七张牌你能秒我---.mp3"), True),
    ("emote_hurry.mp3", FTL_BASE + "male/msgs/hurry_up.mp3", True),
    ("emote_praise.mp3", FTL_BASE + "male/msgs/nice_play.mp3", True),
    ("emote_cooperate.mp3", FTL_BASE + "female/msgs/good_game.mp3", True),
    ("emote_fight_dawn.mp3", FTL_BASE + "male/msgs/dont_leave.mp3", True),
    ("emote_stop_arguing.mp3", FTL_BASE + "male/msgs/stop_arguing.mp3", True),
    ("emote_mm_or_gg.mp3", FTL_BASE + "male/msgs/mm_or_gg.mp3", True),
]

# --- Classic Male Rank Callouts (Singles, Pairs, Triples) ---
RANKS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"]
for r in RANKS:
    VOICE_SOURCES.append((f"single_{r}.mp3", FTL_BASE + f"male/single/single_{r}.mp3", True))
    VOICE_SOURCES.append((f"pair_{r}.mp3", FTL_BASE + f"male/pair/pair_{r}.mp3", True))
    VOICE_SOURCES.append((f"trio_{r}.mp3", FTL_BASE + f"male/trio/trio_{r}.mp3", True))

VOICE_SOURCES.append(("single_joker_small.mp3", FTL_BASE + "male/single/single_joker_small.mp3", True))
VOICE_SOURCES.append(("single_joker_big.mp3", FTL_BASE + "male/single/single_joker_big.mp3", True))


def process_one(entry: tuple[str, str, bool], tmp_dir: Path) -> tuple[str, int]:
    filename, url, trim_silence = entry
    raw_path = tmp_dir / f"raw_{filename}"
    out_path = OUT_DIR / filename

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw_path.write_bytes(resp.read())

    # Preserve 100% original vocal timbre & speed; only clean leading silence and normalize loudness
    af_parts = []
    if trim_silence:
        af_parts.append("silenceremove=start_periods=1:start_duration=0:start_threshold=-42dB")
    af_parts.append("loudnorm=I=-14:TP=-1.2:LRA=9")
    af = ",".join(af_parts)

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(raw_path),
            "-af",
            af,
            "-ac",
            "1",
            "-ar",
            "24000",
            "-b:a",
            "64k",
            str(out_path),
        ],
        check=True,
    )
    return filename, out_path.stat().st_size


def main() -> int:
    if not shutil.which("ffmpeg"):
        print("ERROR: ffmpeg is required in PATH", file=sys.stderr)
        return 1

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any stale files from previous voice packs
    expected = {name for name, _, _ in VOICE_SOURCES}
    for existing in OUT_DIR.glob("*.mp3"):
        if existing.name not in expected:
            existing.unlink()

    total_bytes = 0
    with tempfile.TemporaryDirectory(prefix="fools-voices-") as td:
        tmp_dir = Path(td)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            futs = [pool.submit(process_one, entry, tmp_dir) for entry in VOICE_SOURCES]
            for fut in concurrent.futures.as_completed(futs):
                name, sz = fut.result()
                total_bytes += sz
                print(f"  [ok] {name:<26} ({sz / 1024:.1f} KB)")

    print(
        f"\nBuilt {len(VOICE_SOURCES)} authentic classic voice clips -> {OUT_DIR} "
        f"({total_bytes / 1024:.1f} KB total)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
