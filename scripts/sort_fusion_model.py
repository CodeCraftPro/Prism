"""Shared Fine-Tuned Neural Sort Head for Prism (MobileCLIP2-S2 + Vision/OCR/Blur Fusion).

Imported by both `scripts/train_sort_head.py` (training) and `scripts/meme_detect_worker.py`
(inference) so feature extraction and model weights stay strictly synchronized.
"""

from __future__ import annotations

import json
import math
import os
import re
from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SORT_FUSION_MODEL_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "sort_fusion_s2_v1.pt")
FEATURE_VERSION = 1

FOLDER_TO_SORT_KEY: dict[str, str] = {
    "City and nights out": "city",
    "Documents and receipts": "docs",
    "Food and drinks": "food",
    "Home and everyday": "home",
    "Memes and saved posts": "memes",
    "Other screenshots": "screenshots",
    "People and family": "people",
    "Pets and animals": "pets",
    "Selfies": "selfies",
    "Travel and nature": "travel",
    os.path.join("_Review", "18+ Private"): "private_18",
    os.path.join("_Review", "Blurry and Low Quality"): "blurry",
}

SORT_CATEGORY_RESULT_META: dict[str, tuple[str, bool, list[str]]] = {
    "private_18": ("NUDITY", True, ["18+"]),
    "blurry": ("BLURRY_HAZY", True, ["Blurry"]),
    "icons": ("UI_ICON", True, ["Icon"]),
    "docs": ("RECEIPT_PAPER", True, ["ReceiptPaper"]),
    "memes": ("MEME", True, ["Meme"]),
    "screenshots": ("CHAT_SCREEN", True, ["ChatScreen"]),
    "city": ("PERSONAL_PHOTO", False, []),
    "food": ("PERSONAL_PHOTO", False, []),
    "home": ("PERSONAL_PHOTO", False, []),
    "people": ("PERSONAL_PHOTO", False, []),
    "pets": ("PERSONAL_PHOTO", False, []),
    "selfies": ("PERSONAL_PHOTO", False, []),
    "travel": ("PERSONAL_PHOTO", False, []),
}

RECEIPT_RE = re.compile(
    r"\b(?:total|subtotal|tax|gst|cgst|sgst|invoice|receipt|bill|amount|paid|inr|rs\.?"
    r"|order\s*id|qty|price|bank|account|ifsc|aadhaar|passport|pan|license|certificate|date)\b",
    re.I,
)
CHAT_RE = re.compile(
    r"\b(?:typing|online|last\s+seen|delivered|unread|reply|forward|whatsapp|telegram"
    r"|instagram|message|pm|am|recharge|battery)\b",
    re.I,
)
SCREENSHOT_NAME_RE = re.compile(r"(?:screenshot|screen[-_]?shot)", re.I)


class FusionSortNet(nn.Module):
    """Residual cosine + metadata fusion classifier on top of MobileCLIP2-S2."""

    def __init__(self, clip_dim: int, meta_dim: int, num_classes: int):
        super().__init__()
        self.clip_proj = nn.Linear(clip_dim, 256)
        self.meta_proj = nn.Sequential(
            nn.Linear(meta_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
        )
        self.trunk = nn.Sequential(
            nn.Linear(384, 384),
            nn.LayerNorm(384),
            nn.GELU(),
            nn.Dropout(0.25),
            nn.Linear(384, 256),
            nn.LayerNorm(256),
            nn.GELU(),
            nn.Dropout(0.15),
        )
        self.head = nn.Linear(256, num_classes)
        self.clip_cos = nn.Linear(clip_dim, num_classes)

    def forward(self, vc: torch.Tensor, vm: torch.Tensor) -> torch.Tensor:
        hc = F.gelu(self.clip_proj(vc))
        hm = self.meta_proj(vm)
        h = self.trunk(torch.cat([hc, hm], dim=-1))
        return self.head(h) + 0.6 * self.clip_cos(vc)


def _decode_labels(row: dict[str, Any]) -> list[str]:
    raw_lbls = row.get("labels")
    if isinstance(raw_lbls, list):
        return [str(x).lower() for x in raw_lbls]
    raw_json = row.get("labels_json")
    if raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, list):
                return [str(x).lower() for x in parsed]
        except Exception:
            pass
    return []


