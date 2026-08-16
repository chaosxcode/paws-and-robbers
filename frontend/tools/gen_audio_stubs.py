#!/usr/bin/env python3
"""
gen_audio_stubs.py  --  SILENT but VALID/decodable audio stubs for "Paws & Robbers".

Writes every SFX + music file the game loads, at the exact .mp3 path, so the real
audio drop later is a pure file-replacement. Idempotent: re-running overwrites.

Strategy:
  * If ffmpeg is available -> encode two canonical silent MP3s (short 0.25s,
    long 1.0s) via  anullsrc  and copy them to every target path.
  * If ffmpeg is ABSENT    -> write minimal, valid silent WAV bytes to each .mp3
    path (permitted fallback; the game's audio manager catches decode errors).

Run:  python3 gen_audio_stubs.py
"""
import os
import struct
import shutil
import subprocess
import tempfile

GAME_ROOT = "/home/x/Desktop/heist/game"
ASSETS    = os.path.join(GAME_ROOT, "public", "assets")
SFX_DIR   = os.path.join(ASSETS, "sfx")
MUSIC_DIR = os.path.join(ASSETS, "music")
FONTS_DIR = os.path.join(ASSETS, "fonts")

SHORT = 0.25   # one-shots
LONG  = 1.0    # loops + music

# --------------------------------------------------------------------------- #
# Manifests
# --------------------------------------------------------------------------- #
SFX = [
    "ui_tap", "ui_spin_press", "ui_toggle",
    "reel_churn_loop", "reel_stop", "reel_stop_final",
    "antic_riser", "antic_stop_gold",
    "scatter_land", "scatter_trigger",
    "coin_land", "coin_lock", "medal_land",
    "vault_trigger_burst", "vault_reveal", "vault_reset_relief",
    "vault_tension_last", "vault_heartbeat_loop",
    "crew_doubler", "crew_payer", "crew_collector",
    "jackpot_mini", "jackpot_minor", "jackpot_major", "jackpot_grand",
    "win_tease", "win_nice", "win_big", "win_mega", "win_epic", "win_legend_loop",
    "countup_tick", "countup_lock",
    "fs_start", "fs_mult_up", "fs_retrigger", "fs_end",
    "near_miss_deflate", "getaway_tick", "getaway_full",
]

MUSIC = [
    "bgm_base", "bgm_base_hot", "bgm_tension", "bgm_vault",
    "bgm_fs", "bgm_choir_riser", "bgm_celebration",
]


def duration_for(stem):
    """Loops (and the explicitly-named _loop tracks) run 1.0s; the rest 0.25s."""
    return LONG if stem.endswith("_loop") else SHORT


# --------------------------------------------------------------------------- #
# Silent-audio byte builders
# --------------------------------------------------------------------------- #
def silent_wav_bytes(duration, rate=44100):
    """Minimal valid mono 16-bit PCM WAV of pure silence."""
    n_channels, bits = 1, 16
    n_samples = int(rate * duration)
    data = b"\x00" * (n_samples * n_channels * (bits // 8))
    byte_rate = rate * n_channels * (bits // 8)
    block_align = n_channels * (bits // 8)
    header = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, n_channels, rate,
                                    byte_rate, block_align, bits)
    header += b"data" + struct.pack("<I", len(data))
    return header + data


def ffmpeg_silent_mp3(ffmpeg, duration, out_path):
    subprocess.run(
        [ffmpeg, "-y", "-loglevel", "error",
         "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
         "-t", f"{duration}", "-q:a", "9", out_path],
        check=True,
    )


def build_canonical():
    """Return {SHORT: bytes, LONG: bytes} plus a human-readable method label."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        with tempfile.TemporaryDirectory() as td:
            short_p = os.path.join(td, "s.mp3")
            long_p = os.path.join(td, "l.mp3")
            ffmpeg_silent_mp3(ffmpeg, SHORT, short_p)
            ffmpeg_silent_mp3(ffmpeg, LONG, long_p)
            with open(short_p, "rb") as f:
                sb = f.read()
            with open(long_p, "rb") as f:
                lb = f.read()
        return {SHORT: sb, LONG: lb}, "mp3 (ffmpeg anullsrc)"
    # fallback: valid silent WAV bytes under the .mp3 extension
    return {SHORT: silent_wav_bytes(SHORT), LONG: silent_wav_bytes(LONG)}, \
        "wav-bytes fallback (ffmpeg absent)"


def write_file(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


# --------------------------------------------------------------------------- #
def main():
    canonical, method = build_canonical()
    print(f"[audio] method: {method}")

    n_sfx = 0
    for stem in SFX:
        dur = duration_for(stem)
        write_file(os.path.join(SFX_DIR, f"{stem}.mp3"), canonical[dur])
        n_sfx += 1

    n_music = 0
    for stem in MUSIC:
        write_file(os.path.join(MUSIC_DIR, f"{stem}.mp3"), canonical[LONG])
        n_music += 1

    # fonts placeholder -- real fonts arrive with the art drop
    os.makedirs(FONTS_DIR, exist_ok=True)
    gitkeep = os.path.join(FONTS_DIR, ".gitkeep")
    with open(gitkeep, "wb") as f:
        f.write(b"")

    # sanity: every file non-empty
    bad = []
    for stem in SFX:
        p = os.path.join(SFX_DIR, f"{stem}.mp3")
        if os.path.getsize(p) == 0:
            bad.append(p)
    for stem in MUSIC:
        p = os.path.join(MUSIC_DIR, f"{stem}.mp3")
        if os.path.getsize(p) == 0:
            bad.append(p)
    assert not bad, f"empty audio files produced: {bad}"

    print("\n=== gen_audio_stubs summary ===")
    print(f"  sfx  : {n_sfx}")
    print(f"  music: {n_music}")
    print(f"  fonts/.gitkeep created")
    print(f"  short stub: {len(canonical[SHORT]):,} B   long stub: {len(canonical[LONG]):,} B")
    print("done.")


if __name__ == "__main__":
    main()
