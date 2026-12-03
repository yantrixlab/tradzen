"""Download Dukascopy 1-minute BID candles (public .bi5 files, data only) for the AI plan, resumable.

  python tools/fetch_dukascopy.py [folder]        default folder: backend/data/dukascopy

Order: D1 = fill the gaps of Dec 2025 - Nov 2026, then D2 = Jan 2024 - Nov 2025. Weekdays only, 8 pairs.
Days are spread over each range (not in calendar order), so a partial download still covers every month.
Files already on disk are skipped; days the server says do not exist (404: holiday) are remembered in missing.txt.
Safe to stop and start again. Progress goes to progress.txt in the folder.
"""
from __future__ import annotations

import datetime as dt
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PAIRS = ("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "EURJPY", "GBPJPY", "EURGBP")
RANGES = {"D1": (dt.date(2025, 12, 1), dt.date(2026, 11, 27)), "D2": (dt.date(2024, 1, 1), dt.date(2025, 11, 30))}
def already_running() -> bool:
    """True if another copy of this downloader is running (two copies slow the server and can damage files). Windows only; elsewhere assumes not."""
    import os
    import subprocess
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-Command",
                            "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*fetch_dukascopy*' -and $_.Name -like 'python*' } | ForEach-Object { $_.ProcessId }"],
                           capture_output=True, text=True, timeout=60)
    except Exception:
        return False
    mine = {os.getpid(), os.getppid()}
    return any(p.isdigit() and int(p) not in mine for p in r.stdout.split())


if already_running():
    print("The downloader is already running in another window. Not starting a second copy.")
    sys.exit(0)

out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "data" / "dukascopy"
out.mkdir(parents=True, exist_ok=True)
MISS_FILE, LOG = out / "missing.txt", out / "progress.txt"
MISSING = set(MISS_FILE.read_text().split()) if MISS_FILE.exists() else set()


def jobs_for(a: dt.date, b: dt.date):
    week = sorted((a + dt.timedelta(i) for i in range((b - a).days + 1) if (a + dt.timedelta(i)).weekday() < 5),
                  key=lambda d: (d.toordinal() * 0.6180339887) % 1)
    return [(p, d) for d in week for p in PAIRS]


def name(job):
    return f"{job[0]}_{job[1]:%Y%m%d}"


def get(job):
    path = out / f"{name(job)}.bi5"
    if path.exists() or name(job) in MISSING:
        return
    pair, d = job
    url = f"https://datafeed.dukascopy.com/datafeed/{pair}/{d.year}/{d.month - 1:02d}/{d.day:02d}/BID_candles_min_1.bi5"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=60) as r:
            data = r.read()
        tmp = path.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(path)                     # a half-written file never looks finished
        time.sleep(0.3)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            MISSING.add(name(job))
            with MISS_FILE.open("a") as f:
                f.write(name(job) + "\n")
        time.sleep(3)
    except Exception:
        time.sleep(3)


def say(msg: str):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    with LOG.open("a") as f:
        f.write(line + "\n")


for label, (a, b) in RANGES.items():
    jobs = jobs_for(a, b)
    for n in range(1, 40):
        todo = [j for j in jobs if not (out / f"{name(j)}.bi5").exists() and name(j) not in MISSING]
        if not todo:
            break
        say(f"{label} pass {n}: {len(todo)} of {len(jobs)} files to get")
        with ThreadPoolExecutor(5) as ex:
            list(ex.map(get, todo))
        left = sum(1 for j in jobs if not (out / f"{name(j)}.bi5").exists() and name(j) not in MISSING)
        size = sum(f.stat().st_size for f in out.glob("*.bi5")) / 1e6
        say(f"{label} pass {n} done: {left} still to get, folder {size:.1f} MB, not on server {len(MISSING)}")
        if left:
            time.sleep(90)
    say(f"{label} finished: {sum(1 for j in jobs if (out / f'{name(j)}.bi5').exists())} of {len(jobs)} on disk")
say("all done")