def extract_sort_fusion_features(
    row: dict[str, Any],
    img_path: str,
    lbl_idx: dict[str, int],
    group_protos: np.ndarray | None,
    sort_protos: np.ndarray | None,
    file_size: int | None = None,
) -> tuple[np.ndarray, np.ndarray] | None:
    """Extract normalized (512-d clip_vec, meta_vec) matching training."""
    raw_vec = row.get("clip_vec")
    if not raw_vec:
        return None
    v = np.frombuffer(raw_vec, dtype=np.float16).astype(np.float32)
    if v.shape[0] == 0:
        return None
    n = float(np.linalg.norm(v))
    if n <= 0.0:
        return None
    v = v / n

    w = max(1.0, float(row.get("width") or 1))
    h = max(1.0, float(row.get("height") or 1))
    sz = max(1.0, float(file_size if file_size is not None else (row.get("size") or 1)))
    aspect = w / h
    phone_aspect = 1.0 if (1.65 <= max(aspect, 1.0 / aspect) <= 2.35 and min(w, h) >= 360) else 0.0
    fc = float(row.get("face_count") or 0.0)
    fa = float(row.get("face_area") or 0.0)
    ocr = str(row.get("ocr_text") or "")
    ext = os.path.splitext(img_path or "")[1].lower()
    bname = os.path.basename(img_path or "")

    scalars = np.array(
        [
            float(row.get("flat_ratio") or 0.0),
            float(row.get("unif_rows") or 0.0),
            math.log1p(max(0.0, float(row.get("alnum_count") or 0.0))),
            float(row.get("text_area") or 0.0),
            math.log1p(max(0.0, float(row.get("text_regions") or 0.0))),
            math.log1p(max(0.0, float(row.get("box_count") or 0.0))),
            float(row.get("box_area") or 0.0),
            math.log(w),
            math.log(h),
            math.log(aspect),
            phone_aspect,
            math.log1p(sz),
            1.0 if row.get("has_alpha") else 0.0,
            math.log1p(max(0.0, float(row.get("lap_var") or 0.0))),
            float(row.get("gray_std") or 0.0) / 100.0,
            1.0 if row.get("is_animated") else 0.0,
            float(row.get("top_unif") or 0.0),
            float(row.get("bot_unif") or 0.0),
            float(row.get("top_mean") or 0.0) / 255.0,
            float(row.get("bot_mean") or 0.0) / 255.0,
            float(max(0.0, float(row.get("nsfw_score") or 0.0))),
            fc,
            1.0 if fc == 0 else 0.0,
            1.0 if fc == 1 else 0.0,
            1.0 if fc >= 2 else 0.0,
            fa,
            fa / max(1.0, fc),
            1.0 if str(row.get("exif_make") or "").strip() else 0.0,
            1.0 if str(row.get("exif_sw") or "").strip() else 0.0,
            1.0 if ext == ".png" else 0.0,
            1.0 if ext == ".webp" else 0.0,
            1.0 if RECEIPT_RE.search(ocr) else 0.0,
            1.0 if CHAT_RE.search(ocr) else 0.0,
            1.0 if SCREENSHOT_NAME_RE.search(bname) else 0.0,
        ],
        dtype=np.float32,
    )

    parts: list[np.ndarray] = [scalars]
    if group_protos is not None and group_protos.shape[1] == v.shape[0]:
        parts.append((group_protos @ v).astype(np.float32))
    else:
        parts.append(np.zeros(14, dtype=np.float32))

    if sort_protos is not None and sort_protos.shape[1] == v.shape[0]:
        parts.append((sort_protos @ v).astype(np.float32))
    else:
        parts.append(np.zeros(7, dtype=np.float32))

    lbl_vec = np.zeros(len(lbl_idx), dtype=np.float32)
    for lbl in _decode_labels(row):
        li = lbl_idx.get(lbl)
        if li is not None:
            lbl_vec[li] = 1.0
    parts.append(lbl_vec)

    return v, np.concatenate(parts)


def load_sort_fusion_checkpoint(model_path: str = SORT_FUSION_MODEL_PATH) -> dict[str, Any] | None:
    """Load trained FusionSortNet weights from disk for fast inference."""
    if not os.path.exists(model_path):
        return None
    try:
        ckpt = torch.load(model_path, map_location="cpu", weights_only=False)
        if ckpt.get("feature_version") != FEATURE_VERSION:
            return None
        classes = list(ckpt["classes"])
        top_labels = list(ckpt["top_labels"])
        meta_mean = np.asarray(ckpt["meta_mean"], dtype=np.float32)
        meta_std = np.asarray(ckpt["meta_std"], dtype=np.float32)
        clip_dim = int(ckpt["clip_dim"])
        meta_dim = int(ckpt["meta_dim"])
        model = FusionSortNet(clip_dim, meta_dim, len(classes))
        model.load_state_dict(ckpt["state_dict"])
        model.eval()
        return {
            "model": model,
            "classes": classes,
            "top_labels": top_labels,
            "lbl_idx": {l: i for i, l in enumerate(top_labels)},
            "meta_mean": meta_mean,
            "meta_std": meta_std,
            "clip_dim": clip_dim,
            "meta_dim": meta_dim,
        }
    except Exception:
        return None


def predict_sort_fusion_batch(
    fusion_state: dict[str, Any],
    batch_items: list[tuple[str, dict[str, Any], int | None]],
    group_protos: np.ndarray | None,
    sort_protos: np.ndarray | None,
) -> dict[str, tuple[str, float]]:
    """Run vectorized FusionSortNet inference across a batch of cached image rows."""
    if not batch_items:
        return {}
    lbl_idx = fusion_state["lbl_idx"]
    meta_mean = fusion_state["meta_mean"]
    meta_std = fusion_state["meta_std"]
    model: FusionSortNet = fusion_state["model"]
    classes: list[str] = fusion_state["classes"]

    valid_paths: list[str] = []
    clips: list[np.ndarray] = []
    metas: list[np.ndarray] = []

    for img_path, row, sz in batch_items:
        extracted = extract_sort_fusion_features(row, img_path, lbl_idx, group_protos, sort_protos, file_size=sz)
        if extracted is None:
            continue
        vc, vm = extracted
        if vc.shape[0] != fusion_state["clip_dim"] or vm.shape[0] != fusion_state["meta_dim"]:
            continue
        valid_paths.append(img_path)
        clips.append(vc)
        metas.append((vm - meta_mean) / meta_std)

    if not valid_paths:
        return {}

    with torch.no_grad():
        tc = torch.from_numpy(np.stack(clips))
        tm = torch.from_numpy(np.stack(metas))
        probs = F.softmax(model(tc, tm), dim=-1)
        confs, pred_idxs = probs.max(dim=-1)

    results: dict[str, tuple[str, float]] = {}
    for p, ci, cf in zip(valid_paths, pred_idxs.tolist(), confs.tolist()):
        results[p] = (classes[ci], float(cf))
    return results
