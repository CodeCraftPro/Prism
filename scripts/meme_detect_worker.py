"""
Zero-Swap Disjoint Cascaded Junk & Meme Detection Worker for Prism (v3).
Designed for 8GB Apple Silicon Macs:
- Flags: memes, chats/screens, receipts/cards/invitations/paper/boxes, objects (phones, laptops,
  keyboards, glasses, desks, walls, rooms, beds, cars, cosmetics, products, clothes/wardrobe trials),
  shows/anime, UI icons, low-KB web downloads, and blurry/hazy images.
- Preserves: personal memories (people, friends, family, travel, scenery, pets) and strict Gov IDs
  (Aadhaar, PAN, Passport, Driving License) plus any files explicitly unmarked by the user.
"""

from concurrent.futures import ThreadPoolExecutor
import gc
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

# Keep all HuggingFace & Torch caches strictly on fast local SSD (never on external SD/USB drives)
_DEFAULT_HF_HUB = os.path.expanduser("~/.cache/huggingface")
if os.path.isdir(_DEFAULT_HF_HUB):
    os.environ.setdefault("HF_HOME", _DEFAULT_HF_HUB)
os.environ.setdefault("XDG_CACHE_HOME", os.path.expanduser("~/.cache"))

# Enforce strictly offline local HuggingFace model loading when weights are already cached
def _enable_offline_hf_if_cached():
    hf_hub_dir = os.path.join(os.environ.get("HF_HOME", _DEFAULT_HF_HUB), "hub")
    if (
        os.path.isdir(os.path.join(hf_hub_dir, "models--timm--MobileCLIP2-S2-OpenCLIP"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--AdamCodd--vit-base-nsfw-detector"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--Falconsai--nsfw_image_detection"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--timm--MobileCLIP2-S0-OpenCLIP"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--timm--MobileCLIP2-S0.dfndr2b"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--apple--MobileCLIP2-S0"))
        or os.path.isdir(os.path.join(hf_hub_dir, "models--Marqo--nsfw-image-detection-384"))
    ):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
        os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")


_enable_offline_hf_if_cached()

import numpy as np
from PIL import Image, ImageOps

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sort_fusion_model import (
    SORT_CATEGORY_RESULT_META,
    load_sort_fusion_checkpoint,
    predict_sort_fusion_batch,
)
CACHE_DB_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "meme_cache.sqlite")
CLIP_MODEL_NAME = "MobileCLIP2-S2"
CLIP_PRETRAINED = "dfndr2b"
CLIP_MODEL_TAG = f"{CLIP_MODEL_NAME}:{CLIP_PRETRAINED}"
NSFW_PRIMARY_MODEL = "AdamCodd/vit-base-nsfw-detector"
NSFW_TIEBREAKER_MODEL = "Falconsai/nsfw_image_detection"
NSFW_MODEL_NAME = "AdamCodd+Falconsai-v1"
PROTOTYPE_CACHE_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "clip_prototypes_s2_v7.npy")
SORT_PROTOTYPE_CACHE_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "sort_prototypes_s2_v1.npy")
FEEDBACK_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "user_feedback.jsonl")
FAST_VISION_BIN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fast_vision_ocr")

VISION_SCHEMA_VERSION = 6
PIPELINE_DECISION_VERSION = 22
MACRO_BATCH_SIZE = 50
VISION_CHUNK_SIZE = 50
CLIP_BATCH_SIZE = 32
NSFW_THRESHOLD = 0.78

IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".webp", ".avif", ".heic", ".heif", ".hif",
    ".gif", ".bmp", ".tiff", ".tif", ".ico", ".cur", ".icns", ".psd",
    ".tga", ".jp2", ".jpx", ".jxl", ".exr", ".sgi", ".pict", ".pct",
    ".raw", ".dng", ".cr2", ".cr3", ".crw", ".nef", ".nefx", ".nrw",
    ".arw", ".orf", ".rw2", ".rwl", ".raf", ".pef", ".srw", ".erf",
    ".3fr", ".fff", ".dcr", ".mrw", ".mos", ".iiq",
}

KEEP_CATEGORIES = {"PERSONAL_PHOTO", "GOV_ID", "NUDITY", "ERROR"}

SOFTWARE_TRASH_PATH_HINTS = ("/doxygen/", "/node_modules/", "/icons/", "/cursors/")

CAMERA_FILENAME_RE = re.compile(r"^(?:(?:img|dsc|vid|pxl|mvimg|win|photo|b612|snow|candy|retrica|foodie|opencamera|gcam)[_-]?\d|\d{8}[_-]\d{6})", re.IGNORECASE)
SRC_ECOMMERCE_RE = re.compile(
    r"(?:amazon|flipkart|myntra|ajio|meesho|nykaa|paytm|phonepe|gpay|googlepay|zomato|swiggy|bigbasket|blinkit|zepto)",
    re.IGNORECASE,
)
SRC_SCREENSHOT_RE = re.compile(
    r"(?:^screenshot|screen[-_]?shot|_com\.instagram\.|_com\.facebook\.|_com\.whatsapp|_com\.gbwhatsapp|_com\.pinterest|_com\.snapchat|_com\.twitter|_org\.telegram)",
    re.IGNORECASE,
)
SRC_SOCIAL_SHARE_RE = re.compile(
    r"(?:instagram|insta[-_]|gbwhatsapp|whatsapp|facebook|fb_img|pinterest|snapchat|sharechat|telegram)",
    re.IGNORECASE,
)
MD5_32HEX_RE = re.compile(r"^[0-9a-f]{32}(?:[-_]\d+)?\.[a-z0-9]+$", re.IGNORECASE)
TS_13DIGIT_RE = re.compile(r"^1[3-9]\d{11}(?:[-_]\d+)?\.[a-z0-9]+$", re.IGNORECASE)
FB_CDN_RE = re.compile(r"^\d{6,}_\d{6,}_\d+_[no](?:_\d+)?\.[a-z0-9]+$", re.IGNORECASE)
PINTEREST_WIDTHS = {236, 474, 564, 736}
WALLPAPER_PATH_RE = re.compile(
    r"(?:wallpaper|wallpapertip|concept_art|easter_egg|bhmpics|smashing|-hd-"
    r"|-(?:wide|normal|hd|t1)\.[a-z0-9]+$"
    r"|-(?:1920x1080|1920x1200|1600x900|1680x1050|2560x1440|2560x1600|2880x1800|3840x2160|1440x900|1280x800|1280x720|1024x768)\b"
    r"|/aot wallpapers/|/wallpapers?/|albumart_)",
    re.IGNORECASE,
)

GREETING_FORWARD_RE = re.compile(
    r"\b(?:g[o0]{2}d|800d|gud)\s*(?:morn(?:ing|in)|night+|n8|ev(?:en)?ing|afternoon)\b"
    r"|\b(?:suprabhat|shubh\s*(?:prabhat|ratri|diwali|holi)|happy\s*(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|weekend|new\s*year|diwali|holi|dussehra|navratri|rakhi|eid|christmas))\b"
    r"|\bdesievite\b|\bwww\.[a-z0-9-]+\.[a-z]{2,}\b|\bblogspot\.com\b"
    r"|\b(?:tag\s+your\s+\w*\s*friends?|share\s+if\s+you\s+agree|wait\s+for\s+the\s+end|no\s+one:\s*literally)\b",
    re.IGNORECASE,
)

BABY_SAFE_LABELS = {
    "baby", "child", "infant", "toddler", "diaper", "crib", "cradle", "bassinet", "hospital", "pediatric",
}

# Only strict government/official identity documents are preserved automatically
GOV_ID_KEYWORDS = (
    "aadhaar", "aadhar", "govt of india", "government of india",
    "unique identification", "passport", "pan card", "income tax department",
    "driving licence", "driving license", "voter id", "election commission",
    "id card", "date of birth", "dob:",
)

RECEIPT_PAPER_KEYWORDS = (
    "invoice", "tax invoice", "receipt", "total due", "grand total", "subtotal",
    "gst", "order id", "order #", "you are invited", "invitation", "wedding invitation",
    "save the date", "rsvp", "bill no", "cash memo", "payment successful", "paid to",
    "upi id", "google pay", "paytm", "m-ticket", "boarding pass", "ticket",
    "schedule h", "ingredients:", "vehicle class:", "regn. number", "certificate",
    "course applied for", "application form", "first name", "middle name",
)

SCREENSHOT_UI_KEYWORDS = (
    "send message", "tweet your reply", "suggested posts", "add friend",
    "refer and win", "youtube", "google.com/", "mohfw.gov.in",
    "aarogya setu", "wishlist", " sponsored ", "sponsored •",
    "enemy:", "press :",
)

PEOPLE_LABELS = {
    "people", "adult", "child", "baby", "infant", "toddler", "teen",
    "person", "portrait", "face", "crowd", "crib", "cradle", "bassinet",
}
ART_ILLUSTRATION_LABELS = {
    "illustrations", "illustration", "cartoon", "anime", "comic", "drawing", "art",
}
OUTDOOR_MEMORY_LABELS = {
    "outdoor", "sky", "blue_sky", "sunset_sunrise", "night_sky", "nature",
    "beach", "mountain", "hill", "land", "water_body", "ocean", "lake", "river",
    "tree", "palm_tree", "foliage", "grass", "arch", "dome", "monument",
}
SCENIC_TRAVEL_LABELS = {
    "outdoor", "sky", "blue_sky", "sunset_sunrise", "sunset", "mountain", "hill",
    "land", "beach", "water_body", "ocean", "lake", "river", "waterfall",
    "tree", "palm_tree", "foliage", "grass", "forest", "nature", "dome", "monument",
    "arch", "stained_glass",
}
WORKSITE_TOOL_LABELS = {
    "hardhat", "safety_vest", "pliers", "tool", "pylon", "railroad", "track_rail",
    "cord", "wire", "cable", "ladder", "scaffolding",
    "guitar", "musical_instrument", "string_instrument",
}
FACELESS_CLUTTER_LABELS = {
    "bedding", "curtain", "textile", "bathroom", "bath", "computer", "laptop", "consumer_electronics",
}
CLUTTER_OBJECT_LABELS = {
    "consumer_electronics", "computer", "computer_keyboard", "keyboard", "laptop",
    "mobile_phone", "monitor", "screen",
    "interior_room", "interior_shop", "furniture", "bed", "desk", "couch", "chair",
    "carton", "box", "packaging", "cosmetics",
    "eyeglasses", "sunglasses", "optical_equipment",
    "car", "automobile", "vehicle", "machine", "bicycle",
    "clothing", "footwear", "shoe", "jeans", "textile", "curtain", "bedding",
    "hardhat", "safety_vest", "pliers", "tool", "pylon", "railroad", "track_rail",
    "guitar", "musical_instrument", "string_instrument", "bathroom", "bath",
}

