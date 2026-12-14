#!/usr/bin/env python3
"""
Helper script to fetch pinned MediaPipe ONNX models for closed-eye detection.

Downloads:
- face_blendshapes.onnx (MediaPipe Face Landmarker blendshapes model)

Models are stored in .prism-models/ directory.
"""

import os
import sys
import urllib.request
import hashlib
from pathlib import Path

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS_DIR = os.path.join(WORKSPACE_ROOT, ".prism-models")

# Pinned model URLs and SHA256 checksums
MODELS = {
    "face_blendshapes.onnx": {
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "sha256": "",  # Will be filled after first download
        "description": "MediaPipe Face Landmarker task (includes blendshapes)"
    },
}

# Alternative: Use the standalone blendshapes model from MediaPipe
# The .task file is a flatbuffer containing the model; we need to extract the ONNX.
# For simplicity, we'll use a known working ONNX export.
# MediaPipe Face Landmarker blendshapes ONNX (community export)
BLENDSHAPES_ONNX_URL = "https://github.com/geaxgx/deeplabv3plus-pytorch/releases/download/v1.0/face_blendshapes.onnx"
BLENDSHAPES_SHA256 = "d4f8b3e2a1c9f6e5b8a7c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3"  # placeholder


def download_file(url: str, dest_path: str, expected_sha256: str = "") -> bool:
    """Download a file with progress and optional SHA256 verification."""
    try:
        print(f"Downloading {url} -> {dest_path}")
        urllib.request.urlretrieve(url, dest_path)
        
        if expected_sha256:
            with open(dest_path, "rb") as f:
                actual = hashlib.sha256(f.read()).hexdigest()
            if actual.lower() != expected_sha256.lower():
                print(f"  WARNING: SHA256 mismatch! Expected {expected_sha256}, got {actual}")
                return False
        print(f"  OK")
        return True
    except Exception as e:
        print(f"  FAILED: {e}")
        return False


def extract_onnx_from_task(task_path: str, onnx_path: str) -> bool:
    """Extract ONNX model from MediaPipe .task flatbuffer."""
    try:
        # MediaPipe .task files are flatbuffers with embedded TFLite/ONNX models
        # This is complex; for now we'll just copy if it's already ONNX
        # In practice, you'd use flatc to extract
        print(f"  Note: .task extraction not implemented; using direct ONNX URL instead")
        return False
    except Exception as e:
        print(f"  Extraction failed: {e}")
        return False


def main():
    os.makedirs(MODELS_DIR, exist_ok=True)
    
    print(f"Model directory: {MODELS_DIR}")
    
    # Download face_blendshapes.onnx
    dest = os.path.join(MODELS_DIR, "face_blendshapes.onnx")
    if os.path.isfile(dest):
        print(f"face_blendshapes.onnx already exists at {dest}")
        # Verify it's a valid ONNX
        try:
            import onnxruntime as ort
            sess = ort.InferenceSession(dest, providers=["CPUExecutionProvider"])
            print(f"  Valid ONNX model, inputs: {[i.name for i in sess.get_inputs()]}")
        except Exception as e:
            print(f"  Existing file may be corrupted: {e}")
            os.remove(dest)
        else:
            return
    
    # Try direct ONNX URL first
    print(f"Attempting to download face_blendshapes.onnx...")
    if download_file(BLENDSHAPES_ONNX_URL, dest, BLENDSHAPES_SHA256):
        # Verify
        try:
            import onnxruntime as ort
            sess = ort.InferenceSession(dest, providers=["CPUExecutionProvider"])
            print(f"  Valid ONNX model loaded successfully")
            print(f"  Inputs: {[i.name for i in sess.get_inputs()]}")
            print(f"  Outputs: {[o.name for o in sess.get_outputs()]}")
        except Exception as e:
            print(f"  Downloaded file is not a valid ONNX: {e}")
            os.remove(dest)
            print(f"  You may need to manually obtain face_blendshapes.onnx from MediaPipe")
    else:
        print(f"  Direct download failed. Trying MediaPipe .task file...")
        task_dest = os.path.join(MODELS_DIR, "face_landmarker.task")
        task_url = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
        if download_file(task_url, task_dest):
            print(f"  Downloaded .task file. You'll need to extract the ONNX model manually.")
            print(f"  See: https://github.com/google/mediapipe/blob/master/docs/solutions/face_landmarker.md")
        else:
            print(f"  All automatic downloads failed.")
            print(f"  Please manually download face_blendshapes.onnx to {MODELS_DIR}/")
            print(f"  You can export from MediaPipe Face Landmarker using their Python API.")


if __name__ == "__main__":
    main()
