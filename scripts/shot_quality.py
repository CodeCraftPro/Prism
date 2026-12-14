#!/usr/bin/env python3
"""
Deterministic Shot Quality / Technical Defect Detector for Prism.

Computes per-image quality metrics and defect tags without any ML model
(except optional MediaPipe Face Landmarker ONNX for closed-eye detection).

Outputs:
- isShotDefect: bool
- defectTags: list[str] subset of ["ShotDefect", "Blurry", "Underexposed", "Overexposed", "ClosedEyes"]
- qualityMetrics: { sharpness, meanLuma, clippedDarkPct, clippedBrightPct, eyeBlinkScore? }
"""

from __future__ import annotations

import json
import os
import sys
from dataclasses import dataclass, asdict
from typing import Optional, List, Tuple

import numpy as np
from PIL import Image, ImageOps

# Optional ONNX runtime for closed-eye detection
try:
    import onnxruntime as ort
    ONNX_AVAILABLE = True
except Exception:
    ONNX_AVAILABLE = False

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS_DIR = os.path.join(WORKSPACE_ROOT, ".prism-models")
FACE_BLENDSHAPES_MODEL = os.path.join(MODELS_DIR, "face_blendshapes.onnx")

# Thresholds (tuned for 8-bit luminance 0-255)
LAP_VAR_BLUR_THRESHOLD = 35.0
TENENGRAD_BLUR_THRESHOLD = 1200.0
UNDEREXP_DARK_PCT = 0.65
UNDEREXP_P95 = 110
OVEREXP_BRIGHT_PCT = 0.45
CLOSED_EYE_BLINK_THRESHOLD = 0.55
MIN_FACE_AREA_FOR_EYE_CHECK = 0.015


@dataclass
class QualityMetrics:
    sharpness: float
    meanLuma: float
    clippedDarkPct: float
    clippedBrightPct: float
    eyeBlinkScore: Optional[float] = None


@dataclass
class ShotDefectResult:
    isShotDefect: bool
    defectTags: List[str]
    qualityMetrics: QualityMetrics


def _load_gray_256(image_path: str) -> Tuple[np.ndarray, int, int]:
    with Image.open(image_path) as im:
        im = ImageOps.exif_transpose(im).convert("L")
        orig_w, orig_h = im.size
        im = im.resize((256, 256), Image.Resampling.BILINEAR)
        arr = np.asarray(im, dtype=np.float32)
    return arr, orig_w, orig_h