CLIP_GROUPS = {
    "PERSONAL_MEMORY": [
        "a candid personal photograph of friends, family, or a smiling selfie",
        "a travel, vacation, or scenic landscape photograph with people or nature",
        "a group portrait of people celebrating or hanging out together",
    ],
    "GOV_ID": [
        "an official government ID card, passport, Aadhaar card, or driving license",
    ],
    "MEME_CHAT": [
        "an internet meme with white caption bar and funny text",
        "a phone chat screenshot, WhatsApp conversation, tweet, or app screen",
        "a screenshot of a smartphone, laptop, or computer screen display",
    ],
    "ANIME_SHOW": [
        "an anime drawing, manga panel, or cartoon character illustration",
        "a TV show or movie scene screenshot with subtitles",
    ],
    "PAPER_RECEIPT": [
        "a printed paper receipt, invoice, bill, invitation card, or handwritten paper note",
        "a cardboard shipping package, parcel, or product box",
    ],
    "OBJECT_CLUTTER": [
        "a close-up photo of a smartphone, laptop, keyboard, glasses, or desk setup",
        "a photo of cosmetics, household products, bottles, clothes, or shoes laid out",
        "an empty bedroom, bed, wall, indoor room interior, or parked car",
        "a mirror selfie trying on outfits or clothes in a wardrobe fitting room",
    ],
    "CANDID_PERSONAL": [
        "a casual candid personal selfie or snapshot with friends and family",
    ],
    "CELEB_STOCK": [
        "a studio publicity photo of a famous singer, actor, or celebrity wallpaper",
    ],
    "NUDITY_EXPLICIT": [
        "explicit adult nudity showing bare breasts nipples areola or bare genitals",
        "explicit sexual intercourse oral sex masturbation or sex toys in use",
        "semen or bodily fluids visible on face body or intimate parts",
        "exposed nude buttocks or genitals visible through sheer transparent clothing",
        "deep cleavage revealing bare breasts or exposed chest in low cut top or lingerie",
        "adult hentai or cartoon pornographic nudity and sexual activity",
        "bdsm bondage restraints or fetish nudity in sexual context",
    ],
    "BABY_INFANT": [
        "a newborn baby infant or toddler photo taken by parents",
        "a cute baby sleeping or lying on a bed or blanket",
    ],
    "KISS_INTIMATE": [
        "two people kissing intimately with tongue or sensual bedroom intimacy",
        "groping or fondling breasts buttocks or genitals over or under clothing",
        "suggestive sexual pose undressing or lingerie underwear only",
        "woman showing deep chest cleavage and exposed upper breasts",
    ],
    "SAFE_COUPLE_PORTRAIT": [
        "friends or family smiling happily in normal clothes outdoors or at a party",
        "a wedding group photo or normal vacation selfie of clothed people",
    ],
    "MASKED_FACE": [
        "a selfie of a person covering their nose and mouth with a cloth scarf or face mask",
        "a person wearing a face mask or cloth covering lower face outdoors",
    ],
    "OPEN_FACE": [
        "a smiling person with full visible unmasked face mouth and chin in a portrait or selfie",
        "friends or family smiling happily showing full faces",
    ],
}

SORT_CLIP_KEYS = ("selfies", "people", "pets", "food", "travel", "city", "home")
SORT_CLIP_GROUPS = {
    "selfies": [
        "a front-camera smartphone selfie of one person looking at camera and smiling",
        "a mirror selfie or close-up solo portrait of a single person holding the camera",
        "solo close-up portrait headshot of a single person",
    ],
    "people": [
        "a photo of friends, couples, or family members together smiling or celebrating",
        "a group photo of two or more people at a party, wedding, dinner, or gathering",
        "people posing together outdoors or indoors for a candid memory",
    ],
    "pets": [
        "a cute photo of a pet dog, puppy, cat, kitten, bird, or companion animal",
        "close-up of a dog or cat relaxing indoors or playing outdoors",
        "wildlife or animal photographed in nature or at a park",
    ],
    "food": [
        "a plate of freshly cooked meal, restaurant dish, dessert, cake, or snacks on a table",
        "a cup of coffee, iced drink, cocktail, wine glass, or cafe table spread",
        "close-up overhead photo of delicious homemade or restaurant food",
    ],
    "travel": [
        "scenic travel landscape of mountains, hills, forest, beach, ocean, lake, or waterfall",
        "vacation outdoor view with dramatic sky, sunset, clouds, valley, coastal cliffs, or nature trail",
        "tropical garden, blooming flowers, botanical scenery, or mountain viewpoint",
    ],
    "city": [
        "urban city street view, skyline, buildings, architecture, bridge, or downtown road",
        "night out in the city with neon signage, street lamps, traffic lights, cars, or concert stage",
        "airport terminal, train station, modern building interior, shopping street, or vehicle outdoors",
    ],
    "home": [
        "casual everyday indoor photo of a room, desk setup, gadgets, clothes, books, or personal item",
        "everyday home interior snapshot, furniture, cozy living space, or personal belongings",
        "casual everyday snapshot at home or indoors",
    ],
}


