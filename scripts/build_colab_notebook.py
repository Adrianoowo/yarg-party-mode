"""Build colab/yarg_room_worker.ipynb from the user's original demucs.ipynb."""

import argparse
import base64
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_NB = ROOT / "colab" / "yarg_room_worker.ipynb"


def build_runner_source(cell4_source: str) -> str:
    lines = cell4_source.splitlines()

    # Find where imports start (right after @param header)
    import_idx = next(i for i, l in enumerate(lines) if l.strip() == "import bisect")
    body_lines = lines[import_idx:]
    body = "\n".join(body_lines)

    # Remove unconditional Drive mount in runner (only mount if path uses /content/drive)
    drive_block = '''if not os.path.exists("/content/drive/MyDrive"):
    from google.colab import drive
    drive.mount("/content/drive")'''
    if drive_block not in body:
        raise RuntimeError("Could not find Drive mount block in Cell 4")
    body = body.replace(
        drive_block,
        '''if (str(song_source).startswith("/content/drive") or str(output_folder).startswith("/content/drive")) and not os.path.exists("/content/drive/MyDrive"):
    from google.colab import drive
    drive.mount("/content/drive")''',
        1,
    )

    # Inject structured progress & metadata emitters at each stage
    replacements = [
        (
            'if src_kind in ("url", "search"):',
            '_emit_progress(5, "Resolving & downloading audio...")\nif src_kind in ("url", "search"):',
        ),
        (
            'print("Stage B1: Analyzing tempo (Beat This!), hook preview & leading silence...")',
            '_emit_progress(15, "Analyzing tempo & leading silence...")\n        print("Stage B1: Analyzing tempo (Beat This!), hook preview & leading silence...")',
        ),
        (
            'print(f"Stage B2: Separating \'{track_name}\' with Demucs',
            '_emit_progress(25, f"Separating stems ({effective_model})...")\n    print(f"Stage B2: Separating \'{track_name}\' with Demucs',
        ),
        (
            'print("Stage C: Fetching online metadata & official 512x512 artwork...")',
            '_emit_progress(45, "Fetching metadata & album art...")\n    print("Stage C: Fetching online metadata & official 512x512 artwork...")',
        ),
        (
            'print(f"  [x] Wrote song.ini ({final_artist} - {final_name})")',
            '''if ai_source_tag:
        with open(_ini_path, "r", encoding="utf-8") as _rf:
            _ini_txt = _rf.read()
        _ini_txt = _ini_txt.replace("icon =", "icon = AI", 1)
        if "\\nsource =" not in _ini_txt:
            _ini_txt = _ini_txt.rstrip() + "\\nsource = AI\\n"
        with open(_ini_path, "w", encoding="utf-8") as _wf:
            _wf.write(_ini_txt)
    _emit_meta(final_name, final_artist)
    print(f"  [x] Wrote song.ini ({final_artist} - {final_name})")''',
        ),
        (
            'print("Stage D: Building shared Tempo Map, BEAT track & Song Sections...")',
            '_emit_progress(55, "Building beat map & song sections...")\nprint("Stage D: Building shared Tempo Map, BEAT track & Song Sections...")',
        ),
        (
            'print("Stage E: Running OCTAVE / STRUM AI Starter Chart...")',
            '_emit_progress(68, "Charting Drums, Guitar & Bass (STRUM AI)...")\n    print("Stage E: Running OCTAVE / STRUM AI Starter Chart...")',
        ),
        (
            'print(f"Stage F: Vocals ({vocals_mode})...")',
            '_emit_progress(84, "Generating synced & pitched vocals...")\n    print(f"Stage F: Vocals ({vocals_mode})...")',
        ),
        (
            'print("Stage G: Generating preview Hard/Medium/Easy & Overdrive (notes.mid)...")',
            '_emit_progress(92, "Generating Hard/Medium/Easy & Overdrive...")\n    print("Stage G: Generating preview Hard/Medium/Easy & Overdrive (notes.mid)...")',
        ),
    ]

    for old, new in replacements:
        if old not in body:
            raise RuntimeError(f"Expected marker not found in Cell 4: {old!r}")
        body = body.replace(old, new, 1)

    header = '''"""Standalone subprocess runner for one YARG Room AI job (zero cross-job RAM/VRAM leak)."""
import json as _runner_json
import os as _runner_os
import sys as _runner_sys
from pathlib import Path as _RunnerPath

if len(_runner_sys.argv) < 2:
    raise SystemExit("Usage: rg_step2_runner.py <job_config.json>")

_JOB_CFG = _runner_json.loads(_RunnerPath(_runner_sys.argv[1]).read_text(encoding="utf-8"))

song_source = str(_JOB_CFG.get("song_source", "")).strip()
output_folder = str(_JOB_CFG.get("output_folder", "")).strip()
download_strategy = str(_JOB_CFG.get("download_strategy", "Auto (Multi-Source Fallback — No Cookies First)"))
charter_name = str(_JOB_CFG.get("charter_name", "AI (STRUM)"))
stem_model = str(_JOB_CFG.get("stem_model", "Auto (htdemucs_6s if Keys on, else htdemucs_ft)"))
separation_quality = str(_JOB_CFG.get("separation_quality", "Fast (1 shift)"))
chart_drums = bool(_JOB_CFG.get("chart_drums", True))
chart_guitar = bool(_JOB_CFG.get("chart_guitar", True))
chart_bass = bool(_JOB_CFG.get("chart_bass", True))
chart_keys = bool(_JOB_CFG.get("chart_keys", False))
include_harmonies = bool(_JOB_CFG.get("include_harmonies", False))
vocals_mode = str(_JOB_CFG.get("vocals_mode", "Auto (Apple Music TTML -> MMS-300M -> Whisper)"))
tempo_mode = str(_JOB_CFG.get("tempo_mode", "Auto (Constant if steady, Dynamic if shifting)"))
fetch_metadata_and_sections = bool(_JOB_CFG.get("fetch_metadata_and_sections", True))
add_preview_overdrive_and_diffs = bool(_JOB_CFG.get("add_preview_overdrive_and_diffs", True))
ai_source_tag = bool(_JOB_CFG.get("ai_source_tag", True))

def _emit_progress(pct: int, stage: str):
    print(f"@@YARG_PROGRESS@@{_runner_json.dumps({'progress': int(pct), 'stage': str(stage)})}", flush=True)

def _emit_meta(title: str, artist: str):
    print(f"@@YARG_META@@{_runner_json.dumps({'title': str(title), 'artist': str(artist)})}", flush=True)

'''

    footer = '''
_emit_progress(98, "Packaging song folder...")
'''
    return header + body + footer