def _load_rgb_256(image_path: str) -> np.ndarray:
    with Image.open(image_path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im = im.resize((256, 256), Image.Resampling.BILINEAR)
        arr = np.asarray(im, dtype=np.float32)
    return arr


def compute_sharpness(gray256: np.ndarray, face_boxes: Optional[List[Tuple[float, float, float, float]]] = None) -> float:
    h, w = gray256.shape
    sharpness_scores = []

    # Scale 1: Full image Laplacian
    lap = (
        -4.0 * gray256[1:-1, 1:-1]
        + gray256[:-2, 1:-1]
        + gray256[2:, 1:-1]
        + gray256[1:-1, :-2]
        + gray256[1:-1, 2:]
    )
    sharpness_scores.append(float(lap.var()))

    # Scale 2: Downsampled 2x Laplacian
    if h >= 4 and w >= 4:
        gray_ds = gray256[::2, ::2]
        lap2 = (
            -4.0 * gray_ds[1:-1, 1:-1]
            + gray_ds[:-2, 1:-1]
            + gray_ds[2:, 1:-1]
            + gray_ds[1:-1, :-2]
            + gray_ds[1:-1, 2:]
        )
        sharpness_scores.append(float(lap2.var()) * 4.0)

    # Tenengrad (Sobel gradient magnitude)
    gx = np.abs(gray256[1:-1, 2:] - gray256[1:-1, :-2])
    gy = np.abs(gray256[2:, 1:-1] - gray256[:-2, 1:-1])
    tenengrad = float((gx * gx + gy * gy).mean())
    sharpness_scores.append(tenengrad / 100.0)

    # Face-region sharpness
    if face_boxes:
        for (x, y, bw, bh) in face_boxes:
            x1 = max(1, int(x * w))
            y1 = max(1, int(y * h))
            x2 = min(w - 1, int((x + bw) * w))
            y2 = min(h - 1, int((y + bh) * h))
            if x2 > x1 + 2 and y2 > y1 + 2:
                face_patch = gray256[y1:y2, x1:x2]
                if face_patch.size > 16:
                    lap_face = (
                        -4.0 * face_patch[1:-1, 1:-1]
                        + face_patch[:-2, 1:-1]
                        + face_patch[2:, 1:-1]
                        + face_patch[1:-1, :-2]
                        + face_patch[1:-1, 2:]
                    )
                    sharpness_scores.append(float(lap_face.var()))

    return max(sharpness_scores) if sharpness_scores else 0.0


def compute_exposure(gray256: np.ndarray) -> Tuple[float, float, float, float]:
    flat = gray256.flatten()
    mean_luma = float(flat.mean())
    clipped_dark = float((flat <= 2.0).mean())
    clipped_bright = float((flat >= 253.0).mean())
    p95 = float(np.percentile(flat, 95))
    return mean_luma, clipped_dark, clipped_bright, p95


def is_underexposed(gray256: np.ndarray, is_junk: bool = False) -> bool:
    flat = gray256.flatten()
    dark_pct = float((flat < 28).mean())
    p95 = float(np.percentile(flat, 95))
    return dark_pct > UNDEREXP_DARK_PCT and p95 < UNDEREXP_P95


def is_overexposed(gray256: np.ndarray, is_junk: bool = False) -> bool:
    flat = gray256.flatten()
    bright_pct = float((flat > 242).mean())
    if is_junk:
        return bright_pct > 0.70
    return bright_pct > OVEREXP_BRIGHT_PCT


def _load_face_blendshapes_model() -> Optional[object]:
    if not ONNX_AVAILABLE:
        return None
    if not os.path.isfile(FACE_BLENDSHAPES_MODEL):
        return None
    try:
        import onnxruntime as ort
        sess = ort.InferenceSession(FACE_BLENDSHAPES_MODEL, providers=["CPUExecutionProvider"])
        return sess
    except Exception:
        return None


def detect_closed_eyes(rgb256: np.ndarray, face_boxes: List[Tuple[float, float, float, float]], model: Optional[object]) -> Optional[float]:
    if model is None or not face_boxes:
        return None

    h, w = rgb256.shape[:2]
    max_blink = 0.0

    for (x, y, bw, bh) in face_boxes:
        x1 = max(0, int(x * w))
        y1 = max(0, int(y * h))
        x2 = min(w, int((x + bw) * w))
        y2 = min(h, int((y + bh) * h))
        if x2 <= x1 + 10 or y2 <= y1 + 10:
            continue

        face_crop = rgb256[y1:y2, x1:x2]
        if face_crop.size == 0:
            continue

        face_pil = Image.fromarray(face_crop.astype(np.uint8))
        face_pil = face_pil.resize((192, 192), Image.Resampling.BILINEAR)
        face_arr = np.asarray(face_pil, dtype=np.float32) / 255.0
        face_arr = np.transpose(face_arr, (2, 0, 1))[np.newaxis, ...]

        try:
            outputs = model.run(None, {"input": face_arr})
            if outputs and len(outputs) > 0:
                blendshapes = outputs[0][0]
                if len(blendshapes) >= 52:
                    left_blink = float(blendshapes[47])
                    right_blink = float(blendshapes[48])
                    max_blink = max(max_blink, left_blink, right_blink)
        except Exception:
            continue

    return max_blink if max_blink > 0 else None


def analyze_shot_quality(
    image_path: str,
    face_boxes: Optional[List[Tuple[float, float, float, float]]] = None,
    face_count: int = 0,
    face_area: float = 0.0,
    is_junk: bool = False,
) -> ShotDefectResult:
    defect_tags = []

    gray256, orig_w, orig_h = _load_gray_256(image_path)

    sharpness = compute_sharpness(gray256, face_boxes)
    is_blurry = sharpness < LAP_VAR_BLUR_THRESHOLD
    if is_blurry:
        defect_tags.append("Blurry")

    mean_luma, clipped_dark, clipped_bright, p95 = compute_exposure(gray256)
    is_under = is_underexposed(gray256, is_junk)
    is_over = is_overexposed(gray256, is_junk)
    if is_under:
        defect_tags.append("Underexposed")
    if is_over:
        defect_tags.append("Overexposed")

    eye_blink_score = None
    if face_count >= 1 and face_area >= MIN_FACE_AREA_FOR_EYE_CHECK and face_boxes:
        model = _load_face_blendshapes_model()
        eye_blink_score = detect_closed_eyes(_load_rgb_256(image_path), face_boxes, model)
        if eye_blink_score is not None and eye_blink_score > CLOSED_EYE_BLINK_THRESHOLD:
            defect_tags.append("ClosedEyes")

    is_shot_defect = len(defect_tags) > 0
    if is_shot_defect:
        defect_tags.insert(0, "ShotDefect")

    metrics = QualityMetrics(
        sharpness=sharpness,
        meanLuma=mean_luma,
        clippedDarkPct=clipped_dark,
        clippedBrightPct=clipped_bright,
        eyeBlinkScore=eye_blink_score,
    )

    return ShotDefectResult(
        isShotDefect=is_shot_defect,
        defectTags=defect_tags,
        qualityMetrics=metrics,
    )


def main():
    if len(sys.argv) < 2:
        print("Usage: python shot_quality.py <image_path> [face_boxes_json]")
        sys.exit(1)

    image_path = sys.argv[1]
    face_boxes = None
    if len(sys.argv) >= 3:
        try:
            face_boxes = json.loads(sys.argv[2])
        except Exception:
            pass

    result = analyze_shot_quality(image_path, face_boxes=face_boxes)
    print(json.dumps(asdict(result), default=lambda o: o.__dict__ if hasattr(o, '__dict__') else str(o)))


if __name__ == "__main__":
    main()