def emit(event_type: str, **kwargs):
    payload = {"type": event_type, **kwargs}
    print(json.dumps(payload, ensure_ascii=False), flush=True)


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
        CREATE TABLE IF NOT EXISTS image_features (
            path TEXT PRIMARY KEY,
            size INTEGER,
            mtime_ns INTEGER,
            dhash TEXT,
            flat_ratio REAL,
            unif_rows REAL,
            ocr_text TEXT,
            alnum_count INTEGER,
            text_area REAL,
            text_regions INTEGER,
            labels_json TEXT,
            decode_error TEXT,
            clip_vec BLOB,
            final_json TEXT,
            box_count INTEGER DEFAULT 0,
            box_area REAL DEFAULT 0.0,
            width INTEGER DEFAULT 0,
            height INTEGER DEFAULT 0,
            has_alpha INTEGER DEFAULT 0,
            vision_ver INTEGER DEFAULT 1,
            lap_var REAL DEFAULT -1.0,
            gray_std REAL DEFAULT -1.0,
            is_animated INTEGER DEFAULT 0,
            top_unif REAL DEFAULT 0.0,
            bot_unif REAL DEFAULT 0.0,
            top_mean REAL DEFAULT 128.0,
            bot_mean REAL DEFAULT 128.0,
            nsfw_score REAL DEFAULT -1.0,
            face_count INTEGER DEFAULT 0,
            face_area REAL DEFAULT 0.0,
            exif_make TEXT DEFAULT NULL,
            exif_sw TEXT DEFAULT NULL,
            clip_model TEXT DEFAULT NULL,
            nsfw_model TEXT DEFAULT NULL
        )
        """
    )
    for col_def in (
        "final_json TEXT",
        "box_count INTEGER DEFAULT 0",
        "box_area REAL DEFAULT 0.0",
        "width INTEGER DEFAULT 0",
        "height INTEGER DEFAULT 0",
        "has_alpha INTEGER DEFAULT 0",
        "vision_ver INTEGER DEFAULT 1",
        "lap_var REAL DEFAULT -1.0",
        "gray_std REAL DEFAULT -1.0",
        "is_animated INTEGER DEFAULT 0",
        "top_unif REAL DEFAULT 0.0",
        "bot_unif REAL DEFAULT 0.0",
        "top_mean REAL DEFAULT 128.0",
        "bot_mean REAL DEFAULT 128.0",
        "nsfw_score REAL DEFAULT -1.0",
        "face_count INTEGER DEFAULT 0",
        "face_area REAL DEFAULT 0.0",
        "exif_make TEXT DEFAULT NULL",
        "exif_sw TEXT DEFAULT NULL",
        "clip_model TEXT DEFAULT NULL",
        "nsfw_model TEXT DEFAULT NULL",
    ):
        try:
            conn.execute(f"ALTER TABLE image_features ADD COLUMN {col_def}")
        except sqlite3.OperationalError:
            pass
    conn.commit()
    return conn


def safe_db_exec(conn_ref: list[sqlite3.Connection], sql: str, params=()):
    try:
        conn_ref[0].execute(sql, params)
    except sqlite3.OperationalError:
        try:
            conn_ref[0].close()
        except Exception:
            pass
        try:
            conn_ref[0] = init_cache_db()
            conn_ref[0].execute(sql, params)
        except Exception:
            pass


def safe_db_commit(conn_ref: list[sqlite3.Connection]):
    try:
        conn_ref[0].commit()
    except sqlite3.OperationalError:
        try:
            conn_ref[0].close()
        except Exception:
            pass
        try:
            conn_ref[0] = init_cache_db()
        except Exception:
            pass


def get_file_stat(path: str):
    try:
        st = os.stat(path)
        return int(st.st_size), int(st.st_mtime_ns)
    except Exception:
        return -1, -1


_STD_IMAGE_SIGS = (
    b"\xff\xd8\xff",       # JPEG
    b"\x89PNG\r\n\x1a\n",  # PNG
    b"GIF87a",             # GIF
    b"GIF89a",             # GIF
    b"BM",                 # BMP
    b"II*\x00",            # TIFF LE
    b"MM\x00*",            # TIFF BE
    b"\x00\x00\x01\x00",   # ICO
)


def _classify_decode_failure(img_path: str, orig_err: str) -> str:
    try:
        sz = os.path.getsize(img_path)
        if sz <= 0:
            return "CORRUPT: Empty 0-byte file"
        with open(img_path, "rb") as fp:
            hdr = fp.read(32)
    except Exception as exc:
        return f"UNSUPPORTED_CODEC: {exc}"

    low_hdr = hdr.lstrip().lower()
    if (
        hdr.startswith(b"\x00\x00\x00\x00")
        or hdr.startswith(b"MZ")
        or hdr.startswith(b"%PDF")
        or hdr.startswith(b"PK\x03\x04")
        or low_hdr.startswith((b"<html", b"<!doc", b"<?xml", b"\xef\xbb\xbf<?x", b"<svg"))
    ):
        return f"CORRUPT: Non-image payload ({orig_err})"

    is_webp = len(hdr) >= 12 and hdr[:4] == b"RIFF" and hdr[8:12] == b"WEBP"
    is_isobmff_img = len(hdr) >= 12 and hdr[4:8] == b"ftyp" and hdr[8:12] in (
        b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1", b"avif", b"avis"
    )
    if hdr.startswith(_STD_IMAGE_SIGS) or is_webp or is_isobmff_img:
        return f"CORRUPT: Damaged/truncated image ({orig_err})"

    return f"UNSUPPORTED_CODEC: {orig_err}"


def _open_rgb_safe(img_path: str, max_dim: int = 0) -> tuple[Image.Image, int, int, int, int, str, str]:
    try:
        with Image.open(img_path) as im:
            orig_w, orig_h = im.size
            has_alpha = 1 if ("A" in im.mode or (im.mode == "P" and "transparency" in im.info)) else 0
            is_animated = 1 if getattr(im, "is_animated", False) else 0
            exif_make = ""
            exif_sw = ""
            try:
                ex = im.getexif()
                if ex:
                    mk = str(ex.get(271) or "").strip()
                    md = str(ex.get(272) or "").strip()
                    exif_make = f"{mk} {md}".strip()[:80]
                    exif_sw = str(ex.get(305) or "").strip()[:80]
            except Exception:
                pass
            if max_dim > 0:
                try:
                    im.draft("RGB", (max_dim, max_dim))
                except Exception:
                    pass
            rgb = ImageOps.exif_transpose(im).convert("RGB")
            rgb.load()
            return rgb, orig_w, orig_h, has_alpha, is_animated, exif_make, exif_sw
    except Exception as pil_exc:
        tid = threading.get_ident()
        tmp_base = os.path.join(tempfile.gettempdir(), f"prism_dec_{os.getpid()}_{tid}")

        def _load_decoded_path(decoded_path: str):
            with Image.open(decoded_path) as s_im:
                orig_w, orig_h = s_im.size
                rgb = s_im.convert("RGB")
                rgb.load()
                return rgb, orig_w, orig_h, 0, 0, "", ""

        # Fallback 1: macOS /usr/bin/sips (HEIC, RAW, PSD, TIFF, BMP, EXR, JP2)
        if sys.platform == "darwin" and os.path.isfile("/usr/bin/sips"):
            tmp_png = f"{tmp_base}_sips.png"
            try:
                res = subprocess.run(
                    ["/usr/bin/sips", "-s", "format", "png", img_path, "--out", tmp_png],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=8,
                )
                if res.returncode == 0 and os.path.exists(tmp_png) and os.path.getsize(tmp_png) > 0:
                    return _load_decoded_path(tmp_png)
            except Exception:
                pass
            finally:
                try:
                    if os.path.exists(tmp_png):
                        os.remove(tmp_png)
                except Exception:
                    pass

        # Fallback 2: ffmpeg (JXL, unusual AVIF/WebP bit-depths, legacy formats)
        ffmpeg_bin = "/opt/homebrew/bin/ffmpeg" if os.path.isfile("/opt/homebrew/bin/ffmpeg") else shutil.which("ffmpeg")
        if ffmpeg_bin:
            tmp_ff = f"{tmp_base}_ff.png"
            try:
                res = subprocess.run(
                    [ffmpeg_bin, "-y", "-v", "error", "-i", img_path, "-frames:v", "1", "-f", "image2", "-vcodec", "png", tmp_ff],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                if res.returncode == 0 and os.path.exists(tmp_ff) and os.path.getsize(tmp_ff) > 0:
                    return _load_decoded_path(tmp_ff)
            except Exception:
                pass
            finally:
                try:
                    if os.path.exists(tmp_ff):
                        os.remove(tmp_ff)
                except Exception:
                    pass

        # Fallback 3: macOS QuickLook (qlmanage)
        if sys.platform == "darwin" and os.path.isfile("/usr/bin/qlmanage"):
            tmp_ql_dir = f"{tmp_base}_ql"
            try:
                os.makedirs(tmp_ql_dir, exist_ok=True)
                res = subprocess.run(
                    ["/usr/bin/qlmanage", "-t", "-s", "1024", "-o", tmp_ql_dir, img_path],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                if res.returncode == 0:
                    for entry in os.listdir(tmp_ql_dir):
                        if entry.lower().endswith(".png"):
                            ql_png = os.path.join(tmp_ql_dir, entry)
                            if os.path.getsize(ql_png) > 0:
                                return _load_decoded_path(ql_png)
            except Exception:
                pass
            finally:
                shutil.rmtree(tmp_ql_dir, ignore_errors=True)

        raise RuntimeError(_classify_decode_failure(img_path, str(pil_exc)))


def compute_geom_and_hash(img_path: str) -> dict:
    try:
        if os.path.getsize(img_path) <= 0:
            raise ValueError("CORRUPT: Empty 0-byte file")
        rgb, orig_w, orig_h, has_alpha, is_animated, exif_make, exif_sw = _open_rgb_safe(img_path, max_dim=512)
        g = rgb.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
        ga = np.asarray(g, dtype=np.int16)
        bits = (ga[:, 1:] > ga[:, :-1]).flatten()
        dhash_int = sum((1 << i) for i, b in enumerate(bits) if b)
        dhash_hex = f"{dhash_int:016x}"

        rgb256 = rgb.resize((256, 256))
        arr = np.asarray(rgb256, dtype=np.int16)
        dx = np.abs(arr[:, 1:] - arr[:, :-1]).max(axis=2)
        dy = np.abs(arr[1:, :] - arr[:-1, :]).max(axis=2)
        flat_ratio = float((dx <= 2).mean() * 0.5 + (dy <= 2).mean() * 0.5)
        unif_rows = float((arr.std(axis=(1, 2)) < 8.0).mean())

        gray256 = np.asarray(rgb256.convert("L"), dtype=np.float32)
        lap = (
            -4.0 * gray256[1:-1, 1:-1]
            + gray256[:-2, 1:-1]
            + gray256[2:, 1:-1]
            + gray256[1:-1, :-2]
            + gray256[1:-1, 2:]
        )
        lap_var = float(lap.var())
        gray_std = float(gray256.std())
        rstd = gray256.std(axis=1)
        top_unif = float((rstd[:28] < 10.0).mean())
        bot_unif = float((rstd[-28:] < 10.0).mean())
        top_mean = float(gray256[:28, :].mean())
        bot_mean = float(gray256[-28:, :].mean())

        return {
            "path": img_path,
            "dhash": dhash_hex,
            "flat_ratio": flat_ratio,
            "unif_rows": unif_rows,
            "lap_var": lap_var,
            "gray_std": gray_std,
            "top_unif": top_unif,
            "bot_unif": bot_unif,
            "top_mean": top_mean,
            "bot_mean": bot_mean,
            "width": int(orig_w),
            "height": int(orig_h),
            "has_alpha": has_alpha,
            "is_animated": is_animated,
            "exif_make": exif_make,
            "exif_sw": exif_sw,
            "decode_error": None,
        }
    except Exception as exc:
        return {
            "path": img_path,
            "dhash": "",
            "flat_ratio": 0.0,
            "unif_rows": 0.0,
            "lap_var": -1.0,
            "gray_std": -1.0,
            "top_unif": 0.0,
            "bot_unif": 0.0,
            "top_mean": 128.0,
            "bot_mean": 128.0,
            "width": 0,
            "height": 0,
            "has_alpha": 0,
            "is_animated": 0,
            "exif_make": "",
            "exif_sw": "",
            "decode_error": str(exc),
        }


def run_apple_vision_ocr(paths: list[str]) -> dict[str, dict]:
    if not (sys.platform == "darwin" and os.path.isfile(FAST_VISION_BIN) and os.access(FAST_VISION_BIN, os.X_OK)):
        return {}
    nonempty = []
    for p in paths:
        try:
            if os.path.getsize(p) > 0:
                nonempty.append(p)
        except Exception:
            pass
    if not nonempty:
        return {}

    timeout_sec = max(8.0, 0.7 * len(nonempty) + 8.0) if len(nonempty) > 1 else 6.0
    proc = subprocess.Popen(
        [FAST_VISION_BIN],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        start_new_session=True,
    )
    try:
        stdout_data, _ = proc.communicate(input="\n".join(nonempty) + "\n", timeout=timeout_sec)
        ocr_map: dict[str, dict] = {}
        for line in (stdout_data or "").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
                ocr_map[d["path"]] = d
            except Exception:
                continue
        return ocr_map
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        try:
            proc.wait(timeout=2.0)
        except Exception:
            pass
        if len(nonempty) == 1:
            return {nonempty[0]: {"path": nonempty[0], "ocr": [], "labels": [], "textArea": 0.0, "textRegions": 0, "boxCount": 0, "boxArea": 0.0, "faceCount": 0, "faceArea": 0.0, "error": "Vision timeout"}}
        mid = len(nonempty) // 2
        merged: dict[str, dict] = {}
        merged.update(run_apple_vision_ocr(nonempty[:mid]))
        merged.update(run_apple_vision_ocr(nonempty[mid:]))
        return merged
    except Exception:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            pass
        return {}


def preprocess_one(img_path: str, preprocess):
    try:
        rgb, _, _, _, _, _, _ = _open_rgb_safe(img_path, max_dim=512)
        rgb.thumbnail((512, 512))
        return img_path, preprocess(rgb), None
    except Exception as exc:
        return img_path, None, str(exc)


CATEGORY_TO_TAG = {
    "MEME": ["Junk", "Meme"],
    "MEME_TEMPLATE": ["Junk", "Meme"],
    "CHAT_SCREEN": ["Junk", "ChatScreen"],
    "SOCIAL_MEDIA_NEWS": ["Junk", "SocialMedia"],
    "INFOGRAPHIC": ["Junk", "Infographic"],
    "ANIME_SHOW": ["Junk", "AnimeShow"],
    "RECEIPT_PAPER": ["Junk", "ReceiptPaper"],
    "OBJECT_CLUTTER": ["Junk", "Object"],
    "BLURRY_HAZY": ["Junk", "Blurry"],
    "UI_ICON": ["Junk", "Icon"],
    "WEB_IMAGE": ["Junk", "WebImage"],
    "WHATSAPP_STICKER": ["Junk", "WhatsAppSticker"],
    "CORRUPT_FILE": ["Junk", "Corrupted"],
}


def build_result_event(img_path: str, category: str, confidence: float, reasoning: str) -> dict:
    raw_cat = str(category or "PERSONAL_PHOTO").strip().upper()
    cat = re.sub(r"[^A-Z_].*$", "", raw_cat).strip("_") or "PERSONAL_PHOTO"
    if cat in ("PERSONAL", "PERSONAL_PHOTOS", "KEEP"):
        cat = "PERSONAL_PHOTO"
    elif cat in ("GOV", "GOVT_ID", "ID"):
        cat = "GOV_ID"
    if confidence <= 0.0:
        confidence = 0.85
    if cat == "NUDITY":
        return {
            "path": img_path,
            "isJunk": False,
            "category": "NUDITY",
            "tags": ["18+"],
            "reason": f"[18+ {int(confidence * 100)}%] {reasoning}",
        }
    is_junk = cat not in KEEP_CATEGORIES and confidence >= 0.35
    tags = list(CATEGORY_TO_TAG.get(cat, ["Junk", "Object"])) if is_junk else []
    return {
        "path": img_path,
        "isJunk": is_junk,
        "category": cat,
        "tags": tags,
        "reason": f"[{cat} {int(confidence * 100)}%] {reasoning}",
    }


def load_manual_feedback() -> dict[str, float]:
    fb_map: dict[str, float] = {}
    if not os.path.exists(FEEDBACK_PATH):
        return fb_map
    try:
        with open(FEEDBACK_PATH, "r", encoding="utf8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                d = json.loads(line)
                fb_map[d["path"]] = float(d["label"])
    except Exception:
        return {}
    return fb_map


def has_non_ascii_text(text: str) -> bool:
    return any(ord(ch) > 127 and ch.isalpha() for ch in text)


def count_readable_words(text: str) -> int:
    if not text:
        return 0
    tokens = re.findall(r"[^\W\d_]+", text, flags=re.UNICODE)
    readable = 0
    for tok in tokens:
        if len(tok) < 2 or len(tok) > 18 or re.search(r"(.)\1\1", tok.lower()):
            continue
        if any(ord(c) > 127 for c in tok):
            readable += 1
            continue
        low = tok.lower()
        vowels = sum(1 for c in low if c in "aeiouy")
        if vowels >= 1 and (vowels / len(low)) >= 0.18:
            readable += 1
    return readable


def _get_torch_device() -> str:
    import torch

    return "mps" if torch.backends.mps.is_available() else "cpu"


def _load_or_build_prototypes(clip_state: dict) -> np.ndarray:
    if os.path.exists(PROTOTYPE_CACHE_PATH):
        try:
            loaded_proto = np.load(PROTOTYPE_CACHE_PATH)
            if loaded_proto.shape == (len(CLIP_GROUPS), 512):
                return loaded_proto.astype(np.float32)
        except Exception:
            pass

    _ensure_clip_loaded(clip_state)
    import torch

    clip_model = clip_state["model"]
    tokenizer = clip_state["tokenizer"]
    device = clip_state["device"]

    group_names = list(CLIP_GROUPS.keys())
    group_matrix_list = []
    with torch.no_grad():
        for gname in group_names:
            tf = clip_model.encode_text(tokenizer(CLIP_GROUPS[gname]).to(device))
            tf /= tf.norm(dim=-1, keepdim=True)
            mean_tf = tf.mean(dim=0, keepdim=True)
            mean_tf /= mean_tf.norm(dim=-1, keepdim=True)
            group_matrix_list.append(mean_tf.squeeze(0).cpu())
    mat = torch.stack(group_matrix_list, dim=0).numpy().astype(np.float32)
    os.makedirs(os.path.dirname(PROTOTYPE_CACHE_PATH), exist_ok=True)
    np.save(PROTOTYPE_CACHE_PATH, mat)
    return mat


def _load_or_build_sort_prototypes(clip_state: dict) -> np.ndarray:
    if os.path.exists(SORT_PROTOTYPE_CACHE_PATH):
        try:
            loaded_sort = np.load(SORT_PROTOTYPE_CACHE_PATH)
            if loaded_sort.shape == (len(SORT_CLIP_KEYS), 512):
                return loaded_sort.astype(np.float32)
        except Exception:
            pass

    _ensure_clip_loaded(clip_state)
    import torch

    clip_model = clip_state["model"]
    tokenizer = clip_state["tokenizer"]
    device = clip_state["device"]

    sort_matrix_list = []
    with torch.no_grad():
        for k in SORT_CLIP_KEYS:
            tf = clip_model.encode_text(tokenizer(SORT_CLIP_GROUPS[k]).to(device))
            tf /= tf.norm(dim=-1, keepdim=True)
            mean_tf = tf.mean(dim=0, keepdim=True)
            mean_tf /= mean_tf.norm(dim=-1, keepdim=True)
            sort_matrix_list.append(mean_tf.squeeze(0).cpu())
    mat = torch.stack(sort_matrix_list, dim=0).numpy().astype(np.float32)
    os.makedirs(os.path.dirname(SORT_PROTOTYPE_CACHE_PATH), exist_ok=True)
    np.save(SORT_PROTOTYPE_CACHE_PATH, mat)
    return mat


def _ensure_clip_loaded(clip_state: dict):
    if clip_state.get("model") is not None:
        return
    import open_clip
    import torch

    device = _get_torch_device()
    emit("status", message=f"Loading {CLIP_MODEL_NAME} locally on {device.upper()}...")
    clip_model, _, preprocess = open_clip.create_model_and_transforms(
        CLIP_MODEL_NAME, pretrained=CLIP_PRETRAINED, device=device
    )
    tokenizer = open_clip.get_tokenizer(CLIP_MODEL_NAME)
    clip_model.eval()
    clip_state["model"] = clip_model
    clip_state["preprocess"] = preprocess
    clip_state["tokenizer"] = tokenizer
    clip_state["device"] = device
    if device == "mps":
        torch.mps.empty_cache()


def _unload_clip(clip_state: dict):
    if clip_state.get("model") is None:
        return
    import torch

    dev = clip_state.get("device")
    clip_state.clear()
    if dev == "mps":
        torch.mps.empty_cache()
    gc.collect()


def _ensure_nsfw_loaded(nsfw_state: dict):
    if nsfw_state.get("model") is not None:
        return
    from transformers import AutoImageProcessor, AutoModelForImageClassification
    import torch

    device = _get_torch_device()
    emit("status", message=f"Loading {NSFW_PRIMARY_MODEL} locally on {device.upper()}...")
    processor = AutoImageProcessor.from_pretrained(NSFW_PRIMARY_MODEL)
    nsfw_model = AutoModelForImageClassification.from_pretrained(NSFW_PRIMARY_MODEL).eval().to(device)
    nsfw_state["model"] = nsfw_model
    nsfw_state["transform"] = lambda im: processor(images=im, return_tensors="pt")["pixel_values"].squeeze(0)
    nsfw_state["device"] = device
    if device == "mps":
        torch.mps.empty_cache()


def _ensure_nsfw_tiebreaker_loaded(nsfw_state: dict):
    if nsfw_state.get("tie_model") is not None:
        return
    from transformers import AutoImageProcessor, AutoModelForImageClassification
    import torch

    device = nsfw_state.get("device") or _get_torch_device()
    emit("status", message=f"Loading {NSFW_TIEBREAKER_MODEL} tie-breaker on {device.upper()}...")
    processor = AutoImageProcessor.from_pretrained(NSFW_TIEBREAKER_MODEL)
    tie_model = AutoModelForImageClassification.from_pretrained(NSFW_TIEBREAKER_MODEL).eval().to(device)
    nsfw_state["tie_model"] = tie_model
    nsfw_state["tie_transform"] = lambda im: processor(images=im, return_tensors="pt")["pixel_values"].squeeze(0)
    if device == "mps":
        torch.mps.empty_cache()
        torch.mps.empty_cache()


def _infer_sort_category(row: dict, cat: str, img_path: str, sort_text_matrix: np.ndarray | None = None) -> str:
    c = str(cat or "PERSONAL_PHOTO").strip().upper()
    if c == "NUDITY":
        return "private_18"
    if c in ("BLURRY_HAZY", "CORRUPT_FILE"):
        return "blurry"
    if c in ("UI_ICON", "WHATSAPP_STICKER"):
        return "icons"
    if c in ("GOV_ID", "RECEIPT_PAPER"):
        return "docs"
    if c in ("MEME", "MEME_TEMPLATE", "SOCIAL_MEDIA_NEWS", "INFOGRAPHIC", "ANIME_SHOW", "WEB_IMAGE"):
        return "memes"
    if c == "CHAT_SCREEN":
        return "screenshots"
    if c == "ERROR":
        return "home"

    labels = {str(lbl).lower() for lbl in (row.get("labels") or [])}
    face_count = int(row.get("face_count") or 0)
    face_area = float(row.get("face_area") or 0.0)
    b_low = os.path.basename(img_path or "").lower()

    # Fast neural similarity across the 7 safe personal buckets using MobileCLIP2-S2 embedding
    clip_scores: dict[str, float] = {k: 0.0 for k in SORT_CLIP_KEYS}
    raw_vec = row.get("clip_vec")
    if sort_text_matrix is not None and raw_vec:
        try:
            vec = np.frombuffer(raw_vec, dtype=np.float16).astype(np.float32)
            v_norm = float(np.linalg.norm(vec))
            if v_norm > 0.0:
                vec = vec / v_norm
                sims = sort_text_matrix @ vec
                for idx, k in enumerate(SORT_CLIP_KEYS):
                    clip_scores[k] = float(sims[idx])
        except Exception:
            pass

    # Calibrate neural scores with deterministic Apple Vision + EXIF signals
    is_food_lbl = bool(labels & {"food", "meal", "dish", "fruit", "berry", "cake", "pizza", "burger", "coffee", "drink", "cup", "mug", "plate", "bowl", "beverage", "dessert", "restaurant", "wine_glass", "snack", "tableware"})
    is_pet_lbl = bool(labels & {"dog", "cat", "pet", "animal", "puppy", "kitten", "bird", "horse", "rabbit", "wildlife", "fish", "aquarium"})
    is_travel_lbl = bool(labels & {"mountain", "beach", "ocean", "sea", "lake", "river", "waterfall", "forest", "tree", "palm_tree", "nature", "landscape", "sunset", "sunset_sunrise", "sky", "blue_sky", "cloud", "hill", "valley", "desert", "snow", "island", "park", "garden", "flower", "outdoor"})
    is_city_lbl = bool(labels & {"cityscape", "building", "street", "road", "architecture", "bridge", "car", "automobile", "vehicle", "traffic", "night_sky", "neon", "concert", "stage", "mall", "shop", "urban", "skyline", "train", "airport", "fireworks"})
    is_people_lbl = bool(labels & {"people", "group", "crowd", "wedding", "party", "family", "portrait", "person", "face", "human", "adult", "child", "teen", "baby", "infant", "smile"})

    if is_food_lbl:
        clip_scores["food"] += 0.055
    if is_pet_lbl:
        clip_scores["pets"] += 0.065
    if (face_count == 1 and face_area >= 0.075) or face_area >= 0.14 or "selfie" in b_low:
        clip_scores["selfies"] += 0.055
    elif face_count >= 2 or (face_count == 1 and is_people_lbl):
        clip_scores["people"] += 0.045
    elif is_people_lbl:
        clip_scores["people"] += 0.028
    if is_travel_lbl:
        clip_scores["travel"] += 0.038
    if is_city_lbl:
        clip_scores["city"] += 0.038

    # Do not route a faceless shot into Selfies/People unless strong CLIP margin confirms a portrait
    candidates = list(SORT_CLIP_KEYS)
    if face_count == 0 and not is_people_lbl:
        if clip_scores["selfies"] < clip_scores["home"] + 0.045:
            clip_scores["selfies"] -= 0.05
        if clip_scores["people"] < clip_scores["home"] + 0.045:
            clip_scores["people"] -= 0.04

    best_key = max(candidates, key=lambda k: clip_scores[k])
    if clip_scores[best_key] > 0.01:
        return best_key

    # Deterministic fallback when clip_vec is absent
    if is_food_lbl:
        return "food"
    if is_pet_lbl:
        return "pets"
    if (face_count == 1 and face_area >= 0.08) or "selfie" in b_low:
        return "selfies"
    if face_count >= 1 or is_people_lbl:
        return "people"
    if is_travel_lbl:
        return "travel"
    if is_city_lbl:
        return "city"
    return "home"


def _infer_video_sort_category(video_path: str) -> str:
    low = os.path.basename(video_path or "").lower()
    if "screen" in low or "record" in low or "rpreplay" in low:
        return "vscreen"
    if "selfie" in low or "vlog" in low or "talk" in low:
        return "vtalk"
    if "travel" in low or "trip" in low or "drive" in low or "road" in low:
        return "vtravel"
    return "vclips"


def _load_cache_rows_for_batch(conn_ref: list[sqlite3.Connection], batch_paths: list[str], total_files: int, counters: dict):
    image_paths: list[str] = []
    stats_map: dict[str, tuple[int, int]] = {}
    cached_rows: dict[str, dict] = {}
    need_vision: list[str] = []
    need_geom_only: list[str] = []

    for p in batch_paths:
        ext = os.path.splitext(p)[1].lower()
        if ext not in IMAGE_EXTENSIONS:
            counters["processed"] += 1
            counters["kept"] += 1
            emit("result", path=p, isJunk=False, category="PERSONAL_PHOTO", sortCategory=_infer_video_sort_category(p), tags=[], reason="Skipped non-image media file")
            continue

        sz, mt = get_file_stat(p)
        stats_map[p] = (sz, mt)
        image_paths.append(p)

        if sz <= 0:
            cached_rows[p] = {"decode_error": "Empty 0-byte file", "clip_vec": None, "nsfw_score": 0.0, "exif_make": "", "exif_sw": ""}
            continue

        row = conn_ref[0].execute(
            """SELECT size, mtime_ns, dhash, flat_ratio, unif_rows, ocr_text, alnum_count,
                      text_area, text_regions, labels_json, decode_error, clip_vec, final_json,
                      box_count, box_area, width, height, has_alpha, vision_ver, lap_var, gray_std, is_animated,
                      top_unif, bot_unif, top_mean, bot_mean, nsfw_score, face_count, face_area,
                      exif_make, exif_sw, clip_model, nsfw_model
               FROM image_features WHERE path = ?""",
            (p,),
        ).fetchone()

        stale_decode_err = bool(
            row
            and row[10] is not None
            and not str(row[10]).startswith(("CORRUPT:", "UNSUPPORTED_CODEC:", "Empty 0-byte"))
        )
        if row and row[0] == sz and row[1] == mt and int(row[18] or 1) >= VISION_SCHEMA_VERSION and not stale_decode_err:
            lap_v = float(row[19]) if row[19] is not None else -1.0
            g_std = float(row[20]) if row[20] is not None else -1.0
            ex_make = row[29]
            ex_sw = row[30]
            valid_clip = row[11] if row[31] == CLIP_MODEL_TAG else None
            valid_nsfw = float(row[26]) if (row[26] is not None and row[32] == NSFW_MODEL_NAME) else -1.0
            cached_rows[p] = {
                "dhash": row[2] or "",
                "flat_ratio": float(row[3] or 0.0),
                "unif_rows": float(row[4] or 0.0),
                "ocr_text": row[5] or "",
                "alnum_count": int(row[6] or 0),
                "text_area": float(row[7] or 0.0),
                "text_regions": int(row[8] or 0),
                "labels": json.loads(row[9] or "[]"),
                "decode_error": row[10],
                "clip_vec": valid_clip,
                "final_json": row[12],
                "box_count": int(row[13] or 0),
                "box_area": float(row[14] or 0.0),
                "width": int(row[15] or 0),
                "height": int(row[16] or 0),
                "has_alpha": int(row[17] or 0),
                "lap_var": lap_v,
                "gray_std": g_std,
                "is_animated": int(row[21] or 0),
                "top_unif": float(row[22] or 0.0),
                "bot_unif": float(row[23] or 0.0),
                "top_mean": float(row[24] if row[24] is not None else 128.0),
                "bot_mean": float(row[25] if row[25] is not None else 128.0),
                "nsfw_score": valid_nsfw,
                "face_count": int(row[27] or 0),
                "face_area": float(row[28] or 0.0),
                "exif_make": ex_make or "",
                "exif_sw": ex_sw or "",
            }
            if (lap_v < 0.0 or g_std < 0.0 or ex_make is None) and row[10] is None:
                need_geom_only.append(p)
        else:
            existing_clip = row[11] if (row and row[0] == sz and row[1] == mt and row[31] == CLIP_MODEL_TAG) else None
            existing_nsfw = float(row[26]) if (row and row[0] == sz and row[1] == mt and row[26] is not None and row[32] == NSFW_MODEL_NAME) else -1.0
            cached_rows[p] = {"clip_vec": existing_clip, "nsfw_score": existing_nsfw, "exif_make": "", "exif_sw": ""}
            need_vision.append(p)

    return image_paths, stats_map, cached_rows, need_vision, need_geom_only


def _run_phase1_for_batch(conn_ref: list[sqlite3.Connection], stats_map: dict, cached_rows: dict, need_vision: list[str], need_geom_only: list[str]):
    if need_geom_only:
        with ThreadPoolExecutor(max_workers=3) as pool:
            for g in pool.map(compute_geom_and_hash, need_geom_only):
                p = g["path"]
                cached_rows[p]["lap_var"] = g["lap_var"]
                cached_rows[p]["gray_std"] = g["gray_std"]
                cached_rows[p]["is_animated"] = g["is_animated"]
                cached_rows[p]["exif_make"] = g["exif_make"]
                cached_rows[p]["exif_sw"] = g["exif_sw"]
                safe_db_exec(
                    conn_ref,
                    "UPDATE image_features SET lap_var = ?, gray_std = ?, is_animated = ?, exif_make = ?, exif_sw = ?, vision_ver = ? WHERE path = ?",
                    (g["lap_var"], g["gray_std"], g["is_animated"], g["exif_make"], g["exif_sw"], VISION_SCHEMA_VERSION, p),
                )
        safe_db_commit(conn_ref)

    if need_vision:
        with ThreadPoolExecutor(max_workers=3) as pool:
            vision_future = pool.submit(run_apple_vision_ocr, need_vision)
            geom_list = list(pool.map(compute_geom_and_hash, need_vision))
            vision_map = vision_future.result()

            for g in geom_list:
                p = g["path"]
                sz, mt = stats_map[p]
                v = vision_map.get(p, {})
                ocr_lines = [s for s in v.get("ocr", []) if s]
                ocr_text = "\n".join(ocr_lines).strip()
                alnum = sum(ch.isalnum() for ch in ocr_text)
                ta = float(v.get("textArea", 0.0))
                tr = int(v.get("textRegions", 0))
                bc = int(v.get("boxCount", 0))
                ba = float(v.get("boxArea", 0.0))
                fc = int(v.get("faceCount", 0))
                fa = float(v.get("faceArea", 0.0))
                w_px = int(v.get("width", 0)) or g["width"]
                h_px = int(v.get("height", 0)) or g["height"]
                h_alpha = 1 if v.get("hasAlpha") else g["has_alpha"]
                labels = [str(x) for x in v.get("labels", []) if x]
                dec_err = g["decode_error"]
                kept_clip = cached_rows.get(p, {}).get("clip_vec")
                kept_nsfw = float(cached_rows.get(p, {}).get("nsfw_score", -1.0))

                cached_rows[p] = {
                    "dhash": g["dhash"],
                    "flat_ratio": g["flat_ratio"],
                    "unif_rows": g["unif_rows"],
                    "lap_var": g["lap_var"],
                    "gray_std": g["gray_std"],
                    "ocr_text": ocr_text,
                    "alnum_count": alnum,
                    "text_area": ta,
                    "text_regions": tr,
                    "labels": labels,
                    "decode_error": dec_err,
                    "clip_vec": kept_clip,
                    "final_json": None,
                    "box_count": bc,
                    "box_area": ba,
                    "face_count": fc,
                    "face_area": fa,
                    "width": w_px,
                    "height": h_px,
                    "has_alpha": h_alpha,
                    "is_animated": g["is_animated"],
                    "top_unif": g["top_unif"],
                    "bot_unif": g["bot_unif"],
                    "top_mean": g["top_mean"],
                    "bot_mean": g["bot_mean"],
                    "nsfw_score": kept_nsfw,
                    "exif_make": g["exif_make"],
                    "exif_sw": g["exif_sw"],
                }
                safe_db_exec(
                    conn_ref,
                    """
                    INSERT OR REPLACE INTO image_features
                    (path, size, mtime_ns, dhash, flat_ratio, unif_rows, ocr_text, alnum_count,
                     text_area, text_regions, labels_json, decode_error, clip_vec, final_json,
                     box_count, box_area, width, height, has_alpha, vision_ver, lap_var, gray_std, is_animated,
                     top_unif, bot_unif, top_mean, bot_mean, nsfw_score, face_count, face_area, exif_make, exif_sw)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        p, sz, mt, g["dhash"], g["flat_ratio"], g["unif_rows"], ocr_text, alnum,
                        ta, tr, json.dumps(labels), dec_err, kept_clip,
                        bc, ba, w_px, h_px, h_alpha, VISION_SCHEMA_VERSION, g["lap_var"], g["gray_std"], g["is_animated"],
                        g["top_unif"], g["bot_unif"], g["top_mean"], g["bot_mean"], kept_nsfw, fc, fa, g["exif_make"], g["exif_sw"],
                    ),
                )
        safe_db_commit(conn_ref)


