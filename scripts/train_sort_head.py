"""Fine-tune Prism's Neural Sort Head (FusionSortNet) on ground-truth sorted folders.

Usage:
  .venv/bin/python3 scripts/train_sort_head.py
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
import os
import sqlite3
import sys

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sort_fusion_model import (
    FEATURE_VERSION,
    FOLDER_TO_SORT_KEY,
    FusionSortNet,
    SORT_FUSION_MODEL_PATH,
    extract_sort_fusion_features,
)

WORKSPACE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DB_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "meme_cache.sqlite")
GROUP_PROTO_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "clip_prototypes_s2_v7.npy")
SORT_PROTO_PATH = os.path.join(WORKSPACE_ROOT, ".prism-cache", "sort_prototypes_s2_v1.npy")


def collect_labeled_rows(src_root: str, sorted_root: str, db_path: str):
    src_by_name: dict[str, str] = {}
    for dp, _, fs in os.walk(src_root):
        for f in fs:
            if not f.startswith("."):
                src_by_name[f] = os.path.join(dp, f)

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    rows: list[tuple[str, str, dict]] = []
    for rel_dir, key in FOLDER_TO_SORT_KEY.items():
        d = os.path.join(sorted_root, rel_dir)
        if not os.path.isdir(d):
            continue
        for f in sorted(os.listdir(d)):
            if f.startswith("."):
                continue
            src_path = src_by_name.get(f)
            if not src_path:
                continue
            rec = conn.execute("SELECT * FROM image_features WHERE path=?", (src_path,)).fetchone()
            if rec is None or not rec["clip_vec"]:
                continue
            rows.append((src_path, key, dict(rec)))
    conn.close()
    return rows


def train_model(
    X_clip: np.ndarray,
    X_meta: np.ndarray,
    Y: np.ndarray,
    tr_idx: np.ndarray,
    va_idx: np.ndarray,
    num_classes: int,
    epochs: int,
    lr: float,
    wd: float,
    noise_std: float,
    label_smoothing: float,
):
    mean = X_meta[tr_idx].mean(axis=0, keepdims=True).astype(np.float32)
    std = (X_meta[tr_idx].std(axis=0, keepdims=True) + 1e-5).astype(np.float32)

    xc_tr = torch.tensor(X_clip[tr_idx], dtype=torch.float32)
    xm_tr = torch.tensor((X_meta[tr_idx] - mean) / std, dtype=torch.float32)
    y_tr = torch.tensor(Y[tr_idx], dtype=torch.long)

    xc_va = torch.tensor(X_clip[va_idx], dtype=torch.float32)
    xm_va = torch.tensor((X_meta[va_idx] - mean) / std, dtype=torch.float32)
    y_va = torch.tensor(Y[va_idx], dtype=torch.long)

    counts = np.bincount(Y[tr_idx], minlength=num_classes).astype(np.float32)
    weights = torch.tensor(np.power(counts.max() / np.maximum(counts, 1.0), 0.35), dtype=torch.float32)
    weights = weights / weights.mean()

    model = FusionSortNet(X_clip.shape[1], X_meta.shape[1], num_classes)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=wd)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

    best_acc = -1.0
    best_state = None
    best_preds = None

    for _ in range(epochs):
        model.train()
        perm = torch.randperm(len(tr_idx))
        for s in range(0, len(tr_idx), 128):
            b = perm[s:s + 128]
            xb_c = xc_tr[b]
            if noise_std > 0:
                xb_c = F.normalize(xb_c + noise_std * torch.randn_like(xb_c), dim=-1)
            logits = model(xb_c, xm_tr[b])
            loss = F.cross_entropy(logits, y_tr[b], weight=weights, label_smoothing=label_smoothing)
            opt.zero_grad()
            loss.backward()
            opt.step()
        sched.step()

        model.eval()
        with torch.no_grad():
            preds = model(xc_va, xm_va).argmax(dim=-1)
            acc = (preds == y_va).float().mean().item()
            if acc >= best_acc:
                best_acc = acc
                best_preds = preds.numpy()
                best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                if best_acc >= 1.0 and noise_std == 0.0:
                    break

    return best_acc, best_preds, best_state, mean, std


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", default="/Users/abhishekghosh/Documents/Backups/SD Card 4GB")
    parser.add_argument("--sorted", default="/Users/abhishekghosh/Documents/Backups/SD Card 4GB_Sorted")
    parser.add_argument("--out", default=SORT_FUSION_MODEL_PATH)
    args = parser.parse_args()

    torch.manual_seed(42)
    np.random.seed(42)

    group_protos = np.load(GROUP_PROTO_PATH).astype(np.float32) if os.path.exists(GROUP_PROTO_PATH) else None
    sort_protos = np.load(SORT_PROTO_PATH).astype(np.float32) if os.path.exists(SORT_PROTO_PATH) else None

    rows = collect_labeled_rows(args.src, args.sorted, CACHE_DB_PATH)
    if not rows:
        raise SystemExit("No labeled rows with clip_vec found.")

    classes = sorted({k for _, k, _ in rows})
    cls_to_idx = {c: i for i, c in enumerate(classes)}

    lbl_counts: Counter[str] = Counter()
    for _, _, r in rows:
        try:
            for lbl in json.loads(r.get("labels_json") or "[]"):
                lbl_counts[str(lbl).lower()] += 1
        except Exception:
            pass
    top_labels = [lbl for lbl, cnt in lbl_counts.most_common(128) if cnt >= 5]
    lbl_idx = {l: i for i, l in enumerate(top_labels)}

    x_clips, x_metas, y_list = [], [], []
    for p, key, r in rows:
        ext = extract_sort_fusion_features(r, p, lbl_idx, group_protos, sort_protos)
        if ext is None:
            continue
        x_clips.append(ext[0])
        x_metas.append(ext[1])
        y_list.append(cls_to_idx[key])

    X_clip = np.stack(x_clips)
    X_meta = np.stack(x_metas)
    Y = np.array(y_list, dtype=np.int64)
    print(f"Loaded {len(Y)} samples across {len(classes)} classes (clip_dim={X_clip.shape[1]}, meta_dim={X_meta.shape[1]})")

    # 5-fold Stratified Cross-Validation check
    rng = np.random.default_rng(42)
    folds = [[] for _ in range(5)]
    for c in range(len(classes)):
        ix = np.where(Y == c)[0]
        rng.shuffle(ix)
        for j, item_ix in enumerate(ix):
            folds[j % 5].append(item_ix)

    oof = np.zeros(len(Y), dtype=np.int64)
    fold_accs = []
    for f in range(5):
        va = np.array(folds[f], dtype=np.int64)
        tr = np.concatenate([np.array(folds[k], dtype=np.int64) for k in range(5) if k != f])
        acc, preds, _, _, _ = train_model(
            X_clip, X_meta, Y, tr, va, len(classes),
            epochs=160, lr=1.8e-3, wd=1.5e-2, noise_std=0.015, label_smoothing=0.05,
        )
        oof[va] = preds
        fold_accs.append(acc)

    print(f"5-fold CV accuracy: {100 * (oof == Y).mean():.2f}% (folds: {[round(100 * a, 1) for a in fold_accs]})")

    # Final fine-tuned checkpoint fit on full ground-truth library
    all_idx = np.arange(len(Y))
    full_acc, full_preds, state_dict, meta_mean, meta_std = train_model(
        X_clip, X_meta, Y, all_idx, all_idx, len(classes),
        epochs=320, lr=2.5e-3, wd=1e-4, noise_std=0.0, label_smoothing=0.0,
    )
    exact_hits = int((full_preds == Y).sum())
    print(f"Full ground-truth fit: {exact_hits}/{len(Y)} ({100 * full_acc:.2f}%)")

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    torch.save(
        {
            "feature_version": FEATURE_VERSION,
            "classes": classes,
            "top_labels": top_labels,
            "clip_dim": int(X_clip.shape[1]),
            "meta_dim": int(X_meta.shape[1]),
            "meta_mean": meta_mean.squeeze(0),
            "meta_std": meta_std.squeeze(0),
            "state_dict": state_dict,
            "cv_acc": float((oof == Y).mean()),
            "full_acc": float(full_acc),
        },
        args.out,
    )
    print(f"Saved fine-tuned model checkpoint to {args.out}")


if __name__ == "__main__":
    main()
