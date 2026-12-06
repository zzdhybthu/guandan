#!/usr/bin/env python3
"""
Generate a unified, studio-mastered 欢乐斗地主-style Mandarin voice pack
(`public/assets/voices/*.mp3`) using Microsoft Edge Neural TTS + ffmpeg DSP mastering.

Run via:
  npm run art:voices
"""
import asyncio
import glob
import os
import subprocess
import tempfile
import edge_tts

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.path.join(ROOT_DIR, "public", "assets", "voices")
os.makedirs(OUT_DIR, exist_ok=True)

# Unified bright, playful, energetic game-announcer voice (matching classic 欢乐斗地主 vibe)
VOICE_ID = "zh-CN-XiaoyiNeural"

# Studio game-voice mastering chain:
# - trim leading/trailing dead air
# - remove muddy sub-110Hz rumble
# - crisp 3.2kHz vocal presence boost
# - punchy broadcast dynamics compression
# - uniform -14 LUFS loudness normalization
MASTER_AF = (
    "silenceremove=start_periods=1:start_threshold=-42dB"
    ":stop_periods=-1:stop_duration=0.10:stop_threshold=-42dB,"
    "highpass=f=110,"
    "equalizer=f=3200:t=q:w=1.2:g=3.5,"
    "acompressor=threshold=-16dB:ratio=3.5:attack=5:release=60,"
    "loudnorm=I=-14:TP=-1.5:LRA=7"
)

# (filename, rate, pitch, text)
CLIPS = [
    # ===== Action & Pass Callouts =====
    ("pass_1.mp3", "+20%", "+6Hz", "不要！"),
    ("pass_2.mp3", "+20%", "+6Hz", "要不起！"),
    ("pass_3.mp3", "+22%", "+8Hz", "过！"),
    ("beat_1.mp3", "+22%", "+10Hz", "管上！"),
    ("beat_2.mp3", "+22%", "+10Hz", "压死！"),
    ("beat_3.mp3", "+22%", "+10Hz", "大你！"),

    # ===== Combo Callouts =====
    ("straight.mp3", "+20%", "+10Hz", "顺子！"),
    ("double_straight.mp3", "+20%", "+10Hz", "连对！"),
    ("triple_one.mp3", "+20%", "+8Hz", "三带一！"),
    ("triple_pair.mp3", "+20%", "+8Hz", "三带二！"),
    ("airplane.mp3", "+22%", "+12Hz", "飞机！"),
    ("four_two.mp3", "+20%", "+8Hz", "四带二！"),
    ("bomb.mp3", "+22%", "+12Hz", "炸弹！"),
    ("rocket.mp3", "+22%", "+14Hz", "王炸！"),
    ("straight_flush.mp3", "+20%", "+12Hz", "同花顺！"),
    ("last_one.mp3", "+18%", "+10Hz", "我就一张牌了！"),
    ("last_two.mp3", "+18%", "+10Hz", "我就两张牌了！"),

    # ===== Classic 欢乐斗地主 Quick Chat & Meme Lines =====
    ("emote_cappuccino.mp3", "+14%", "+8Hz", "给阿姨倒一杯卡布奇诺！"),
    ("emote_hurry.mp3", "+16%", "+6Hz", "快点儿吧，我等到花儿都谢了！"),
    ("emote_praise.mp3", "+16%", "+8Hz", "你的牌打得也太好了！"),
    ("emote_cooperate.mp3", "+14%", "+8Hz", "和你合作真是太愉快了！"),
    ("emote_fight_dawn.mp3", "+16%", "+8Hz", "不要走，决战到天亮！"),
    ("emote_mercy.mp3", "+14%", "+8Hz", "手下留情，别再压我啦！"),
]


async def synth_standard(tmp_dir: str, fname: str, rate: str, pitch: str, text: str) -> None:
    raw = os.path.join(tmp_dir, f"raw_{fname}")
    dst = os.path.join(OUT_DIR, fname)
    await edge_tts.Communicate(text=text, voice=VOICE_ID, rate=rate, pitch=pitch).save(raw)
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", raw, "-af", MASTER_AF, "-b:a", "128k", dst],
        check=True,
    )
    print(f"  OK {fname:24s} ({os.path.getsize(dst):6d} B) <- {text}")


async def synth_dedede(tmp_dir: str) -> None:
    """
    Build the iconic rhythmic bouncy '嘚嘚嘚嘚嘚嘚嘚！' taunt clip by slicing a crisp
    single '嘚！' vocal hit and applying a cheeky rising melodic cadence with ffmpeg DSP.
    """
    raw = os.path.join(tmp_dir, "syll_dei_raw.mp3")
    clean = os.path.join(tmp_dir, "syll_dei.wav")
    await edge_tts.Communicate(text="嘚！", voice=VOICE_ID, rate="+18%", pitch="+10Hz").save(raw)
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-i", raw,
            "-af", "silenceremove=start_periods=1:start_threshold=-38dB,areverse,"
                   "silenceremove=start_periods=1:start_threshold=-38dB,areverse,"
                   "atrim=0:0.145,afade=t=out:st=0.115:d=0.03",
            "-ar", "44100", clean,
        ],
        check=True,
    )

    semitones = [0.0, 0.8, 0.0, 1.2, 0.5, 1.8, 1.0, 2.4, 3.2]
    parts = []
    for idx, st in enumerate(semitones):
        ratio = 2.0 ** (st / 12.0)
        p_wav = os.path.join(tmp_dir, f"dede_{idx}.wav")
        dur = 0.122 if idx < 7 else (0.115 if idx == 7 else 0.165)
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error", "-i", clean,
                "-af", f"asetrate=44100*{ratio:.4f},aresample=44100,atempo={1.10 / ratio:.4f},atrim=0:{dur}",
                p_wav,
            ],
            check=True,
        )
        parts.append(p_wav)

    concat_list = os.path.join(tmp_dir, "dede_concat.txt")
    with open(concat_list, "w") as f:
        for p in parts:
            f.write(f"file '{p}'\n")

    dst = os.path.join(OUT_DIR, "emote_dedede.mp3")
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat_list,
            "-af", "highpass=f=110,equalizer=f=3200:t=q:w=1.2:g=3.5,"
                   "acompressor=threshold=-16dB:ratio=3.5:attack=5:release=60,"
                   "loudnorm=I=-14:TP=-1.5:LRA=7",
            "-b:a", "128k", dst,
        ],
        check=True,
    )
    print(f"  OK {'emote_dedede.mp3':24s} ({os.path.getsize(dst):6d} B) <- [rhythmic bouncy dedede]")


async def main() -> None:
    # Remove any old voice files so directory stays clean
    for old in glob.glob(os.path.join(OUT_DIR, "*.mp3")):
        os.remove(old)

    print(f"Building {len(CLIPS) + 1} unified 欢乐斗地主-style studio voice clips into {OUT_DIR}...")
    with tempfile.TemporaryDirectory() as tmp_dir:
        sem = asyncio.Semaphore(4)

        async def worker(clip):
            async with sem:
                await synth_standard(tmp_dir, *clip)

        await asyncio.gather(*(worker(c) for c in CLIPS), synth_dedede(tmp_dir))

    all_mp3 = sorted(glob.glob(os.path.join(OUT_DIR, "*.mp3")))
    total_kb = sum(os.path.getsize(p) for p in all_mp3) / 1024.0
    print(f"Done! {len(all_mp3)} clips ready ({total_kb:.1f} KB total).")


if __name__ == "__main__":
    asyncio.run(main())