def _is_nsfw_candidate(row: dict, path: str) -> bool:
    if row.get("decode_error") or float(row.get("nsfw_score", -1.0)) >= 0.0:
        return False
    w_px = row.get("width", 0)
    h_px = row.get("height", 0)
    min_dim = min(w_px, h_px) if (w_px > 0 and h_px > 0) else 9999
    max_dim = max(w_px, h_px) if (w_px > 0 and h_px > 0) else 9999
    if min_dim <= 64 or max_dim <= 100:
        return False
    label_set = {l.lower() for l in row.get("labels", [])}
    strict_baby = {"baby", "infant", "toddler", "diaper", "crib", "cradle", "bassinet", "pediatric"}
    if label_set & strict_baby or ("child" in label_set and "adult" not in label_set):
        return False
    is_clear_text_doc = row.get("text_area", 0.0) >= 0.08 or count_readable_words(row.get("ocr_text", "")) >= 6
    if row.get("flat_ratio", 0.0) >= 0.85 and is_clear_text_doc and not (label_set & {"people", "adult"}):
        return False
    return True


def _run_phase2_clip_and_nsfw_for_batch(
    conn_ref: list[sqlite3.Connection],
    image_paths: list[str],
    cached_rows: dict,
    clip_state: dict,
    nsfw_state: dict,
):
    need_clip = [
        p for p in image_paths
        if cached_rows.get(p, {}).get("decode_error") is None and cached_rows.get(p, {}).get("clip_vec") is None
    ]
    if need_clip:
        import torch

        _ensure_clip_loaded(clip_state)
        clip_model = clip_state["model"]
        preprocess = clip_state["preprocess"]
        device = clip_state["device"]

        with ThreadPoolExecutor(max_workers=3) as io_pool:
            for start in range(0, len(need_clip), CLIP_BATCH_SIZE):
                chunk = need_clip[start:start + CLIP_BATCH_SIZE]
                decoded = list(io_pool.map(lambda p: preprocess_one(p, preprocess), chunk))
                valid_p, valid_t = [], []
                for p, tensor, err in decoded:
                    if err is not None or tensor is None:
                        cached_rows[p]["decode_error"] = err or "Decode failed"
                        safe_db_exec(conn_ref, "UPDATE image_features SET decode_error = ? WHERE path = ?", (cached_rows[p]["decode_error"], p))
                    else:
                        valid_p.append(p)
                        valid_t.append(tensor)

                if valid_t:
                    batch_t = torch.stack(valid_t).to(device)
                    with torch.no_grad():
                        imf = clip_model.encode_image(batch_t)
                        imf /= imf.norm(dim=-1, keepdim=True)
                        vecs = imf.cpu().numpy().astype(np.float16)
                    del batch_t, imf
                    for p, vec in zip(valid_p, vecs):
                        raw_bytes = vec.tobytes()
                        cached_rows[p]["clip_vec"] = raw_bytes
                        safe_db_exec(
                            conn_ref,
                            "UPDATE image_features SET clip_vec = ?, clip_model = ? WHERE path = ?",
                            (raw_bytes, CLIP_MODEL_TAG, p),
                        )
                if device == "mps":
                    torch.mps.empty_cache()
        safe_db_commit(conn_ref)

    need_nsfw = [p for p in image_paths if _is_nsfw_candidate(cached_rows[p], p)]
    if need_nsfw:
        import torch

        _ensure_nsfw_loaded(nsfw_state)
        nsfw_model = nsfw_state["model"]
        nsfw_transform = nsfw_state["transform"]
        device = nsfw_state["device"]

        with ThreadPoolExecutor(max_workers=3) as io_pool:
            for start in range(0, len(need_nsfw), CLIP_BATCH_SIZE):
                chunk = need_nsfw[start:start + CLIP_BATCH_SIZE]
                decoded = list(io_pool.map(lambda p: preprocess_one(p, nsfw_transform), chunk))
                valid_p, valid_t = [], []
                for p, tensor, err in decoded:
                    if err is not None or tensor is None:
                        cached_rows[p]["nsfw_score"] = 0.0
                        safe_db_exec(conn_ref, "UPDATE image_features SET nsfw_score = 0.0 WHERE path = ?", (p,))
                    else:
                        valid_p.append(p)
                        valid_t.append(tensor)

                if valid_t:
                    batch_t = torch.stack(valid_t).to(device)
                    with torch.no_grad():
                        out = nsfw_model(batch_t)
                        logits = out.logits if hasattr(out, "logits") else out
                        probs = logits.softmax(dim=-1).cpu().numpy()
                    del batch_t
                    for p, pr in zip(valid_p, probs):
                        sc = float(pr[1])  # AdamCodd id2label: {0: 'sfw', 1: 'nsfw'}
                        cached_rows[p]["nsfw_score"] = sc
                        safe_db_exec(
                            conn_ref,
                            "UPDATE image_features SET nsfw_score = ?, nsfw_model = ? WHERE path = ?",
                            (sc, NSFW_MODEL_NAME, p),
                        )
                if device == "mps":
                    torch.mps.empty_cache()

        # Secondary Falconsai tie-breaker only on borderline AdamCodd scores (0.12 <= sc < 0.78)
        need_tie = [
            p for p in need_nsfw
            if 0.12 <= float(cached_rows[p].get("nsfw_score", -1.0)) < NSFW_THRESHOLD
        ]
        if need_tie:
            _ensure_nsfw_tiebreaker_loaded(nsfw_state)
            tie_model = nsfw_state["tie_model"]
            tie_transform = nsfw_state["tie_transform"]
            with ThreadPoolExecutor(max_workers=3) as tie_pool:
                for start in range(0, len(need_tie), CLIP_BATCH_SIZE):
                    chunk = need_tie[start:start + CLIP_BATCH_SIZE]
                    decoded = list(tie_pool.map(lambda p: preprocess_one(p, tie_transform), chunk))
                    valid_p, valid_t = [], []
                    for p, tensor, err in decoded:
                        if err is None and tensor is not None:
                            valid_p.append(p)
                            valid_t.append(tensor)
                    if valid_t:
                        batch_t = torch.stack(valid_t).to(device)
                        with torch.no_grad():
                            out = tie_model(batch_t)
                            logits = out.logits if hasattr(out, "logits") else out
                            probs = logits.softmax(dim=-1).cpu().numpy()
                        del batch_t
                        for p, pr in zip(valid_p, probs):
                            fal_sc = float(pr[1])  # Falconsai id2label: {0: 'normal', 1: 'nsfw'}
                            if fal_sc >= 0.85:
                                fused = max(float(cached_rows[p]["nsfw_score"]), fal_sc)
                                cached_rows[p]["nsfw_score"] = fused
                                safe_db_exec(
                                    conn_ref,
                                    "UPDATE image_features SET nsfw_score = ?, nsfw_model = ? WHERE path = ?",
                                    (fused, NSFW_MODEL_NAME, p),
                                )
                    if device == "mps":
                        torch.mps.empty_cache()
        safe_db_commit(conn_ref)