def patch_step1_cell(cell2_source: str, runner_b64: str) -> str:
    src = cell2_source
    old_drive = '''if not os.path.exists("/content/drive/MyDrive"):
    from google.colab import drive
    drive.mount("/content/drive")'''
    new_drive = '''skip_drive_mount = True # @param {type:"boolean"}
if not skip_drive_mount and not os.path.exists("/content/drive/MyDrive"):
    from google.colab import drive
    drive.mount("/content/drive")'''
    if old_drive not in src:
        raise RuntimeError("Could not find Step 1 Drive mount block")
    src = src.replace(old_drive, new_drive, 1)

    append_runner = f'''

# Write isolated subprocess runner for Step 5 YARG Room Worker
import base64 as _b64_runner
with open("/tmp/rg_step2_runner.py", "wb") as _rf_out:
    _rf_out.write(_b64_runner.b64decode("{runner_b64}"))
print("🤖 Room Subprocess   : Ready (/tmp/rg_step2_runner.py)")
print("👉 For YARG Room party mode, scroll down and run Step 5 (YARG Room Worker)!")
'''
    return src + append_runner


STEP5_MARKDOWN = """## Step 5. YARG Room AI Worker (Party Queue Mode)

Run this cell after **Step 1** to turn this Colab GPU into an automatic, **1-song-at-a-time** AI chart generator for your YARG room server.

### Why this never runs out of RAM over multi-hour parties
- Each song executes inside a **fresh Python subprocess** (`/tmp/rg_step2_runner.py`). When a song finishes, fails, or is cancelled from `/host`, the Linux kernel immediately reclaims **100% of CPU RAM, PyTorch/ONNX caches, and GPU VRAM**.
- Temporary stems and intermediate audio files are wiped after every job so `/tmp` disk space never fills up.
- Uses an **in-place HTML status panel** so the Colab browser tab never slows down from huge scrollback logs.

### Keeping Colab Awake During the Event
- Keep this Colab tab open in Chrome and add `colab.research.google.com` to **Chrome Settings -> Performance -> Memory Saver -> Always keep these sites active** (or disable Memory Saver).
- If Google disconnects an idle runtime after a long break, simply re-run **Step 1** and **Step 5** — any queued songs on your laptop automatically resume!"""

