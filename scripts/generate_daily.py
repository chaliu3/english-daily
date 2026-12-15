import argparse
import asyncio
import json
import logging
import os
import shutil
import socket
import subprocess
import sys
from datetime import datetime, date
from pathlib import Path
from typing import Any

import edge_tts
from jinja2 import Environment, FileSystemLoader, select_autoescape

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config.json"
TEMPLATES_DIR = BASE_DIR / "templates"
LOGS_DIR = BASE_DIR / "logs"

# MPEG-2 Layer 3 bitrate table (kbps) and sample rate table (Hz)
MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
MPEG2_SAMPLERATES = [22050, 24000, 16000, 0]
MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
MPEG1_SAMPLERATES = [44100, 48000, 32000, 0]


def setup_logging() -> logging.Logger:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    log_file = LOGS_DIR / f"daily_{datetime.now().strftime('%Y-%m-%d')}.log"
    logger = logging.getLogger("english_daily")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
    fh = logging.FileHandler(log_file, encoding="utf-8")
    fh.setFormatter(fmt)
    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(fmt)
    logger.addHandler(fh)
    logger.addHandler(sh)
    return logger


def strip_id3v2(raw: bytes) -> bytes:
    if len(raw) >= 10 and raw[:3] == b"ID3":
        size = (
            ((raw[6] & 0x7F) << 21)
            | ((raw[7] & 0x7F) << 14)
            | ((raw[8] & 0x7F) << 7)
            | (raw[9] & 0x7F)
        )
        return raw[10 + size :]
    return raw