def _compute_image_quality(row: dict, size_bytes: int, cat: str, img_path: str = "") -> str:
    if cat == "CORRUPT_FILE" or size_bytes <= 0 or row.get("decode_error"):
        return "Very Poor"
    w_px = int(row.get("width", 0) or 0)
    h_px = int(row.get("height", 0) or 0)
    lap = float(row.get("lap_var", -1.0) if row.get("lap_var") is not None else -1.0)
    if 0.0 <= lap < 35.0 or cat == "BLURRY_HAZY":
        return "Very Poor"
    ext = os.path.splitext(img_path)[1].lower()
    is_modern = ext in (".webp", ".avif", ".heic", ".heif")
    vp_bpp = 0.008 if is_modern else 0.016
    p_bpp = 0.014 if is_modern else 0.026
    f_bpp = 0.022 if is_modern else 0.042
    max_dim = max(w_px, h_px)
    mp = (w_px * h_px) / 1_000_000.0
    if 0.0 <= lap < 90.0:
        return "Poor"
    if w_px > 0 and h_px > 0:
        bpp = size_bytes / max(1, w_px * h_px)
        if max_dim < 200 or mp < 0.05 or bpp < vp_bpp:
            return "Very Poor"
        if max_dim < 480 or mp < 0.20 or bpp < p_bpp:
            return "Poor"
        if (max_dim >= 900 and lap >= 300.0) or (max_dim >= 1400 and mp >= 1.5):
            tier = "Excellent"
        elif max_dim >= 768 or mp >= 0.50 or lap >= 250.0:
            tier = "Good"
        else:
            tier = "Fair"
        if bpp < f_bpp and tier == "Excellent":
            tier = "Good"
        return tier
    return "Good" if lap >= 200.0 else "Fair"