STEP5_CODE = r"""# @title 5. YARG Room Worker (Subprocess-Isolated, Zero-Leak Party Loop)
# @markdown Paste the `server_url` and `worker_token` shown in your laptop terminal or `/host` page:
server_url = "" # @param {type:"string"}
worker_token = "" # @param {type:"string"}

# @markdown ---
# @markdown ### Party AI Defaults (Speed-First Full Band)
default_charter = "AI (STRUM)" # @param {type:"string"}
separation_quality = "Fast (1 shift)" # @param ["Fast (1 shift)", "Balanced (2 shifts)", "High (5 shifts)"]
chart_drums = True # @param {type:"boolean"}
chart_guitar = True # @param {type:"boolean"}
chart_bass = True # @param {type:"boolean"}
chart_keys = False # @param {type:"boolean"}
include_harmonies = False # @param {type:"boolean"}
vocals_mode = "Auto (Apple Music TTML -> MMS-300M -> Whisper)" # @param ["Auto (Apple Music TTML -> MMS-300M -> Whisper)", "Online Only (TTML / LRCLIB, skip AI align)", "Force AI Align (MMS-300M CTC)", "Force AI Align (Whisper stable-ts)", "STRUM Vocals (Whisper + pYIN)", "Skip Vocals"]
add_preview_overdrive_and_diffs = True # @param {type:"boolean"}
poll_interval_sec = 4 # @param {type:"integer"}

import collections
import glob
import html as _html
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

import requests
from IPython.display import HTML, Javascript, display, update_display

BASE_URL = server_url.strip().rstrip("/")
TOKEN = worker_token.strip()
if not BASE_URL or not TOKEN:
    raise ValueError("Please set both `server_url` and `worker_token` from your YARG laptop /host page.")
if not os.path.exists("/tmp/rg_step2_runner.py") or not os.path.exists("/tmp/rg_studio_engine.py"):
    raise RuntimeError("Run Step 1 (Session Setup) first before starting the YARG Room Worker!")

# Light browser-side keepalive ping so Chrome keeps the Colab tab active
display(Javascript('''
if (!window.__yargKeepAlive) {
  window.__yargKeepAlive = setInterval(() => {
    const btn = document.querySelector("colab-connect-button");
    if (btn && document.visibilityState === "visible") {
      btn.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    }
  }, 45000);
}
'''))

HEADERS = {"Authorization": f"Bearer {TOKEN}"}
WORK_ROOT = Path("/tmp/yarg_worker_jobs")
WORK_ROOT.mkdir(parents=True, exist_ok=True)
START_TS = time.time()
JOBS_DONE = 0
LAST_ERR = ""


def _read_sys_metrics():
    ram_used_mb = 0.0
    ram_total_mb = 0.0
    try:
        mem = {}
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2:
                    mem[parts[0].rstrip(":")] = float(parts[1]) / 1024.0
        ram_total_mb = mem.get("MemTotal", 0.0)
        avail = mem.get("MemAvailable", mem.get("MemFree", 0.0))
        ram_used_mb = max(0.0, ram_total_mb - avail)
    except Exception:
        pass

    gpu_name = ""
    vram_used_mb = 0.0
    vram_total_mb = 0.0
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=3,
        ).strip()
        if out:
            parts = [p.strip() for p in out.splitlines()[0].split(",")]
            if len(parts) >= 3:
                gpu_name = parts[0]
                vram_used_mb = float(parts[1])
                vram_total_mb = float(parts[2])
    except Exception:
        pass

    disk_free_gb = 0.0
    try:
        disk_free_gb = shutil.disk_usage("/tmp").free / (1024 ** 3)
    except Exception:
        pass

    return {
        "gpuName": gpu_name,
        "ramUsedMb": round(ram_used_mb, 1),
        "ramTotalMb": round(ram_total_mb, 1),
        "vramUsedMb": round(vram_used_mb, 1),
        "vramTotalMb": round(vram_total_mb, 1),
        "diskFreeGb": round(disk_free_gb, 2),
        "uptimeSec": int(time.time() - START_TS),
        "jobsCompleted": JOBS_DONE,
    }


def _send_heartbeat(status="idle", current_job_id=""):
    metrics = _read_sys_metrics()
    payload = {"status": status, "currentJobId": current_job_id, **metrics}
    try:
        requests.post(f"{BASE_URL}/api/worker/heartbeat", headers=HEADERS, json=payload, timeout=8)
    except Exception:
        pass
    return metrics


def _cleanup_scratch(job_dir: Path | None = None):
    if job_dir and job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)
    for p in ("/tmp/rg_stems_cache", "/tmp/decoded_demucs_src", "/tmp/padded_demucs_input"):
        shutil.rmtree(p, ignore_errors=True)
    for pat in ("/tmp/allin1_demix_*", "/tmp/allin1_spec_*"):
        for match in glob.glob(pat):
            shutil.rmtree(match, ignore_errors=True)


def _render_dash(state_lbl: str, song_lbl: str, progress: int, stage: str, metrics: dict, logs: collections.deque):
    ram_txt = f"{metrics['ramUsedMb']:.0f} / {metrics['ramTotalMb']:.0f} MB" if metrics.get("ramTotalMb") else "n/a"
    vram_txt = f"{metrics['vramUsedMb']:.0f} / {metrics['vramTotalMb']:.0f} MB" if metrics.get("vramTotalMb") else "n/a"
    log_txt = _html.escape("\n".join(logs)) if logs else "(waiting for job...)"
    html_str = f'''
    <div style="font-family:system-ui,sans-serif;background:#0f1420;color:#eef2ff;padding:16px;border-radius:12px;border:1px solid #27324b;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:16px;">🎸 YARG Room AI Worker — {_html.escape(state_lbl)}</strong>
        <span style="font-size:12px;color:#93c5fd;">Jobs Done: {JOBS_DONE} • Disk Free: {metrics.get('diskFreeGb', 0):.1f} GB</span>
      </div>
      <div style="font-size:13px;color:#cbd5e1;margin-bottom:6px;">
        <b>Server:</b> {_html.escape(BASE_URL)} &nbsp;|&nbsp;
        <b>GPU:</b> {_html.escape(metrics.get('gpuName') or 'CPU')} &nbsp;|&nbsp;
        <b>RAM:</b> {ram_txt} &nbsp;|&nbsp;
        <b>VRAM:</b> {vram_txt}
      </div>
      <div style="font-size:14px;margin:8px 0 4px;"><b>Current:</b> {_html.escape(song_lbl)} ({progress}%) — {_html.escape(stage)}</div>
      <div style="background:#1e293b;height:10px;border-radius:999px;overflow:hidden;margin-bottom:10px;">
        <div style="background:linear-gradient(90deg,#3b82f6,#a855f7);height:100%;width:{max(2, min(100, progress))}%;"></div>
      </div>
      <pre style="margin:0;padding:10px;background:#090d16;border-radius:8px;font-size:11px;max-height:170px;overflow:auto;color:#94a3b8;">{log_txt}</pre>
    </div>
    '''
    update_display(HTML(html_str), display_id="yarg_worker_dash")


display(HTML("<div>Starting YARG Room AI Worker...</div>"), display_id="yarg_worker_dash")
recent_logs = collections.deque(maxlen=28)
last_hb = 0.0

try:
    while True:
        now = time.time()
        if now - last_hb >= 12.0:
            metrics = _send_heartbeat("idle", "")
            _render_dash("IDLE (Polling)", "None", 0, f"Checking queue every {poll_interval_sec}s", metrics, recent_logs)
            last_hb = now

        job = None
        try:
            resp = requests.get(f"{BASE_URL}/api/worker/next", headers=HEADERS, timeout=15)
            if resp.status_code == 200:
                job = resp.json()
            elif resp.status_code != 204:
                recent_logs.append(f"[poll] HTTP {resp.status_code}: {resp.text[:120]}")
        except Exception as poll_err:
            recent_logs.append(f"[poll] Network error: {poll_err}")

        if not job:
            time.sleep(max(2, int(poll_interval_sec)))
            continue

        job_id = job["id"]
        job_dir = WORK_ROOT / job_id
        song_dir = job_dir / "song"
        song_dir.mkdir(parents=True, exist_ok=True)
        cfg_path = job_dir / "job_config.json"

        opts = job.get("options") or {}
        job_cfg = {
            "song_source": job["query"],
            "output_folder": str(song_dir),
            "charter_name": default_charter,
            "stem_model": "Auto (htdemucs_6s if Keys on, else htdemucs_ft)",
            "separation_quality": opts.get("separation_quality", separation_quality),
            "chart_drums": opts.get("chart_drums", chart_drums),
            "chart_guitar": opts.get("chart_guitar", chart_guitar),
            "chart_bass": opts.get("chart_bass", chart_bass),
            "chart_keys": opts.get("chart_keys", chart_keys),
            "include_harmonies": include_harmonies,
            "vocals_mode": opts.get("vocals_mode", vocals_mode),
            "add_preview_overdrive_and_diffs": opts.get("add_preview_overdrive_and_diffs", add_preview_overdrive_and_diffs),
            "ai_source_tag": True,
        }
        cfg_path.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        job_state = {
            "title": job.get("title") or job["query"],
            "artist": job.get("artist") or "",
            "pct": 2,
            "stage": "Launching isolated AI subprocess...",
        }
        recent_logs.clear()
        recent_logs.append(f"[job {job_id[:8]}] Started: {job['query']}")
        metrics = _send_heartbeat("busy", job_id)
        _render_dash("PROCESSING", job_state["title"], job_state["pct"], job_state["stage"], metrics, recent_logs)

        proc = subprocess.Popen(
            [sys.executable, "/tmp/rg_step2_runner.py", str(cfg_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            start_new_session=True,
        )

        cancelled = False
        meta_lock = threading.Lock()

        def _post_progress(pct, stg, t="", a=""):
            try:
                requests.post(
                    f"{BASE_URL}/api/worker/job/{job_id}/progress",
                    headers=HEADERS,
                    json={"progress": pct, "stage": stg, "title": t, "artist": a},
                    timeout=8,
                )
            except Exception:
                pass

        def _reader():
            for raw_line in proc.stdout:
                line = raw_line.rstrip("\r\n")
                if line.startswith("@@YARG_PROGRESS@@"):
                    try:
                        p = json.loads(line[len("@@YARG_PROGRESS@@"):])
                        with meta_lock:
                            job_state["pct"] = int(p.get("progress", job_state["pct"]))
                            job_state["stage"] = str(p.get("stage", job_state["stage"]))
                            pct_val, stg_val = job_state["pct"], job_state["stage"]
                        _post_progress(pct_val, stg_val)
                    except Exception:
                        pass
                elif line.startswith("@@YARG_META@@"):
                    try:
                        m = json.loads(line[len("@@YARG_META@@"):])
                        with meta_lock:
                            job_state["title"] = m.get("title") or job_state["title"]
                            job_state["artist"] = m.get("artist") or job_state["artist"]
                            pct_val, stg_val = job_state["pct"], job_state["stage"]
                            t_val, a_val = job_state["title"], job_state["artist"]
                        _post_progress(pct_val, stg_val, t_val, a_val)
                    except Exception:
                        pass
                elif line.strip():
                    recent_logs.append(line[:180])

        reader_t = threading.Thread(target=_reader, daemon=True)
        reader_t.start()

        try:
            last_status_chk = 0.0
            last_busy_hb = 0.0
            while proc.poll() is None:
                t_now = time.time()
                if t_now - last_status_chk >= 3.0:
                    last_status_chk = t_now
                    try:
                        sr = requests.get(f"{BASE_URL}/api/worker/job/{job_id}/status", headers=HEADERS, timeout=6)
                        if sr.status_code == 200 and sr.json().get("status") == "cancelled":
                            cancelled = True
                            recent_logs.append("[host] Cancelled — terminating subprocess...")
                            os.killpg(proc.pid, signal.SIGTERM)
                            try:
                                proc.wait(timeout=4)
                            except subprocess.TimeoutExpired:
                                os.killpg(proc.pid, signal.SIGKILL)
                            break
                    except Exception:
                        pass

                if t_now - last_busy_hb >= 12.0:
                    last_busy_hb = t_now
                    metrics = _send_heartbeat("busy", job_id)
                    with meta_lock:
                        _render_dash("PROCESSING", job_state["title"], job_state["pct"], job_state["stage"], metrics, recent_logs)

                time.sleep(0.75)

            reader_t.join(timeout=5)
            rc = proc.returncode

            if cancelled:
                recent_logs.append(f"[job {job_id[:8]}] Cancelled cleanly; GPU freed.")
            elif rc != 0:
                err_tail = " | ".join(list(recent_logs)[-4:]) or f"Runner exited with code {rc}"
                requests.post(
                    f"{BASE_URL}/api/worker/job/{job_id}/fail",
                    headers=HEADERS,
                    json={"error": err_tail[:450]},
                    timeout=10,
                )
                recent_logs.append(f"[job {job_id[:8]}] Failed (exit {rc})")
            else:
                _post_progress(99, "Uploading chart to YARG laptop...")
                zip_path = job_dir / "song.zip"
                with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                    for root_p, _, files in os.walk(song_dir):
                        for fn in files:
                            fp = Path(root_p) / fn
                            zf.write(fp, fp.relative_to(song_dir))

                with meta_lock:
                    final_t, final_a = job_state["title"], job_state["artist"]
                up_headers = {
                    **HEADERS,
                    "Content-Type": "application/zip",
                    "X-Song-Title": requests.utils.quote(final_t),
                    "X-Song-Artist": requests.utils.quote(final_a),
                }
                with open(zip_path, "rb") as f_up:
                    up_res = requests.post(
                        f"{BASE_URL}/api/worker/job/{job_id}/upload",
                        headers=up_headers,
                        data=f_up,
                        timeout=300,
                    )
                if not up_res.ok:
                    raise RuntimeError(f"Upload failed HTTP {up_res.status_code}: {up_res.text[:200]}")

                JOBS_DONE += 1
                recent_logs.append(f"[job {job_id[:8]}] Uploaded & installed: {final_a} - {final_t}")
        except Exception as job_err:
            recent_logs.append(f"[error] {job_err}")
            try:
                requests.post(
                    f"{BASE_URL}/api/worker/job/{job_id}/fail",
                    headers=HEADERS,
                    json={"error": str(job_err)[:450]},
                    timeout=10,
                )
            except Exception:
                pass
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except Exception:
                    pass
            _cleanup_scratch(job_dir)
            metrics = _send_heartbeat("idle", "")
            last_hb = time.time()
            _render_dash("IDLE (Polling)", "Last: " + job_state["title"], 100 if not cancelled else 0, "Ready for next song", metrics, recent_logs)
except KeyboardInterrupt:
    _send_heartbeat("offline", "")
    print("\nYARG Room Worker stopped.")
"""


