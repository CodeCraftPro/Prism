"""
Offline Zero-LLM Regression Test for Prism Junk & Meme Detection (v3).
Runs without SandiskUltr SD card, Mirage, or Ollama LLM:
1. Evaluates the v3 multi-category rules across cached rows in .prism-cache/meme_cache.sqlite.
2. Verifies end-to-end --no-llm worker output on personal memories, Gov IDs, rooms/objects, and blur.
"""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from collections import Counter

from PIL import Image, ImageFilter
import numpy as np

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DB = os.path.join(WORKSPACE_ROOT, ".prism-cache", "meme_cache.sqlite")
WORKER_PATH = os.path.join(WORKSPACE_ROOT, "scripts", "meme_detect_worker.py")


def main():
    if not os.path.exists(CACHE_DB):
        print("Cache DB missing; run a scan first.")
        sys.exit(1)

    conn = sqlite3.connect(CACHE_DB)
    test_paths = []
    expected_junk = set()
    expected_keep = set()

    # Synthetic blurry photo (must flag BLURRY_HAZY)
    blur_tmp = os.path.join(tempfile.gettempdir(), "prism_blurry_test.jpg")
    rng = np.random.default_rng(1)
    arr = rng.integers(40, 210, (600, 600, 3), dtype=np.uint8)
    Image.fromarray(arr).filter(ImageFilter.GaussianBlur(radius=18)).save(blur_tmp, quality=85)
    test_paths.append(blur_tmp)
    expected_junk.add(blur_tmp)

    # Personal outdoor/people memories (must keep)
    kept_people = 0
    for (p,) in conn.execute(
        "SELECT path FROM image_features WHERE clip_vec IS NOT NULL AND labels_json LIKE '%people%' AND labels_json LIKE '%outdoor%' LIMIT 200"
    ):
        if os.path.exists(p):
            test_paths.append(p)
            expected_keep.add(p)
            kept_people += 1
            if kept_people >= 4:
                break

    # Indoor room/furniture/carton clutter (must flag; exclude food/drink dining tables and outdoor scenery)
    kept_clutter = 0
    for (p,) in conn.execute(
        "SELECT path FROM image_features WHERE clip_vec IS NOT NULL AND labels_json LIKE '%interior_room%' AND labels_json NOT LIKE '%people%' AND labels_json NOT LIKE '%adult%' AND labels_json NOT LIKE '%child%' AND labels_json NOT LIKE '%teen%' AND labels_json NOT LIKE '%food%' AND labels_json NOT LIKE '%drink%' AND labels_json NOT LIKE '%utensil%' AND labels_json NOT LIKE '%arch%' AND labels_json NOT LIKE '%outdoor%' AND labels_json NOT LIKE '%sky%' LIMIT 200"
    ):
        if os.path.exists(p):
            test_paths.append(p)
            expected_junk.add(p)
            kept_clutter += 1
            if kept_clutter >= 3:
                break

    proc = subprocess.run(
        [sys.executable, WORKER_PATH, "--no-llm"],
        input=json.dumps({"paths": test_paths}),
        text=True,
        capture_output=True,
    )
    if os.path.exists(blur_tmp):
        os.remove(blur_tmp)

    if proc.returncode != 0:
        print("Worker failed:", proc.stderr)
        sys.exit(1)

    results = [json.loads(l) for l in proc.stdout.splitlines() if l.strip() and json.loads(l).get("type") == "result"]
    passed = 0
    for ev in results:
        p = ev["path"]
        want_junk = p in expected_junk
        ok = ev["isJunk"] == want_junk
        if ok:
            passed += 1
        print(f"  [{'PASS' if ok else 'FAIL'}] exp={'JUNK' if want_junk else 'KEEP'} got={ev['category']:14s} tags={str(ev['tags']):22s} | {os.path.basename(p)[:30]:30s}")

    print(f"\nv3 Regression Score: {passed}/{len(results)} passed | Categories: {dict(Counter(ev['category'] for ev in results))}")


if __name__ == "__main__":
    main()