def parse_mp3_info(raw: bytes) -> tuple[bytes, bytes, int, float]:
    """Return (clean_frames_bytes, first_frame_header, frame_size, total_duration_sec)."""
    data = strip_id3v2(raw)
    if len(data) < 4:
        return b"", b"", 0, 0.0

    pos = 0
    first_header = b""
    first_frame_len = 0
    total_dur = 0.0
    valid_chunks: list[bytes] = []

    while pos + 4 <= len(data):
        b0, b1, b2, b3 = data[pos], data[pos + 1], data[pos + 2], data[pos + 3]
        if b0 != 0xFF or (b1 & 0xE0) != 0xE0:
            pos += 1
            continue

        version_bits = (b1 >> 3) & 0x03
        layer_bits = (b1 >> 1) & 0x03
        br_idx = (b2 >> 4) & 0x0F
        sr_idx = (b2 >> 2) & 0x03
        padding = (b2 >> 1) & 0x01

        if layer_bits != 1 or sr_idx == 3 or br_idx in (0, 15):
            pos += 1
            continue

        if version_bits == 3:  # MPEG-1
            bitrate = MPEG1_BITRATES[br_idx] * 1000
            samplerate = MPEG1_SAMPLERATES[sr_idx]
            samples_per_frame = 1152
            frame_len = (144 * bitrate // samplerate) + padding
        else:  # MPEG-2 / 2.5
            bitrate = MPEG2_BITRATES[br_idx] * 1000
            samplerate = MPEG2_SAMPLERATES[sr_idx]
            samples_per_frame = 576
            frame_len = (72 * bitrate // samplerate) + padding

        if pos + frame_len > len(data):
            break

        if not first_header:
            first_header = bytes([b0, b1, b2 & 0xFD, b3])  # ensure padding=0 for silent frame template
            first_frame_len = (72 * bitrate // samplerate) if version_bits != 3 else (144 * bitrate // samplerate)

        valid_chunks.append(data[pos : pos + frame_len])
        total_dur += samples_per_frame / samplerate
        pos += frame_len

    return b"".join(valid_chunks), first_header, first_frame_len, total_dur


def make_silence_bytes(header: bytes, frame_len: int, target_ms: int = 350) -> tuple[bytes, float]:
    if not header or frame_len <= 4:
        return b"", 0.0
    version_bits = (header[1] >> 3) & 0x03
    sr_idx = (header[2] >> 2) & 0x03
    samplerate = MPEG1_SAMPLERATES[sr_idx] if version_bits == 3 else MPEG2_SAMPLERATES[sr_idx]
    samples = 1152 if version_bits == 3 else 576
    frame_dur = samples / samplerate
    count = max(1, round((target_ms / 1000.0) / frame_dur))
    silent_frame = header + (b"\x00" * (frame_len - 4))
    return silent_frame * count, count * frame_dur


async def synthesize_bytes(text: str, voice: str, rate: str = "+0%", retries: int = 3) -> bytes:
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            comm = edge_tts.Communicate(
                text=text,
                voice=voice,
                rate=rate,
                connect_timeout=10,
                receive_timeout=45,
            )
            chunks = []
            async for msg in comm.stream():
                if msg["type"] == "audio":
                    chunks.append(msg["data"])
            raw = b"".join(chunks)
            if len(raw) < 128:
                raise RuntimeError(f"Empty audio returned for voice={voice}")
            return raw
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                await asyncio.sleep(1.5 * attempt)
    raise RuntimeError(f"TTS failed after {retries} attempts ({voice}): {last_err}")


async def ensure_clip(out_path: Path, text: str, voice: str, rate: str = "+0%", force: bool = False, logger: logging.Logger | None = None) -> None:
    if out_path.exists() and out_path.stat().st_size > 256 and not force:
        return
    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw = await synthesize_bytes(text, voice, rate=rate)
    tmp = out_path.with_suffix(".mp3.tmp")
    tmp.write_bytes(raw)
    tmp.replace(out_path)
    if logger:
        logger.info("Synthesized clip: %s (%d bytes)", out_path.name, len(raw))


async def ensure_day_audio(day_data: dict[str, Any], audio_dir: Path, force: bool, logger: logging.Logger) -> list[dict[str, Any]]:
    """Synthesize all audio clips and stitched multi-speaker dialogue for a single day."""
    audio_dir.mkdir(parents=True, exist_ok=True)
    timings_path = audio_dir / "timings.json"
    dialogue_mp3 = audio_dir / "dialogue.mp3"
    speakers_meta = day_data["listening"].get("speakers", {})
    sem = asyncio.Semaphore(4)

    async def limited(coro):
        async with sem:
            return await coro

    # 1. Module 1 Dialogue (multi-speaker stitched MP3 + turn timings)
    if dialogue_mp3.exists() and dialogue_mp3.stat().st_size > 512 and timings_path.exists() and not force:
        turns_out = json.loads(timings_path.read_text(encoding="utf-8"))
    else:
        stitched_parts: list[bytes] = []
        turns_out: list[dict[str, Any]] = []
        cursor = 0.0
        dlg_list = day_data["listening"]["dialogue"]

        raw_turns = await asyncio.gather(
            *[limited(synthesize_bytes(turn["en"], turn["voice"], rate="+0%")) for turn in dlg_list]
        )

        for idx, (turn, raw) in enumerate(zip(dlg_list, raw_turns)):
            clean_bytes, hdr, frame_len, dur = parse_mp3_info(raw)
            if not clean_bytes:
                raise RuntimeError(f"Failed parsing MP3 frames on day {day_data['day']} turn {idx}")

            start_sec = round(cursor, 3)
            end_sec = round(cursor + dur, 3)
            stitched_parts.append(clean_bytes)
            cursor += dur

            if idx < len(dlg_list) - 1:
                sil_bytes, sil_dur = make_silence_bytes(hdr, frame_len, target_ms=340)
                stitched_parts.append(sil_bytes)
                cursor += sil_dur

            sp_info = speakers_meta.get(turn["speaker"], {})
            turns_out.append(
                {
                    "speaker": turn["speaker"],
                    "speaker_label": sp_info.get("name", turn["speaker"]),
                    "en": turn["en"],
                    "zh": turn["zh"],
                    "start_sec": start_sec,
                    "end_sec": end_sec,
                }
            )

        tmp_dlg = dialogue_mp3.with_suffix(".mp3.tmp")
        tmp_dlg.write_bytes(b"".join(stitched_parts))
        tmp_dlg.replace(dialogue_mp3)
        timings_path.write_text(json.dumps(turns_out, ensure_ascii=False, indent=2), encoding="utf-8")
        logger.info("Synthesized dialogue: %s (%.1fs, %d turns)", dialogue_mp3.relative_to(BASE_DIR), cursor, len(turns_out))

    # 2-4. Module 2 Phrases, Module 3 Shadowing & QR, Module 4 Accent Drill (bounded concurrency)
    clip_tasks = []
    for p in day_data["phrases"]:
        clip_tasks.append(limited(ensure_clip(audio_dir / f"phrase_{p['id']}.mp3", p["en"], p["voice"], force=force, logger=logger)))

    for s in day_data["speaking"]["shadowing"]:
        clip_tasks.append(limited(ensure_clip(audio_dir / f"shadow_{s['id']}.mp3", s["en"], s["voice"], force=force, logger=logger)))

    for qr in day_data["speaking"]["quick_response"]:
        clip_tasks.append(limited(ensure_clip(audio_dir / f"qr_{qr['id']}_prompt.mp3", qr["prompt_en"], qr["voice"], force=force, logger=logger)))
        clip_tasks.append(
            limited(
                ensure_clip(
                    audio_dir / f"qr_{qr['id']}_ans.mp3",
                    qr["recommended_answer_en"],
                    "en-US-AndrewNeural",
                    force=force,
                    logger=logger,
                )
            )
        )

    for ac in day_data["accent_drill"]:
        clip_tasks.append(
            limited(
                ensure_clip(
                    audio_dir / f"accent_{ac['id']}.mp3",
                    ac["en"],
                    ac["voice"],
                    rate=ac.get("rate", "+0%"),
                    force=force,
                    logger=logger,
                )
            )
        )

    await asyncio.gather(*clip_tasks)
    return turns_out


def find_git_executable() -> str | None:
    found = shutil.which("git")
    if found:
        return found
    local_app = os.environ.get("LOCALAPPDATA", "")
    candidates = [
        r"C:\Program Files\Git\cmd\git.exe",
        r"C:\Program Files\Git\bin\git.exe",
        r"C:\Program Files (x86)\Git\cmd\git.exe",
    ]
    if local_app:
        candidates.append(str(Path(local_app) / "Microsoft" / "WinGet" / "Links" / "git.exe"))
        winget_pkgs = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_pkgs.exists():
            for match in winget_pkgs.glob("Git.MinGit*/cmd/git.exe"):
                candidates.append(str(match))
    for c in candidates:
        if Path(c).exists():
            return c
    return None


def apply_windows_proxy_env(env: dict[str, str]) -> None:
    """Propagate active Windows system proxy to git subprocesses when reachable."""
    if env.get("HTTPS_PROXY") or env.get("https_proxy"):
        return
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except OSError:
        return

    if not enabled or not server:
        return

    proxy_addr = str(server).strip()
    if "=" in proxy_addr:
        parts = dict(item.split("=", 1) for item in proxy_addr.split(";") if "=" in item)
        proxy_addr = parts.get("https") or parts.get("http") or ""
    proxy_addr = proxy_addr.removeprefix("http://").removeprefix("https://").strip()
    if ":" not in proxy_addr:
        return

    host, port_str = proxy_addr.rsplit(":", 1)
    try:
        with socket.create_connection((host, int(port_str)), timeout=0.4):
            pass
    except OSError:
        return

    proxy_url = f"http://{proxy_addr}"
    env["HTTP_PROXY"] = proxy_url
    env["HTTPS_PROXY"] = proxy_url


def git_commit_and_push(config: dict[str, Any], unlocked_count: int, today_str: str, logger: logging.Logger) -> None:
    git_bin = find_git_executable()
    if not git_bin:
        logger.warning("Git not found in PATH or Program Files; skipping auto-push. Run scripts/setup_github.ps1 after installing Git.")
        return

    if not (BASE_DIR / ".git").exists():
        logger.warning(".git repository not initialized yet; skipping auto-push.")
        return

    remote_name = config.get("git_remote", "origin")
    branch_name = config.get("git_branch", "main")

    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    apply_windows_proxy_env(env)
    no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    check_remote = subprocess.run(
        [git_bin, "remote", "get-url", remote_name],
        cwd=BASE_DIR,
        capture_output=True,
        text=True,
        env=env,
        creationflags=no_window,
    )
    if check_remote.returncode != 0:
        logger.warning("Git remote '%s' is not configured; skipping auto-push.", remote_name)
        return

    subprocess.run([git_bin, "add", "-A"], cwd=BASE_DIR, check=True, capture_output=True, text=True, env=env, creationflags=no_window)
    diff_check = subprocess.run([git_bin, "diff", "--cached", "--quiet"], cwd=BASE_DIR, capture_output=True, text=True, env=env, creationflags=no_window)
    if diff_check.returncode == 0:
        logger.info("No git changes to commit.")
    else:
        msg = f"chore: update daily English training Day {unlocked_count:02d} ({today_str})"
        subprocess.run([git_bin, "commit", "-m", msg], cwd=BASE_DIR, check=True, capture_output=True, text=True, env=env, creationflags=no_window)

    push_res = subprocess.run(
        [git_bin, "push", remote_name, branch_name],
        cwd=BASE_DIR,
        capture_output=True,
        text=True,
        env=env,
        creationflags=no_window,
    )
    if push_res.returncode != 0:
        err_msg = (push_res.stderr or push_res.stdout).strip()
        logger.error("git push failed: %s", err_msg)
    else:
        logger.info("Successfully pushed updates to %s/%s.", remote_name, branch_name)


async def run_generation(args: argparse.Namespace) -> None:
    logger = setup_logging()
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    curriculum = json.loads((BASE_DIR / config["curriculum_path"]).read_text(encoding="utf-8"))

    total_days = min(int(config.get("total_days", 30)), len(curriculum["days"]))
    start_dt = date.fromisoformat(config["start_date"])
    today_dt = datetime.now().date()
    today_str = today_dt.isoformat()

    elapsed = (today_dt - start_dt).days + 1
    recommended_day_num = max(1, min(total_days, elapsed))
    unlock_all = bool(config.get("unlock_all", False))

    if args.unlock_days is not None:
        unlocked_count = max(1, min(total_days, args.unlock_days))
    elif unlock_all:
        unlocked_count = total_days
    else:
        unlocked_count = recommended_day_num

    logger.info("Running generator for %s | start_date=%s | unlocking Day 1..%d", today_str, start_dt, unlocked_count)

    output_dir = BASE_DIR / config.get("output_dir", "docs")
    days_out_dir = output_dir / "days"
    audio_root = output_dir / "audio"
    days_out_dir.mkdir(parents=True, exist_ok=True)
    audio_root.mkdir(parents=True, exist_ok=True)
    (output_dir / ".nojekyll").touch()

    from datetime import timedelta

    unlocked_days: list[dict[str, Any]] = []
    timings_by_day: dict[int, list[dict[str, Any]]] = {}

    for idx in range(unlocked_count):
        day_item = dict(curriculum["days"][idx])
        unlock_dt = start_dt + timedelta(days=idx)
        day_item["unlock_date"] = unlock_dt.isoformat()
        unlocked_days.append(day_item)

        day_audio_dir = audio_root / f"day-{day_item['day']:02d}"
        turns = await ensure_day_audio(day_item, day_audio_dir, force=args.force_audio, logger=logger)
        timings_by_day[day_item["day"]] = turns

    env = Environment(
        loader=FileSystemLoader(str(TEMPLATES_DIR)),
        autoescape=select_autoescape(["html", "xml"]),
    )
    asset_version = today_str.replace("-", "") + "_" + str(unlocked_count)

    recommended_day = unlocked_days[min(recommended_day_num, len(unlocked_days)) - 1] if unlocked_days else None

    # Render index.html
    index_tpl = env.get_template("index.html.j2")
    index_html = index_tpl.render(
        meta=curriculum["meta"],
        total_days=total_days,
        unlocked_days=unlocked_days,
        latest_day=unlocked_days[-1] if unlocked_days else None,
        recommended_day=recommended_day,
        unlock_all=unlock_all,
        remaining_days=max(0, total_days - len(unlocked_days)),
        today_str=today_str,
        asset_version=asset_version,
    )
    (output_dir / "index.html").write_text(index_html, encoding="utf-8")
    logger.info("Rendered %s", (output_dir / "index.html").relative_to(BASE_DIR))

    # Render each unlocked day page (so every drawer includes newly unlocked days)
    day_tpl = env.get_template("day.html.j2")
    for idx, day_item in enumerate(unlocked_days):
        prev_day = unlocked_days[idx - 1] if idx > 0 else None
        next_day = unlocked_days[idx + 1] if idx + 1 < len(unlocked_days) else None
        turns = timings_by_day[day_item["day"]]
        fallback_text = " ".join(t["en"] for t in turns)

        html = day_tpl.render(
            day=day_item,
            total_days=total_days,
            unlocked_days=unlocked_days,
            unlock_all=unlock_all,
            prev_day=prev_day,
            next_day=next_day,
            dialogue_turns=turns,
            dialogue_fallback_text=fallback_text,
            asset_version=asset_version,
        )
        out_html = days_out_dir / f"day-{day_item['day']:02d}.html"
        out_html.write_text(html, encoding="utf-8")

    logger.info("Rendered %d day pages under docs/days/.", len(unlocked_days))

    if config.get("git_auto_push", False) and not args.no_push:
        git_commit_and_push(config, unlocked_count, today_str, logger)
    else:
        logger.info("Git auto-push skipped (git_auto_push=%s, --no-push=%s).", config.get("git_auto_push"), args.no_push)


def main() -> None:
    parser = argparse.ArgumentParser(description="Daily Southeast Asia English Training Site Generator")
    parser.add_argument("--unlock-days", type=int, default=None, help="Override unlocked day count (1..30)")
    parser.add_argument("--force-audio", action="store_true", help="Force regenerate existing MP3 audio files")
    parser.add_argument("--no-push", action="store_true", help="Skip git commit & push")
    args = parser.parse_args()
    asyncio.run(run_generation(args))


if __name__ == "__main__":
    main()