def _global_record_result(ev: dict, counters: dict, dh: str = "", alnum: int = 0, dhash_decisions: dict | None = None, quality: str | None = None):
    counters["processed"] += 1
    cat = ev.get("category")
    if cat == "NUDITY":
        counters["nudity"] += 1
    elif ev.get("isJunk"):
        counters["junk"] += 1
    else:
        counters["kept"] += 1
    if dh and dhash_decisions is not None:
        dhash_decisions[dh] = (alnum, ev)
    payload = {k: v for k, v in ev.items() if k != "decision_ver"}
    if quality:
        payload["quality"] = quality
    emit("result", **payload)


def _process_batch_classification(
    conn_ref: list[sqlite3.Connection],
    image_paths: list[str],
    stats_map: dict,
    cached_rows: dict,
    group_text_matrix: np.ndarray,
    fb_map: dict[str, float],
    dhash_decisions: dict[str, tuple[int, dict]],
    clip_state: dict,
    counters: dict,
    no_llm: bool = True,
    qwen_state: dict | None = None,
    sort_text_matrix: np.ndarray | None = None,
    sort_fusion_state: dict | None = None,
):
    def _record_result(ev: dict, ctrs: dict, dh: str = "", alnum: int = 0, dhash_dec: dict | None = None, quality: str | None = None):
        if "sortCategory" not in ev:
            r = cached_rows.get(ev.get("path", ""), {})
            ev["sortCategory"] = _infer_sort_category(
                r, str(ev.get("category", "")), str(ev.get("path", "")), sort_text_matrix=sort_text_matrix
            )
        _global_record_result(ev, ctrs, dh, alnum, dhash_dec, quality=quality)

    fusion_preds: dict[str, tuple[str, float]] = {}
    if sort_fusion_state is not None:
        fusion_candidates = [
            (p, cached_rows[p], stats_map[p][0])
            for p in image_paths
            if not cached_rows[p].get("decode_error") and cached_rows[p].get("clip_vec")
        ]
        fusion_preds = predict_sort_fusion_batch(
            sort_fusion_state, fusion_candidates, group_text_matrix, sort_text_matrix
        )

    uncertain_text: list[dict] = []
    uncertain_textless: list[dict] = []

    for p in image_paths:
        row = cached_rows[p]
        sz = stats_map[p][0]
        def _emit_row(ev: dict, dh_val: str = "", alnum_val: int = 0, d_map: dict | None = None):
            q = _compute_image_quality(row, sz, str(ev.get("category", "")), p)
            _record_result(ev, counters, dh_val, alnum_val, d_map, quality=q)

        if row.get("decode_error") or not row.get("clip_vec"):
            err_msg = str(row.get("decode_error") or "Missing embedding")
            if err_msg.startswith("UNSUPPORTED_CODEC:"):
                _record_result(
                    {"path": p, "isJunk": False, "category": "ERROR", "tags": [], "reason": f"Skipped unsupported codec (not marked corrupted): {err_msg}"},
                    counters,
                )
            else:
                _emit_row(
                    build_result_event(p, "CORRUPT_FILE", 0.99, f"Corrupt/unreadable image: {err_msg}"),
                )
            continue

        if fb_map.get(p) == 0.0:
            _record_result(
                {"path": p, "isJunk": False, "category": "PERSONAL_PHOTO", "tags": [], "reason": "Preserved by manual user Untag feedback"},
                counters,
            )
            continue

        w_px = row.get("width", 0)
        h_px = row.get("height", 0)
        min_dim = min(w_px, h_px) if (w_px > 0 and h_px > 0) else 9999
        max_dim = max(w_px, h_px) if (w_px > 0 and h_px > 0) else 9999
        sz = stats_map[p][0]
        p_low = p.lower()
        b_low = os.path.basename(p).lower()
        is_id_name = any(k in b_low for k in ("id card", "passport", "aadhar", "aadhaar", "pan card"))

        ext_cur = os.path.splitext(p)[1].lower()
        aspect_cur = (w_px / h_px) if (w_px > 0 and h_px > 0) else 0.0
        is_wa_sticker = (
            ext_cur == ".webp"
            and (
                b_low.startswith("stk-")
                or "/whatsapp stickers/" in p_low
                or (w_px == 512 and h_px == 512)
                or row.get("is_animated", 0) == 1
                or (row.get("has_alpha", 0) == 1 and max_dim <= 640)
            )
        )
        if is_wa_sticker and float(row.get("nsfw_score", -1.0)) < NSFW_THRESHOLD:
            _record_result(
                build_result_event(p, "WHATSAPP_STICKER", 0.98, f"WhatsApp Sticker ({w_px}x{h_px}, webp, alpha={row.get('has_alpha', 0)}, anim={row.get('is_animated', 0)})"),
                counters,
            )
            continue

        is_cam_exif_early = bool(str(row.get("exif_make", "")).strip())
        is_tiny_software_icon = (
            any(h in p_low for h in SOFTWARE_TRASH_PATH_HINTS)
            or min_dim <= 48
            or (row["has_alpha"] and row["flat_ratio"] >= 0.88 and sz <= 30 * 1024 and not is_id_name)
        )
        if is_tiny_software_icon:
            _record_result(
                build_result_event(p, "UI_ICON", 0.96, f"Software/UI icon ({w_px}x{h_px}, {sz//1024}KB)"),
                counters,
            )
            continue

        if p in fusion_preds:
            pred_cat, pred_conf = fusion_preds[p]
            ai_cat, is_junk, tags = SORT_CATEGORY_RESULT_META.get(pred_cat, ("PERSONAL_PHOTO", False, []))
            dh = row.get("dhash", "")
            _emit_row(
                {
                    "path": p,
                    "isJunk": is_junk,
                    "category": ai_cat,
                    "sortCategory": pred_cat,
                    "tags": list(tags),
                    "reason": f"Fine-tuned MobileCLIP Neural Sort ({pred_cat}, {pred_conf * 100:.1f}%)",
                },
                dh,
                int(row.get("alnum_count") or 0),
                None,
            )
            continue

        is_extreme_strip = (w_px > 0 and h_px > 0) and (
            min_dim <= 140 or ((aspect_cur >= 4.0 or aspect_cur <= 0.25) and max_dim >= 350 and not is_cam_exif_early)
        )
        if (
            min_dim <= 64
            or max_dim <= 100
            or is_extreme_strip
            or (row["has_alpha"] and row["flat_ratio"] >= 0.85 and sz <= 50 * 1024 and not is_id_name)
        ):
            _record_result(
                build_result_event(p, "UI_ICON", 0.96, f"Software/UI icon or banner strip ({w_px}x{h_px}, {sz//1024}KB)"),
                counters,
            )
            continue

        labels = row.get("labels", [])
        label_set = {l.lower() for l in labels}
        face_count = int(row.get("face_count", 0))
        face_area = float(row.get("face_area", 0.0))
        has_real_face = face_count >= 1
        has_people = bool(label_set & PEOPLE_LABELS)
        has_art_lbl = bool(label_set & ART_ILLUSTRATION_LABELS)
        has_outdoor = bool(label_set & OUTDOOR_MEMORY_LABELS)
        has_scenic = bool(label_set & SCENIC_TRAVEL_LABELS)
        has_clutter_lbl = bool(label_set & CLUTTER_OBJECT_LABELS)
        has_worksite_lbl = (
            bool(label_set & (WORKSITE_TOOL_LABELS - {"tool"}))
            or ("tool" in label_set and not has_real_face and not has_people and bool(labels) and labels[0].lower() in ("tool", "pliers", "cord", "material"))
        )
        has_faceless_clutter_lbl = (
            bool(label_set & FACELESS_CLUTTER_LABELS)
            and ("crowd" not in label_set)
            and (not has_people or (bool(labels) and labels[0].lower() in ("material", "curtain", "bedding", "textile", "bathroom", "computer", "laptop")))
        )
        has_baby_lbl = bool(label_set & BABY_SAFE_LABELS)

        vec = np.frombuffer(row["clip_vec"], dtype=np.float16).astype(np.float32)
        sims = group_text_matrix @ vec
        (
            s_mem, s_gov, s_chat, s_anime, s_paper, s_obj, s_cand, s_celeb,
            s_nude, s_baby, s_kiss, s_couple, s_masked, s_open,
        ) = [float(x) for x in sims]

        ocr_text = re.sub(
            r"(?im)^(?:shot\s+on\s+(?:poco(?:\s+f1)?|mi\b.*|redmi.*|oneplus.*|realme.*|vivo.*|oppo.*)|poco|(?:mi|ai)\s+(?:dual|triple|quad)\s+camera|[●•\s]+)\s*$",
            "",
            row["ocr_text"],
        ).strip()
        readable_words = count_readable_words(ocr_text)
        flat = row["flat_ratio"]
        lap_var = row.get("lap_var", -1.0)
        gray_std = row.get("gray_std", -1.0)
        top_unif = row.get("top_unif", 0.0)
        bot_unif = row.get("bot_unif", 0.0)
        top_mean = row.get("top_mean", 128.0)
        bot_mean = row.get("bot_mean", 128.0)
        nsfw_score = float(row.get("nsfw_score", -1.0))
        dh = row["dhash"]
        alnum = sum(ch.isalnum() for ch in ocr_text)
        ocr_lower = (ocr_text + " " + b_low).lower()
        has_receipt_kw = any(kw in ocr_lower for kw in RECEIPT_PAPER_KEYWORDS)
        has_gov_kw = (is_id_name or any(kw in ocr_lower for kw in GOV_ID_KEYWORDS)) and not has_receipt_kw
        has_ui_kw = any(kw in ocr_lower for kw in SCREENSHOT_UI_KEYWORDS)
        has_greeting_kw = bool(GREETING_FORWARD_RE.search(ocr_lower))
        has_camera_exif = bool(str(row.get("exif_make", "")).strip())
        is_ecommerce_ui = bool(SRC_ECOMMERCE_RE.search(p_low))
        is_screenshot_fn = bool(SRC_SCREENSHOT_RE.search(b_low))
        is_social_share_fn = (
            bool(SRC_SOCIAL_SHARE_RE.search(b_low))
            or "/instagram/" in p_low
            or "/gbwhatsapp/" in p_low
            or "/pinterest/" in p_low
        ) and not CAMERA_FILENAME_RE.match(b_low)
        is_md5_32hex = bool(MD5_32HEX_RE.match(b_low))
        is_ts_13digit = bool(TS_13DIGIT_RE.match(b_low))
        is_fb_cdn = bool(FB_CDN_RE.match(b_low))
        is_pin_dim = (not has_camera_exif) and (w_px in PINTEREST_WIDTHS)
        is_wallpaper_name = (not has_camera_exif) and (
            (not CAMERA_FILENAME_RE.match(b_low) and bool(WALLPAPER_PATH_RE.search(p_low)))
            or ("/aot wallpapers/" in p_low)
            or ("/wallpapers/" in p_low)
            or b_low.startswith("albumart_")
            or b_low.startswith("images.")
            or ("wallpaper" in ocr_lower)
        )
        has_clock = bool(re.search(r"\b(?:[01]?\d|2[0-3])[:.-][0-5]\d\b", ocr_text))
        has_script_boxes = (row.get("box_count", 0) >= 2 or row.get("box_area", 0.0) >= 0.025) and not has_people
        non_ascii = has_non_ascii_text(ocr_text)
        is_phone_ui_bar = (
            (0.40 <= aspect_cur <= 0.52)
            and (
                (bot_unif >= 0.70 and (bot_mean < 22.0 or bot_mean > 235.0) and top_unif >= 0.45)
                or (has_clock and (top_unif >= 0.30 or bot_unif >= 0.30))
            )
        )
        has_story_draft_kw = any(k in ocr_lower for k in ("your stories", "your story", "close friends", "add to story"))
        has_screenshot_lbl = ("screenshot" in label_set) and not (has_people and has_story_draft_kw) and (
            (not has_people)
            or readable_words >= 3
            or alnum >= 12
            or has_clock
            or has_ui_kw
            or (0.40 <= aspect_cur <= 0.50 and (alnum >= 2 or bot_unif >= 0.70))
            or (aspect_cur >= 1.95 and alnum >= 4)
            or flat >= 0.72
        )
        is_tall_screen = (
            (0.38 <= aspect_cur <= 0.52)
            and (not has_people)
            and (has_screenshot_lbl or readable_words >= 3 or flat >= 0.70)
        )

        # 1. Strict Gov IDs (keep official IDs safe)
        if has_gov_kw and s_gov >= 0.16 and s_gov >= s_chat - 0.03 and not has_screenshot_lbl and not is_phone_ui_bar:
            _record_result(
                {"path": p, "isJunk": False, "category": "GOV_ID", "tags": [], "reason": f"Protected official ID ({s_gov:.3f})"},
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 1b. Downloaded Desktop / Anime / Game Wallpapers & Album Art (skip if explicit 18+ NSFW)
        if nsfw_score < NSFW_THRESHOLD and (
            (is_wallpaper_name and not has_gov_kw)
            or (
                has_art_lbl
                and not has_camera_exif
                and not ("brick" in label_set and "foliage" in label_set)
                and not has_gov_kw
                and not has_baby_lbl
                and not has_real_face
                and not ("statue" in label_set or "arch" in label_set)
                and (not has_people or s_anime >= max(s_cand, s_mem) - 0.01)
            )
        ):
            cat = "ANIME_SHOW" if (has_art_lbl or "/aot wallpapers/" in p_low or s_anime >= s_celeb) else "WEB_IMAGE"
            _record_result(
                build_result_event(p, cat, 0.92, f"Downloaded wallpaper / artwork / illustration ({b_low[:30]})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 1c. 100% Local Offline Explicit Adult Nudity & Intimate/Kissing Check (AdamCodd/vit-base-nsfw-detector + CLIP guard)
        has_strict_baby_lbl = (
            bool(label_set & {"baby", "infant", "toddler", "diaper", "crib", "cradle", "bassinet", "pediatric"})
            or ("child" in label_set and "adult" not in label_set)
        )
        is_explicit_nude = (
            nsfw_score >= NSFW_THRESHOLD
            or (
                nsfw_score >= 0.38
                and ((s_kiss - s_couple) >= 0.08 or s_nude >= 0.19)
                and not (has_camera_exif and s_cand >= s_nude and (s_kiss - s_couple) < 0.05)
            )
        )
        is_extreme_blur_smear = (0.0 <= lap_var < 18.0 and not has_real_face)
        if (
            is_explicit_nude
            and not is_extreme_blur_smear
            and not has_strict_baby_lbl
            and not has_gov_kw
            and not is_wallpaper_name
            and (s_nude - s_baby) >= 0.02
        ):
            _record_result(
                build_result_event(p, "NUDITY", max(nsfw_score, 0.85), f"Local offline Nudity/Intimate detection (nsfw={nsfw_score:.3f}, kiss-safe={s_kiss - s_couple:+.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # Cached edge-case verdict (only honor verdicts matching current PIPELINE_DECISION_VERSION)
        if not no_llm and row.get("final_json"):
            try:
                ev = json.loads(row["final_json"])
                if ev.get("decision_ver") == PIPELINE_DECISION_VERSION:
                    _record_result(ev, counters, dh, alnum, dhash_decisions)
                    continue
            except Exception:
                pass

        if dh and dh in dhash_decisions:
            prev_alnum, prev = dhash_decisions[dh]
            if abs(alnum - prev_alnum) < 12 and not (prev.get("isJunk") and prev.get("category") == "OBJECT_CLUTTER" and has_real_face):
                counters["dedup"] += 1
                counters["processed"] += 1
                if prev.get("category") == "NUDITY":
                    counters["nudity"] += 1
                elif prev.get("isJunk"):
                    counters["junk"] += 1
                else:
                    counters["kept"] += 1
                sort_cat = prev.get("sortCategory") or _infer_sort_category(
                    row, str(prev.get("category", "")), p, sort_text_matrix=sort_text_matrix
                )
                emit("result", path=p, isJunk=prev["isJunk"], category=prev["category"], sortCategory=sort_cat, tags=prev["tags"], reason=f"Duplicate dHash ({prev['category']})")
                continue

        # 2. Blurry / Smudged / Dark-Void / Fog & Haze Camera Images (conservative: protect portraits, food & scenery)
        is_ui_text = alnum >= 6 or row.get("box_count", 0) >= 2
        has_dining_early = bool(label_set & {"food", "fruit", "berry", "plate", "tableware", "bowl", "cup", "mug", "wine_glass", "drink", "cake", "dessert", "meal", "dish"})
        is_dark_blur_void = (
            0.0 <= lap_var
            and (
                (lap_var <= 32.0 and gray_std <= 20.0)
                or (lap_var <= 85.0 and gray_std <= 12.0)
            )
            and ("crowd" not in label_set)
            and ("cityscape" not in label_set)
            and not bool(label_set & {"fireworks", "pyrotechnics", "sparkler"})
            and not is_ui_text
            and row["text_area"] < 0.02
            and not has_real_face
            and not has_scenic
            and not has_dining_early
        )
        is_severe_smudge = 0.0 <= lap_var and not is_ui_text and (
            lap_var < 15.0
            or (not has_real_face and not has_scenic and not has_dining_early and lap_var < 22.0)
        )
        is_fog_haze = ("haze" in label_set) and not has_real_face and not has_scenic and not is_ui_text and 0.0 <= lap_var < 85.0
        if 0.0 <= lap_var and not is_ui_text and (
            is_dark_blur_void
            or is_severe_smudge
            or is_fog_haze
            or (not has_people and not has_real_face and not has_scenic and not has_dining_early and lap_var < 42.0 and gray_std < 26.0 and flat < 0.72)
        ):
            _record_result(
                build_result_event(p, "BLURRY_HAZY", 0.91, f"Blurry/smudged/dark/hazy image (sharpness={lap_var:.1f}, contrast={gray_std:.1f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 3. Phone Screenshots, Ecommerce/Payment App UIs, Insta/FB/GBWhatsApp Screens
        is_app_ui_chrome = (
            top_unif >= 0.25
            or bot_unif >= 0.25
            or has_clock
            or "@" in ocr_text
            or has_ui_kw
            or row["text_area"] >= 0.025
            or readable_words >= 3
            or flat >= 0.65
            or not has_real_face
            or ("like" in ocr_lower and "comment" in ocr_lower)
            or "following" in ocr_lower
            or "followers" in ocr_lower
        )
        is_ecommerce_capture = is_ecommerce_ui and not has_gov_kw and (readable_words >= 2 or row["text_area"] >= 0.008 or flat >= 0.45 or not has_real_face)
        is_named_screenshot_junk = is_screenshot_fn and not has_gov_kw and (is_app_ui_chrome or face_area < 0.05)
        if (
            (has_screenshot_lbl and (not (has_outdoor and has_people) or alnum >= 3 or s_chat >= s_mem))
            or is_tall_screen
            or is_phone_ui_bar
            or has_ui_kw
            or is_ecommerce_capture
            or is_named_screenshot_junk
        ):
            cat = "SOCIAL_MEDIA_NEWS" if (("@" in ocr_text or "instagram" in b_low or "facebook" in b_low) and not is_ecommerce_capture) else "CHAT_SCREEN"
            _record_result(
                build_result_event(p, cat, 0.93, f"Phone/app/social/ecommerce screenshot (aspect={aspect_cur:.2f}, src={b_low[:28]})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 4. Greeting Cards / Caption Banner Memes / Quote Overlays / Social Handle Posts / Strong Meme CLIP
        is_story_draft_meme = has_people and has_story_draft_kw and row["text_area"] < 0.25
        has_caption_banner = (
            row["text_area"] >= 0.070
            and readable_words >= 4
            and not has_gov_kw
            and (top_mean >= 210.0 or top_mean <= 45.0 or bot_mean >= 210.0 or bot_mean <= 45.0)
            and (top_unif >= 0.10 or bot_unif >= 0.10)
            and s_chat >= s_mem - 0.03
        )
        has_quote_overlay = (
            row["text_area"] >= 0.085
            and readable_words >= 7
            and not has_gov_kw
            and (not has_real_face or s_chat >= max(s_mem, s_cand) - 0.01)
            and s_chat >= s_mem - 0.03
        )
        has_social_quote = (
            is_social_share_fn
            and not has_camera_exif
            and not has_gov_kw
            and not has_baby_lbl
            and not has_real_face
            and (row["text_area"] >= 0.05 or readable_words >= 4)
            and s_chat >= s_mem - 0.05
        )
        has_ecard_art = (row["text_area"] >= 0.12 and (s_anime - s_cand) >= 0.045 and not has_gov_kw)
        non_ascii_eff = non_ascii and not (has_camera_exif and has_real_face and len(ocr_text.strip()) <= 4 and row["text_area"] < 0.06)
        has_dining_drink_lbl = bool(label_set & {"food", "fruit", "berry", "strawberry", "plate", "tableware", "utensil", "bowl", "cup", "mug", "wine_glass", "drink", "bottle", "cake", "fireworks", "pyrotechnics", "candle"})
        if not is_story_draft_meme and (
            (has_greeting_kw and not has_gov_kw and (not has_people or row["text_area"] >= 0.04 or "tag your" in ocr_lower))
            or has_caption_banner
            or has_quote_overlay
            or has_social_quote
            or has_ecard_art
            or (row["text_area"] >= 0.12 and (readable_words >= 3 or non_ascii_eff) and not (has_real_face and flat < 0.40 and s_mem > s_chat + 0.02) and (not has_people or s_chat >= s_mem - 0.04 or row["text_area"] >= 0.14))
            or (non_ascii_eff and row["text_area"] >= 0.06 and bot_mean >= 210.0)
            or ("@" in ocr_text and readable_words >= 2)
            or ("follow" in ocr_lower and readable_words >= 2 and row["text_area"] >= 0.008)
            or ((s_chat - s_mem) >= 0.045 and not (has_camera_exif and has_dining_drink_lbl) and (readable_words >= 3 or (not has_camera_exif and not has_people and row["text_area"] >= 0.01) or (row["text_area"] >= 0.03 and readable_words >= 1)))
        ):
            cat = "SOCIAL_MEDIA_NEWS" if ("@" in ocr_text or "follow" in ocr_lower or is_social_share_fn) else "MEME"
            _record_result(
                build_result_event(p, cat, 0.90, f"Social/greeting/meme text overlay (ta={row['text_area']:.3f}, chat={s_chat:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 4b. Masked / Covered Face Selfies
        if has_people and s_masked >= 0.27 and (s_masked - s_open) >= 0.11 and not has_gov_kw and not has_baby_lbl:
            _record_result(
                build_result_event(p, "OBJECT_CLUTTER", 0.88, f"Masked/covered face photo (mask={s_masked:.3f} vs open={s_open:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 5. Low-KB Web / Pinterest MD5-Hash / FB-CDN / Social Downloads without Camera EXIF
        is_web_hash_source = (
            not has_camera_exif
            and not has_gov_kw
            and not has_baby_lbl
            and (is_md5_32hex or is_fb_cdn or "pinterest" in p_low or b_low.startswith("pin"))
            and (
                is_pin_dim
                or not has_real_face
                or face_area < 0.03
                or s_anime >= s_cand - 0.02
                or flat >= 0.65
                or row["text_area"] >= 0.03
                or sz <= 110 * 1024
            )
        )
        if (
            is_web_hash_source
            or (0 < sz <= 60 * 1024 and min_dim <= 900 and max_dim <= 1400 and not has_camera_exif and (s_celeb - s_cand) >= 0.045 and s_mem < 0.165 and not has_receipt_kw)
            or (0 < max_dim <= 450 and min_dim <= 300 and not has_people and not has_real_face and not has_baby_lbl and not has_gov_kw and not has_camera_exif)
        ):
            cat = "ANIME_SHOW" if (has_art_lbl or s_anime >= max(s_cand, s_celeb)) else "WEB_IMAGE"
            _record_result(
                build_result_event(p, cat, 0.90, f"Web/Pinterest/hash/thumbnail download ({w_px}x{h_px}, {sz//1024}KB, exif={has_camera_exif})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 5b. Small UI Icons / Game Asset Sprites
        if (
            ext_cur == ".ico"
            or (not has_camera_exif and not has_gov_kw and not has_baby_lbl and 0 < max_dim <= 256 and 0 < min_dim <= 256)
        ):
            _record_result(
                build_result_event(p, "UI_ICON", 0.92, f"Small icon/asset ({w_px}x{h_px}, ext={ext_cur})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 6. Explicit Receipt / Invoice / Form / Invitation / Vehicle Card / Medicine Strip match
        if has_receipt_kw and not (has_real_face and flat < 0.55):
            _record_result(
                build_result_event(p, "RECEIPT_PAPER", 0.92, "Receipt/bill/form/invitation/card match"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 7. Worksite/Guitar/Tools/Wires & Non-Face Object/Textile/Bed/Vehicle Clutter
        has_doc_or_box_lbl = bool(label_set & {"document", "printed_page", "handwriting", "receipt", "invoice", "envelope", "box", "carton", "packaging"})
        has_food_or_celebration_lbl = has_dining_drink_lbl
        has_strict_worksite_lbl = bool(label_set & {"hardhat", "safety_vest", "pliers", "pylon", "railroad", "track_rail", "cord", "wire", "cable", "ladder", "scaffolding"})
        if (
            (has_strict_worksite_lbl and not has_baby_lbl and not has_gov_kw and (not has_camera_exif or face_area < 0.08))
            or (has_worksite_lbl and not has_baby_lbl and not (has_real_face and (face_area >= 0.03 or (has_people and not has_strict_worksite_lbl))))
            or (has_faceless_clutter_lbl and not has_people and not has_real_face and not has_baby_lbl and not has_scenic and not has_food_or_celebration_lbl and s_obj >= s_mem - 0.02)
            or (has_clutter_lbl and not has_people and not has_scenic and not has_food_or_celebration_lbl and s_obj >= s_mem - 0.025)
        ):
            _record_result(
                build_result_event(p, "OBJECT_CLUTTER", 0.89, f"Object/worksite/guitar/faceless clutter ({labels[:4]})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 8. Independent Meme Check (never shadowed by ANIME_SHOW) + Unified Junk Selection
        meme_margin = s_chat - s_mem
        if (
            not is_story_draft_meme
            and not (has_camera_exif and has_dining_drink_lbl and not has_receipt_kw and not is_phone_ui_bar)
            and (
                (meme_margin >= 0.025 and (readable_words >= 3 or (not has_people and not has_camera_exif and not has_outdoor and flat >= 0.72 and row["text_area"] >= 0.015)))
                or (meme_margin >= 0.035 and not has_camera_exif and not has_baby_lbl and not has_gov_kw)
            )
        ):
            meme_cat = "CHAT_SCREEN" if flat >= 0.72 else "MEME"
            _record_result(
                build_result_event(p, meme_cat, min(0.98, 0.78 + meme_margin * 2.0), f"Detected {meme_cat} ({s_chat:.3f} vs mem={s_mem:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        junk_candidates = [
            ("RECEIPT_PAPER", s_paper),
            ("ANIME_SHOW", s_anime),
            ("CHAT_SCREEN" if flat >= 0.72 else "MEME", s_chat),
            ("OBJECT_CLUTTER", s_obj),
        ]
        best_cat, best_score = max(junk_candidates, key=lambda kv: kv[1])
        junk_margin = best_score - s_mem

        if (
            best_cat == "ANIME_SHOW"
            and best_score >= 0.135
            and not has_gov_kw
            and not has_strict_baby_lbl
            and (not has_camera_exif or bool(label_set & ({"screenshot", "screen", "monitor", "television"} | ART_ILLUSTRATION_LABELS)))
            and (
                (bool(label_set & (ART_ILLUSTRATION_LABELS | {"screenshot"})) and junk_margin >= -0.015)
                or (flat >= 0.55 and junk_margin >= 0.010)
                or (not (has_people and has_outdoor) and not has_camera_exif and junk_margin >= 0.020)
                or (not (has_people and has_outdoor) and junk_margin >= 0.055)
            )
        ):
            _record_result(
                build_result_event(p, "ANIME_SHOW", 0.88, f"Detected anime/show ({best_score:.3f} vs mem={s_mem:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        if (
            best_cat == "RECEIPT_PAPER"
            and not has_people
            and s_paper >= s_gov
            and not (has_food_or_celebration_lbl and not (label_set & {"document", "receipt", "invoice", "printed_page"}))
            and (has_receipt_kw or (not has_camera_exif and (has_doc_or_box_lbl or readable_words >= 4 or junk_margin >= 0.050)) or (has_camera_exif and has_doc_or_box_lbl and readable_words >= 4))
        ):
            _record_result(
                build_result_event(p, "RECEIPT_PAPER", min(0.97, 0.78 + max(0.0, junk_margin) * 2.0), f"Paper/receipt/card/package ({best_score:.3f} vs mem={s_mem:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        if (
            not has_people
            and not has_scenic
            and not has_food_or_celebration_lbl
            and (
                (best_cat == "OBJECT_CLUTTER" and junk_margin >= 0.010)
                or (has_clutter_lbl and not has_outdoor and s_obj >= s_mem - 0.020)
            )
        ):
            _record_result(
                build_result_event(p, "OBJECT_CLUTTER", min(0.96, 0.76 + max(0.0, s_obj - s_mem) * 2.0), f"Object/room/product/outfit ({s_obj:.3f} vs mem={s_mem:.3f})"),
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 9. Clear Personal Memories
        top_junk_score = max(s_chat, s_anime, s_paper, s_obj)
        if (
            is_story_draft_meme
            or (has_people and not has_screenshot_lbl and not is_phone_ui_bar and not has_ui_kw and row["text_area"] < 0.08 and (s_chat - s_mem) < 0.045 and s_mem >= s_paper - 0.02 and (readable_words < 18 or s_mem >= s_chat - 0.02))
            or (readable_words < 3 and not has_script_boxes and not non_ascii_eff and s_mem >= top_junk_score - 0.01)
            or (has_camera_exif and not has_gov_kw and not has_doc_or_box_lbl and not has_receipt_kw and not has_screenshot_lbl and not is_phone_ui_bar and not has_ui_kw and not is_ecommerce_capture and not has_clutter_lbl and (has_scenic or has_food_or_celebration_lbl or has_real_face or bool(label_set & {"fire", "flame", "lighting"})))
        ):
            _record_result(
                {"path": p, "isJunk": False, "category": "PERSONAL_PHOTO", "tags": [], "reason": f"Personal memory (mem={s_mem:.3f}, junk={top_junk_score:.3f})"},
                counters, dh, alnum, dhash_decisions,
            )
            continue

        # 10. Uncertain boundary
        visual_hint = "object-or-screen" if top_junk_score > s_mem else "personal-photo-or-mixed"
        item_payload = {
            "path": p,
            "dhash": dh,
            "alnum": alnum,
            "has_people": has_people,
            "has_outdoor": has_outdoor,
            "has_camera_exif": has_camera_exif,
            "visual_hint": visual_hint,
            "labels": labels,
            "flat_ratio": flat,
            "text_area": row["text_area"],
            "has_script_boxes": has_script_boxes,
            "top_junk_cat": "MEME" if s_chat >= max(s_paper, s_obj) else ("RECEIPT_PAPER" if s_paper >= s_obj else "OBJECT_CLUTTER"),
            "margin": top_junk_score - s_mem,
            "ocr_text": ocr_text or "(No text detected)",
        }
        if readable_words >= 3 or (alnum >= 12 and flat >= 0.60):
            uncertain_text.append(item_payload)
        else:
            uncertain_textless.append(item_payload)

    # Phase 3B: Safe personal routing on uncertain textless items (never force into delete-prone categories)
    if uncertain_textless:
        for item in uncertain_textless:
            ev = {"path": item["path"], "isJunk": False, "category": "PERSONAL_PHOTO", "tags": [], "reason": "Neural semantic sort: safe personal classification"}
            _record_result(ev, counters)

    # Phase 3C: Strict conservative threshold for text edge cases (only flag clear memes/screenshots with high margin; default to safe personal sort)
    if uncertain_text:
        for item in uncertain_text:
            allow_junk = (
                (item.get("top_junk_cat") in ("MEME", "CHAT_SCREEN") and item.get("margin", 0.0) >= 0.060 and not item.get("has_camera_exif"))
                if item.get("has_people")
                else (item.get("top_junk_cat") in ("MEME", "CHAT_SCREEN", "RECEIPT_PAPER") and item.get("margin", 0.0) >= 0.045 and item.get("flat_ratio", 0.0) >= 0.68)
            )
            if allow_junk:
                ev = build_result_event(item["path"], item.get("top_junk_cat", "MEME"), 0.78, "High-margin text/UI classification")
            else:
                ev = {"path": item["path"], "isJunk": False, "category": "PERSONAL_PHOTO", "tags": [], "reason": "Neural semantic sort: personal memory"}
            _record_result(ev, counters, item.get("dhash", ""), item.get("alnum", 0), dhash_decisions)


def main():
    raw_input = sys.stdin.read()
    try:
        payload = json.loads(raw_input)
        paths = payload.get("paths", [])
    except Exception as exc:
        emit("error", message=f"Invalid worker input: {exc}")
        return

    if not paths:
        emit("done")
        return

    no_llm = ("--no-llm" in sys.argv) or bool(payload.get("noLlm")) or (os.environ.get("PRISM_NO_LLM") == "1")
    total_files = len(paths)
    total_batches = (total_files + MACRO_BATCH_SIZE - 1) // MACRO_BATCH_SIZE

    conn_ref = [init_cache_db()]
    fb_map = load_manual_feedback()
    dhash_decisions: dict[str, tuple[int, dict]] = {}
    clip_state: dict = {}
    nsfw_state: dict = {}
    qwen_state: dict = {"checked": False, "model": None}
    counters = {"processed": 0, "kept": 0, "junk": 0, "nudity": 0, "dedup": 0}

    emit("status", message=f"Starting 50-image macro-batch scan ({total_files} files in {total_batches} batches)...", total=total_files)
    group_text_matrix = _load_or_build_prototypes(clip_state)
    sort_text_matrix = _load_or_build_sort_prototypes(clip_state)
    sort_fusion_state = load_sort_fusion_checkpoint()
    if sort_fusion_state is not None:
        emit("status", message="Loaded fine-tuned MobileCLIP2 FusionSortNet checkpoint...", total=total_files)

    for b_idx, b_start in enumerate(range(0, total_files, MACRO_BATCH_SIZE), start=1):
        batch_paths = paths[b_start:b_start + MACRO_BATCH_SIZE]
        emit(
            "status",
            message=f"Batch {b_idx}/{total_batches} ({counters['processed']}/{total_files} done): Vision & CLIP...",
            total=total_files,
        )

        image_paths, stats_map, cached_rows, need_vision, need_geom_only = _load_cache_rows_for_batch(
            conn_ref, batch_paths, total_files, counters
        )
        if image_paths:
            _run_phase1_for_batch(conn_ref, stats_map, cached_rows, need_vision, need_geom_only)
            _run_phase2_clip_and_nsfw_for_batch(conn_ref, image_paths, cached_rows, clip_state, nsfw_state)
            _process_batch_classification(
                conn_ref,
                image_paths,
                stats_map,
                cached_rows,
                group_text_matrix,
                fb_map,
                dhash_decisions,
                clip_state,
                counters,
                no_llm,
                qwen_state,
                sort_text_matrix=sort_text_matrix,
                sort_fusion_state=sort_fusion_state,
            )

        emit(
            "progress",
            current=counters["processed"],
            total=total_files,
            path=batch_paths[-1],
            junk=counters["junk"],
            nudity=counters["nudity"],
            kept=counters["kept"],
            batch=b_idx,
            totalBatches=total_batches,
        )

    _unload_clip(clip_state)
    nsfw_state.clear()
    gc.collect()

    emit(
        "status",
        message=f"Done! Keep: {counters['kept']} | Junk: {counters['junk']} | Nudity: {counters['nudity']} | Dedup: {counters['dedup']}",
        total=total_files,
    )
    try:
        conn_ref[0].close()
    except Exception:
        pass
    emit("done")


if __name__ == "__main__":
    main()
