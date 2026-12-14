"""Cloud AI Contact-Sheet Sorter for Prism (Claude Code CLI & Free Google AI / Gemini).

Follows the exact contact-sheet architecture of claude-photo-sorter:
- Renders compact 222x222 thumbnails for photos (HEIC/RAW/WebP/PNG/JPG) & videos (ffmpeg frame).
- Packs 30 thumbnails (6x5 grid) per 1380x1150 JPEG contact sheet, each tile stamped
  in yellow with its batch ID (plus VIDEO / PNG / CORRUPT hint).
- Sends up to 3 sheets (90 files) per AI call in parallel:
  * provider == "claude": invokes local `claude` CLI on your Claude plan (no API key).
  * provider == "gemini": calls Google AI Studio free tier (`gemini-2.5-flash` REST API).
- Streams NDJSON events (`status`, `result`, `progress`, `error`, `done`) compatible with Prism.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import base64
import hashlib
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageFont, ImageOps

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DB_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "cloud_sort_cache.sqlite")
CLOUD_WORK_ROOT = os.path.join(WORKSPACE_ROOT, ".prism-cache", "cloud-sheets")

THUMB_SIZE = 230
COLS = 6
ROWS = 5
PER_SHEET = COLS * ROWS  # 30 previews per contact sheet
SHEETS_PER_BATCH = 3     # 90 items per AI prompt

VIDEO_EXTS = {
    ".mp4", ".avi", ".mov", ".qt", ".wmv", ".mkv", ".webm", ".flv",
    ".mpg", ".mpeg", ".mpe", ".mpv", ".3gp", ".3g2", ".gifv", ".mts", ".m2ts",
}

CATEGORIES = [
    # Photos
    ("selfies", "photo", "Front-camera & close-up selfies/portraits of one person"),
    ("people", "photo", "Friends, family, couples, group photos & portraits of multiple people"),
    ("pets", "photo", "Dogs, cats, birds, wildlife & pets"),
    ("food", "photo", "Meals, restaurants, cafes, drinks, desserts & groceries"),
    ("travel", "photo", "Scenic landscapes, mountains, beaches, ocean, nature, sky & trips"),
    ("city", "photo", "City streets, buildings, architecture, cars, concerts & night life"),
    ("home", "photo", "Rooms, desk setups, gadgets, objects, clothing & everyday home snapshots"),
    ("docs", "photo", "Documents, IDs, bills, receipts, forms, tickets & notes"),
    ("memes", "photo", "Memes, social media forwards, infographics, comics, anime & web saves"),
    ("screenshots", "photo", "Phone/desktop UI screenshots, chat logs & app screens"),
    # Videos
    ("vtalk", "video", "Talking-to-camera vlogs, selfie videos & spoken clips"),
    ("vtravel", "video", "Travel, nature, beach, scenic & road-trip video clips"),
    ("vscreen", "video", "Phone or desktop screen recordings"),
    ("vclips", "video", "All other video clips & memories"),
    # Review / Safety
    ("blurry", "review", "Severely blurry, pitch-black, corrupted or unreadable files"),
    ("private_18", "review", "Explicit nudity or sensitive 18+ adult content"),
    ("icons", "review", "Small UI icons, logos, app sprites & stickers"),
]

VALID_CATS = {k: (kind, rule) for k, kind, rule in CATEGORIES}
PHOTO_CATS = {k for k, kind, _ in CATEGORIES if kind == "photo"} | {"blurry", "private_18", "icons"}
VIDEO_CATS = {k for k, kind, _ in CATEGORIES if kind == "video"} | {"blurry", "private_18"}

CATEGORY_METADATA = {
    "private_18": ("NUDITY", True, ["18+"]),
    "blurry": ("BLURRY_HAZY", True, ["Blurry"]),
    "icons": ("UI_ICON", True, ["Icon"]),
    "docs": ("RECEIPT_PAPER", True, ["ReceiptPaper"]),
    "memes": ("MEME", True, ["Meme"]),
    "screenshots": ("CHAT_SCREEN", True, ["ChatScreen"]),
}

FFMPEG_BIN = shutil.which("ffmpeg")
SIPS_BIN = "/usr/bin/sips" if os.path.exists("/usr/bin/sips") else shutil.which("sips")

_emit_lock = threading.Lock()


def emit(event_type: str, **kwargs):
    payload = {"type": event_type, **kwargs}
    with _emit_lock:
        print(json.dumps(payload, ensure_ascii=False), flush=True)


def find_claude_bin() -> str | None:
    found = shutil.which("claude")
    if found:
        return found
    for candidate in (
        os.path.expanduser("~/.local/bin/claude"),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
    ):
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def load_font():
    for f in (
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNS.ttf",
        "DejaVuSans-Bold.ttf",
        "DejaVuSans.ttf",
    ):
        try:
            return ImageFont.truetype(f, 20)
        except OSError:
            pass
    return ImageFont.load_default()


FONT = load_font()


def init_cache_db() -> sqlite3.Connection:
    os.makedirs(os.path.dirname(CACHE_DB_PATH), exist_ok=True)
    conn = sqlite3.connect(CACHE_DB_PATH, timeout=30.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=30000")
    except sqlite3.Error:
        pass
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS cloud_labels (
            path TEXT NOT NULL,
            provider TEXT NOT NULL,
            size INTEGER NOT NULL,
            mtime_ns INTEGER NOT NULL,
            sort_category TEXT NOT NULL,
            reason TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (path, provider)
        )
        """
    )
    conn.commit()
    return conn