def main():
    parser = argparse.ArgumentParser(description="Build colab/yarg_room_worker.ipynb from a source Demucs/STRUM notebook.")
    parser.add_argument("--src", default=os.environ.get("DEMUCS_SRC_NB", ""), help="Path to source .ipynb (or set DEMUCS_SRC_NB env var)")
    args = parser.parse_args()
    if not args.src:
        raise SystemExit("Usage: python scripts/build_colab_notebook.py --src <path/to/demucs.ipynb> (or set DEMUCS_SRC_NB)")
    src_nb = Path(args.src)
    if not src_nb.is_file():
        raise SystemExit(f"Source notebook not found: {src_nb}")

    nb = json.loads(src_nb.read_text(encoding="utf-8"))
    cell2_src = "".join(nb["cells"][2]["source"])
    cell4_src = "".join(nb["cells"][4]["source"])

    runner_src = build_runner_source(cell4_src)
    # Verify generated runner Python syntax before embedding!
    compile(runner_src, "rg_step2_runner.py", "exec")

    runner_b64 = base64.b64encode(runner_src.encode("utf-8")).decode("ascii")
    patched_step1 = patch_step1_cell(cell2_src, runner_b64)
    # Verify Step 1 code ignoring Colab `!` shell magics
    sanitized_step1 = "\n".join(
        f"pass  # {l}" if l.lstrip().startswith("!") else l
        for l in patched_step1.splitlines()
    )
    compile(sanitized_step1, "step1_cell.py", "exec")

    # Verify Step 5 code compiles cleanly
    step5_sanitized = "\n".join(
        l for l in STEP5_CODE.splitlines()
    )
    compile(step5_sanitized, "step5_cell.py", "exec")

    def to_lines(text: str):
        lines = text.splitlines(keepends=True)
        return lines

    nb["cells"][2]["source"] = to_lines(patched_step1)
    nb["cells"][2]["outputs"] = []
    nb["cells"][2]["execution_count"] = None

    # Remove old Step 5 cells if re-running builder
    nb["cells"] = [
        c for c in nb["cells"]
        if c.get("metadata", {}).get("id") not in ("rg_step5_md", "rg_step5_code")
    ]

    nb["cells"].append({
        "cell_type": "markdown",
        "metadata": {"id": "rg_step5_md"},
        "source": to_lines(STEP5_MARKDOWN),
    })
    nb["cells"].append({
        "cell_type": "code",
        "metadata": {"id": "rg_step5_code", "cellView": "form"},
        "execution_count": None,
        "outputs": [],
        "source": to_lines(STEP5_CODE),
    })

    OUT_NB.parent.mkdir(parents=True, exist_ok=True)
    OUT_NB.write_text(json.dumps(nb, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Built {OUT_NB} successfully ({len(nb['cells'])} cells, runner {len(runner_src)} chars).")


if __name__ == "__main__":
    main()