def build_result_event(file_path: str, cat_key: str, provider_label: str, reason: str) -> dict:
    if cat_key not in VALID_CATS:
        ext = os.path.splitext(file_path)[1].lower()
        cat_key = "vclips" if ext in VIDEO_EXTS else "home"

    ai_cat, is_junk, tags = CATEGORY_METADATA.get(cat_key, ("PERSONAL_PHOTO", False, []))
    ev = {
        "path": file_path,
        "sortCategory": cat_key,
        "category": ai_cat,
        "isJunk": is_junk,
        "tags": tags,
        "reason": f"{provider_label}: {reason}",
    }
    if cat_key == "blurry":
        ev["quality"] = "Very Poor"
    return ev


def make_thumb(file_path: str, tmp_dir: str, idx: int) -> tuple[Image.Image, bool, bool, str]:
    """Return (222x222 RGB Image, is_video, is_corrupt, ext)."""
    ext = os.path.splitext(file_path)[1].lower()
    is_video = ext in VIDEO_EXTS
    target = (THUMB_SIZE - 8, THUMB_SIZE - 8)

    if is_video and FFMPEG_BIN:
        frame_path = os.path.join(tmp_dir, f"vid_{idx}.jpg")
        try:
            res = subprocess.run(
                [
                    FFMPEG_BIN,
                    "-y",
                    "-loglevel",
                    "error",
                    "-ss",
                    "0.5",
                    "-i",
                    file_path,
                    "-vframes",
                    "1",
                    "-q:v",
                    "5",
                    frame_path,
                ],
                capture_output=True,
                timeout=12,
            )
            if res.returncode == 0 and os.path.exists(frame_path):
                with Image.open(frame_path) as im:
                    out = ImageOps.fit(im.convert("RGB"), target, Image.Resampling.LANCZOS)
                os.remove(frame_path)
                return out, True, False, ext
        except Exception:
            pass
        finally:
            if os.path.exists(frame_path):
                try:
                    os.remove(frame_path)
                except OSError:
                    pass

    if not is_video:
        try:
            with Image.open(file_path) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode in ("RGBA", "LA", "P"):
                    bg = Image.new("RGB", im.size, (24, 24, 27))
                    rgba = im.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[3])
                    rgb = bg
                else:
                    rgb = im.convert("RGB")
                out = ImageOps.fit(rgb, target, Image.Resampling.LANCZOS)
                return out, False, False, ext
        except Exception:
            if SIPS_BIN:
                sips_path = os.path.join(tmp_dir, f"sips_{idx}.jpg")
                try:
                    res = subprocess.run(
                        [SIPS_BIN, "-s", "format", "jpeg", "-Z", str(THUMB_SIZE), file_path, "--out", sips_path],
                        capture_output=True,
                        timeout=12,
                    )
                    if res.returncode == 0 and os.path.exists(sips_path):
                        with Image.open(sips_path) as im:
                            out = ImageOps.fit(im.convert("RGB"), target, Image.Resampling.LANCZOS)
                        os.remove(sips_path)
                        return out, False, False, ext
                except Exception:
                    pass
                finally:
                    if os.path.exists(sips_path):
                        try:
                            os.remove(sips_path)
                        except OSError:
                            pass

    # Fallback placeholder (video without decodable frame or unreadable image)
    placeholder = Image.new("RGB", target, (36, 36, 44) if is_video else (42, 24, 24))
    draw = ImageDraw.Draw(placeholder)
    draw.text((16, target[1] // 2 - 10), "VIDEO" if is_video else "CORRUPT", fill=(210, 210, 220), font=FONT)
    return placeholder, is_video, (not is_video), ext


def build_contact_sheets(items: list[dict], work_dir: str) -> list[dict]:
    """Generate 30-up contact sheets matching claude-photo-sorter's sheets.py."""
    tmp_thumb_dir = os.path.join(work_dir, "tmp_decodes")
    os.makedirs(tmp_thumb_dir, exist_ok=True)

    rendered: list[tuple[Image.Image, bool, bool, str] | None] = [None] * len(items)
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {pool.submit(make_thumb, it["path"], tmp_thumb_dir, it["id"]): i for i, it in enumerate(items)}
        for fut in as_completed(futs):
            i = futs[fut]
            try:
                rendered[i] = fut.result()
            except Exception:
                ext = os.path.splitext(items[i]["path"])[1].lower()
                is_vid = ext in VIDEO_EXTS
                ph = Image.new("RGB", (THUMB_SIZE - 8, THUMB_SIZE - 8), (36, 36, 44))
                rendered[i] = (ph, is_vid, (not is_vid), ext)

    shutil.rmtree(tmp_thumb_dir, ignore_errors=True)

    sheets: list[dict] = []
    for s_idx, start in enumerate(range(0, len(items), PER_SHEET)):
        chunk = items[start:start + PER_SHEET]
        sheet_img = Image.new("RGB", (COLS * THUMB_SIZE, ROWS * THUMB_SIZE), (255, 255, 255))
        draw = ImageDraw.Draw(sheet_img)
        chunk_ids: list[str] = []

        for slot_i, it in enumerate(chunk):
            r_idx = start + slot_i
            thumb_img, is_vid, is_corrupt, ext = rendered[r_idx]  # type: ignore[misc]
            it["is_video"] = is_vid
            it["is_corrupt"] = is_corrupt

            gx = (slot_i % COLS) * THUMB_SIZE
            gy = (slot_i // COLS) * THUMB_SIZE
            sheet_img.paste(thumb_img, (gx + 4, gy + 4))

            tag = str(it["id"])
            if is_vid:
                tag += " VIDEO"
            elif is_corrupt:
                tag += " CORRUPT"
            elif ext == ".png":
                tag += " PNG"

            pill_w = min(THUMB_SIZE - 12, 16 + 12 * len(tag))
            draw.rectangle((gx + 4, gy + 4, gx + 4 + pill_w, gy + 30), fill=(0, 0, 0))
            draw.text((gx + 8, gy + 6), tag, fill=(250, 204, 21), font=FONT)
            chunk_ids.append(str(it["id"]))

        rel_name = f"sheet_{s_idx:04d}.jpg"
        abs_path = os.path.join(work_dir, rel_name)
        sheet_img.save(abs_path, format="JPEG", quality=82)
        sheets.append({"name": rel_name, "path": abs_path, "ids": chunk_ids})

    return sheets


def build_prompt(sheet_refs: list[str], use_read_tool: bool) -> str:
    folders_desc = "\n".join(f"- {k} ({kind}): {rule}" for k, kind, rule in CATEGORIES)
    if use_read_tool:
        intro = (
            "Use the Read tool to inspect each of these contact sheet images in the current directory:\n"
            + "\n".join(sheet_refs)
            + "\n\n"
        )
    else:
        intro = "Inspect the attached contact sheet images carefully.\n\n"

    return (
        "You sort a user's photo and video library into folders. "
        "Available category keys as `<key> (<kind>): <rule>`:\n"
        f"{folders_desc}\n\n"
        f"{intro}"
        "Each sheet shows up to 30 square tiles, each stamped at the top-left in yellow with a numeric id.\n"
        "Rules:\n"
        "1. Tiles marked `VIDEO` MUST get a `(video)` category (`vtalk`, `vtravel`, `vscreen`, `vclips`) or `(review)` if blurry/18+.\n"
        "2. Tiles marked `CORRUPT` should get `blurry`.\n"
        "3. Tiles marked `PNG` are often `screenshots` or `memes` or `icons`, unless clearly a photo.\n"
        "4. Assign every visible id to exactly one key from the list above.\n\n"
        'Reply ONLY with a valid JSON object mapping each id string to its category key, e.g. {"0": "food", "1": "selfies"}. No markdown or extra text.'
    )


def extract_json_labels(raw_text: str, wanted_ids: set[str]) -> dict[str, str]:
    text = (raw_text or "").strip()
    if not text:
        return {}
    # Strip markdown code fences if present
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    parsed = None
    try:
        parsed = json.loads(text)
    except ValueError:
        m = re.search(r"\{[^{}]*\}", text, re.S)
        if m:
            try:
                parsed = json.loads(m.group(0))
            except ValueError:
                parsed = None

    if not isinstance(parsed, dict):
        return {}

    out: dict[str, str] = {}
    for k, v in parsed.items():
        ks = str(k).strip()
        vs = str(v).strip()
        if ks in wanted_ids and vs in VALID_CATS:
            out[ks] = vs
    return out


def classify_batch_claude(
    claude_bin: str,
    model: str,
    work_dir: str,
    sheet_batch: list[dict],
    wanted_ids: set[str],
) -> dict[str, str]:
    sheet_names = [s["name"] for s in sheet_batch]
    prompt = build_prompt(sheet_names, use_read_tool=True)
    last_err = "No usable response"

    for attempt in range(3):
        if attempt:
            time.sleep(4 * attempt)
        try:
            res = subprocess.run(
                [
                    claude_bin,
                    "-p",
                    prompt,
                    "--model",
                    model,
                    "--allowedTools",
                    "Read",
                    "--strict-mcp-config",
                    "--no-session-persistence",
                    "--output-format",
                    "json",
                ],
                cwd=work_dir,
                capture_output=True,
                text=True,
                timeout=360,
            )
        except subprocess.TimeoutExpired:
            last_err = "Claude CLI timed out after 360s"
            continue

        raw_out = (res.stdout or "").strip()
        raw_err = (res.stderr or "").strip()
        try:
            payload = json.loads(raw_out) if raw_out else {}
        except ValueError:
            payload = {"result": raw_out}

        if payload.get("is_error") or res.returncode != 0:
            err_msg = str(payload.get("result") or raw_err or raw_out or f"exit {res.returncode}").strip()
            low = err_msg.lower()
            if any(tok in low for tok in ("login", "authenticate", "not logged", "unauthorized", "api key", "invalid_api_key")):
                raise RuntimeError(f"Claude Code auth error: {err_msg[:200]}")
            last_err = err_msg[:200]
            continue

        result_text = str(payload.get("result", raw_out))
        labels = extract_json_labels(result_text, wanted_ids)
        if labels and len(labels) >= max(1, int(0.6 * len(wanted_ids))):
            return labels
        last_err = f"Claude returned {len(labels)}/{len(wanted_ids)} valid labels: {result_text[:140]}"

    raise RuntimeError(last_err)


def classify_batch_gemini(
    api_key: str,
    model: str,
    sheet_batch: list[dict],
    wanted_ids: set[str],
) -> dict[str, str]:
    parts: list[dict] = [{"text": build_prompt([], use_read_tool=False)}]
    for s in sheet_batch:
        with open(s["path"], "rb") as f:
            b64 = base64.b64encode(f.read()).decode("ascii")
        parts.append({"inline_data": {"mime_type": "image/jpeg", "data": b64}})

    body = json.dumps(
        {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.1,
            },
        }
    ).encode("utf-8")

    models_to_try = [model] if model != "gemini-2.5-flash" else ["gemini-2.5-flash", "gemini-2.0-flash"]
    last_err = "No response from Google AI"

    for model_name in models_to_try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
        for attempt in range(4):
            if attempt:
                time.sleep(min(20, 2 ** attempt * 1.5))
            req = urllib.request.Request(
                url,
                data=body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    j = json.loads(resp.read().decode("utf-8"))
                candidates = j.get("candidates") or []
                text = ""
                if candidates:
                    c_parts = candidates[0].get("content", {}).get("parts") or []
                    text = "".join(p.get("text", "") for p in c_parts if isinstance(p, dict))
                labels = extract_json_labels(text, wanted_ids)
                if labels:
                    return labels
                last_err = f"Google AI returned empty/unparseable JSON: {text[:160]}"
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="replace")[:240]
                if e.code in (400, 401, 403):
                    raise RuntimeError(f"Google AI key rejected ({e.code}): {err_body}")
                if e.code == 404:
                    last_err = f"Model {model_name} unavailable ({e.code})"
                    break
                last_err = f"Google AI HTTP {e.code}: {err_body}"
                if e.code not in (429, 500, 502, 503, 504):
                    break
            except Exception as e:
                last_err = str(e)

    raise RuntimeError(last_err)


def sanitize_label(label: str | None, item: dict) -> str:
    if item.get("is_corrupt"):
        return "blurry"
    if item.get("is_video"):
        if label in VIDEO_CATS:
            return label  # type: ignore[return-value]
        if label == "selfies":
            return "vtalk"
        if label in ("travel", "city"):
            return "vtravel"
        if label == "screenshots":
            return "vscreen"
        return "vclips"
    if label in VALID_CATS and label not in ("vtalk", "vtravel", "vscreen", "vclips"):
        return label  # type: ignore[return-value]
    return "home"


def main():
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw)
    except Exception as exc:
        emit("error", message=f"Invalid cloud sort payload: {exc}")
        emit("done")
        return

    paths = payload.get("paths") or []
    provider = str(payload.get("provider") or "claude").strip().lower()
    if provider not in ("claude", "gemini"):
        provider = "claude"
    force_resort = bool(payload.get("force", False))
    gemini_key = str(
        payload.get("geminiApiKey")
        or os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or ""
    ).strip()

    if not paths:
        emit("done")
        return

    claude_bin = find_claude_bin()
    if provider == "claude" and not claude_bin:
        if gemini_key:
            provider = "gemini"
        else:
            emit(
                "error",
                message="Claude CLI was not found on PATH. Install Claude Code or switch Cloud Engine to Google AI with a free GEMINI_API_KEY.",
            )
            emit("done")
            return

    if provider == "gemini" and not gemini_key:
        emit(
            "error",
            message="No Google AI Studio API key provided. Paste your free GEMINI_API_KEY in Sort options or add it to .env.local.",
        )
        emit("done")
        return

    model = str(
        payload.get("model")
        or ("sonnet" if provider == "claude" else "gemini-2.5-flash")
    )
    provider_label = "Claude Vision" if provider == "claude" else "Google AI (Gemini)"

    os.makedirs(CLOUD_WORK_ROOT, exist_ok=True)
    run_id = hashlib.sha1(f"{time.time()}:{len(paths)}".encode()).hexdigest()[:12]
    work_dir = os.path.join(CLOUD_WORK_ROOT, f"run_{run_id}")
    os.makedirs(work_dir, exist_ok=True)

    conn = init_cache_db()
    total_files = len(paths)
    counters = {"processed": 0, "junk": 0, "nudity": 0, "kept": 0}
    uncached_items: list[dict] = []

    try:
        emit("status", message=f"Checking cloud cache for {total_files} files ({provider_label})...", total=total_files)

        next_id = 0
        for p in paths:
            try:
                st = os.stat(p)
                size = st.st_size
                mtime_ns = st.st_mtime_ns
            except OSError:
                ev = build_result_event(p, "blurry", provider_label, "Missing or unreadable file")
                emit("result", **ev)
                counters["processed"] += 1
                counters["junk"] += 1
                continue

            if not force_resort:
                row = conn.execute(
                    "SELECT sort_category, reason FROM cloud_labels WHERE path=? AND provider=? AND size=? AND mtime_ns=?",
                    (p, provider, size, mtime_ns),
                ).fetchone()
                if row and row[0] in VALID_CATS:
                    cat_key = row[0]
                    ev = build_result_event(p, cat_key, provider_label, row[1] or f"Sorted into {cat_key} (cached)")
                    emit("result", **ev)
                    counters["processed"] += 1
                    if cat_key == "private_18":
                        counters["nudity"] += 1
                    elif ev["isJunk"]:
                        counters["junk"] += 1
                    else:
                        counters["kept"] += 1
                    continue

            uncached_items.append({
                "id": next_id,
                "path": p,
                "size": size,
                "mtime_ns": mtime_ns,
                "is_video": False,
                "is_corrupt": False,
            })
            next_id += 1

        if counters["processed"] > 0:
            emit(
                "progress",
                current=counters["processed"],
                total=total_files,
                path=paths[min(counters["processed"] - 1, len(paths) - 1)],
                junk=counters["junk"],
                nudity=counters["nudity"],
                kept=counters["kept"],
            )

        if not uncached_items:
            emit("status", message=f"All {total_files} files loaded from {provider_label} cache.", total=total_files)
            emit("done")
            return

        emit(
            "status",
            message=f"Rendering contact sheets for {len(uncached_items)} files ({PER_SHEET}/sheet)...",
            total=total_files,
        )
        sheets = build_contact_sheets(uncached_items, work_dir)
        item_by_id = {str(it["id"]): it for it in uncached_items}

        sheet_batches = [sheets[i:i + SHEETS_PER_BATCH] for i in range(0, len(sheets), SHEETS_PER_BATCH)]
        total_batches = len(sheet_batches)
        workers = 3 if provider == "claude" else 4

        emit(
            "status",
            message=f"Sorting {len(uncached_items)} files across {total_batches} contact-sheet batches via {provider_label}...",
            total=total_files,
        )

        db_lock = threading.Lock()
        done_batches = 0

        def run_batch(b_idx: int, s_batch: list[dict]):
            wanted = {fid for s in s_batch for fid in s["ids"]}
            if provider == "claude":
                labels = classify_batch_claude(claude_bin, model, work_dir, s_batch, wanted)  # type: ignore[arg-type]
            else:
                labels = classify_batch_gemini(gemini_key, model, s_batch, wanted)
            return b_idx, wanted, labels

        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(run_batch, bi, sb) for bi, sb in enumerate(sheet_batches, start=1)]
            for fut in as_completed(futs):
                try:
                    b_idx, wanted, labels = fut.result()
                except Exception as exc:
                    emit("error", message=str(exc))
                    continue

                done_batches += 1
                now_ts = int(time.time())
                rows_to_save = []
                last_path = ""

                for fid in sorted(wanted, key=lambda x: int(x)):
                    it = item_by_id[fid]
                    raw_cat = labels.get(fid)
                    final_cat = sanitize_label(raw_cat, it)
                    reason = (
                        f"Contact-sheet vision sort -> {final_cat}"
                        if raw_cat in VALID_CATS
                        else f"Fallback group sort -> {final_cat}"
                    )
                    ev = build_result_event(it["path"], final_cat, provider_label, reason)
                    emit("result", **ev)

                    last_path = it["path"]
                    counters["processed"] += 1
                    if final_cat == "private_18":
                        counters["nudity"] += 1
                    elif ev["isJunk"]:
                        counters["junk"] += 1
                    else:
                        counters["kept"] += 1

                    rows_to_save.append((it["path"], provider, it["size"], it["mtime_ns"], final_cat, reason, now_ts))

                with db_lock:
                    conn.executemany(
                        """
                        INSERT INTO cloud_labels (path, provider, size, mtime_ns, sort_category, reason, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(path, provider) DO UPDATE SET
                          size=excluded.size,
                          mtime_ns=excluded.mtime_ns,
                          sort_category=excluded.sort_category,
                          reason=excluded.reason,
                          updated_at=excluded.updated_at
                        """,
                        rows_to_save,
                    )
                    conn.commit()

                emit(
                    "progress",
                    current=counters["processed"],
                    total=total_files,
                    path=last_path,
                    junk=counters["junk"],
                    nudity=counters["nudity"],
                    kept=counters["kept"],
                    batch=done_batches,
                    totalBatches=total_batches,
                )

        emit(
            "status",
            message=f"{provider_label} done! Sorted {counters['processed']}/{total_files} files.",
            total=total_files,
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
        try:
            conn.close()
        except Exception:
            pass
        emit("done")


if __name__ == "__main__":
    main()
