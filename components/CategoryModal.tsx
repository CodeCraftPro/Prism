'use client';

import React, { useEffect, useState } from 'react';
import {
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiCloseLine,
  RiFilmLine,
  RiFolderOpenLine,
  RiGalleryView2,
  RiLayoutGridLine,
} from '@remixicon/react';
import type { FileInfo } from '@/lib/imageMeta';
import {
  SORT_CATEGORIES,
  SORT_CATEGORY_MAP,
  type SortCategoryKey,
  isVideoPath,
} from '@/lib/sortCategories';

interface CategoryModalProps {
  categoryKey: SortCategoryKey;
  items: FileInfo[];
  selected: Set<string>;
  onToggleSelectPath: (path: string) => void;
  onToggleCategorySelection: (paths: string[], selectAll: boolean) => void;
  onReassignCategory: (path: string, targetCategory: SortCategoryKey) => void;
  onClose: () => void;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDate(timestamp: number): string {
  if (!timestamp) return '—';
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

export default function CategoryModal({
  categoryKey,
  items,
  selected,
  onToggleSelectPath,
  onToggleCategorySelection,
  onReassignCategory,
  onClose,
}: CategoryModalProps) {
  const def = SORT_CATEGORY_MAP[categoryKey];
  const [viewMode, setViewMode] = useState<'grid' | 'carousel'>('grid');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (items.length === 0) {
      setActiveIndex(0);
    } else if (activeIndex >= items.length) {
      setActiveIndex(items.length - 1);
    }
  }, [items.length, activeIndex]);

  const activeItem = items[activeIndex] ?? null;

  let selectedInCat = 0;
  for (const item of items) {
    if (selected.has(item.path)) selectedInCat += 1;
  }
  const allSelected = items.length > 0 && selectedInCat === items.length;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (viewMode === 'carousel' && items.length > 0) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setActiveIndex((prev) => (prev + 1) % items.length);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
        } else if (e.key === ' ' && activeItem) {
          e.preventDefault();
          onToggleSelectPath(activeItem.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, viewMode, items.length, activeItem, onToggleSelectPath]);

  const handleGridItemClick = (e: React.MouseEvent, item: FileInfo, idx: number) => {
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      e.preventDefault();
      onToggleSelectPath(item.path);
      return;
    }
    setActiveIndex(idx);
    setViewMode('carousel');
  };

  const revealInFinder = async (targetPath: string) => {
    try {
      await fetch('/api/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetPath }),
      });
    } catch {
      // Ignore reveal errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={def.label}
    >
      <div
        className="flex h-[86vh] w-full max-w-5xl flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar matching TreeView / SearchPopup / FilterPopup / OrganizeFoldersPopup */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-base leading-none" aria-hidden>
              {def.emoji}
            </span>
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-zinc-100">{def.label}</h2>
                <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[11px] font-mono text-zinc-300">
                  {items.length.toLocaleString()}
                </span>
                {selectedInCat > 0 && (
                  <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-mono font-semibold text-zinc-950">
                    {selectedInCat.toLocaleString()} sel
                  </span>
                )}
              </div>
              <span className="truncate text-[11px] font-mono text-zinc-500">
                {def.folderName}/
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-xl border border-white/10 bg-black/40 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'grid' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <RiLayoutGridLine className="size-3.5" aria-hidden />
                Grid
              </button>
              <button
                type="button"
                onClick={() => setViewMode('carousel')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'carousel' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <RiGalleryView2 className="size-3.5" aria-hidden />
                Full View
              </button>
            </div>

            {items.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onToggleCategorySelection(
                    items.map((i) => i.path),
                    !allSelected
                  )
                }
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  allSelected
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'border border-white/12 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]'
                }`}
              >
                {allSelected ? 'Deselect All' : 'Select All'}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-xl p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 cursor-pointer"
            >
              <RiCloseLine className="size-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {items.length === 0 ? (
          <div className="flex h-60 items-center justify-center text-sm text-zinc-500">
            No items currently classified into {def.label}.
          </div>
        ) : viewMode === 'grid' ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5">
              {items.map((item, idx) => {
                const isSel = selected.has(item.path);
                const isVid = isVideoPath(item.path);
                const fileName = item.path.split('/').pop() || item.path;
                return (
                  <div
                    key={item.path}
                    onClick={(e) => handleGridItemClick(e, item, idx)}
                    className={`group relative aspect-square overflow-hidden rounded-2xl border bg-zinc-900/90 cursor-pointer transition-all ${
                      isSel
                        ? 'border-zinc-100 ring-2 ring-zinc-100/70'
                        : 'border-white/10 hover:border-white/30'
                    }`}
                  >
                    <img
                      src={`/api/image?path=${encodeURIComponent(item.path)}&thumbnail=true`}
                      alt={fileName}
                      decoding="async"
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />

                    <button
                      type="button"
                      aria-label={`Show ${fileName} in Finder`}
                      title="Show in Finder"
                      onClick={(e) => {
                        e.stopPropagation();
                        void revealInFinder(item.path);
                      }}
                      className="absolute left-2 top-2 flex size-6 items-center justify-center rounded-lg border border-white/20 bg-black/60 text-zinc-200 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/85 hover:text-white cursor-pointer"
                    >
                      <RiFolderOpenLine className="size-3.5" />
                    </button>

                    {isVid && (
                      <span className="pointer-events-none absolute left-2 top-9 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-100">
                        <RiFilmLine className="size-3" />
                        VIDEO
                      </span>
                    )}

                    <button
                      type="button"
                      aria-label={isSel ? `Deselect ${fileName}` : `Select ${fileName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelectPath(item.path);
                      }}
                      className={`absolute right-2 top-2 flex size-6 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                        isSel
                          ? 'border-zinc-100 bg-zinc-100 text-zinc-950'
                          : 'border-white/25 bg-black/55 text-transparent hover:border-white/60 hover:bg-black/80'
                      }`}
                    >
                      <RiCheckLine className="size-3.5" />
                    </button>

                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-2.5 pb-2 pt-5 opacity-0 transition-opacity group-hover:opacity-100">
                      <div className="truncate text-[11px] font-medium text-zinc-100">{fileName}</div>
                      <div className="text-[10px] font-mono text-zinc-400">
                        {item.width && item.height ? `${item.width}×${item.height}` : formatSize(item.size)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
            {/* Full View Stage */}
            <div className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-black/55 p-3">
              {items.length > 1 && (
                <button
                  type="button"
                  aria-label="Previous item"
                  onClick={() => setActiveIndex((prev) => (prev - 1 + items.length) % items.length)}
                  className="absolute left-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/15 bg-black/65 p-2 text-zinc-200 transition-colors hover:bg-black/90 hover:text-white cursor-pointer"
                >
                  <RiArrowLeftSLine className="size-5" />
                </button>
              )}

              {activeItem &&
                (isVideoPath(activeItem.path) ? (
                  <video
                    key={activeItem.path}
                    src={`/api/image?path=${encodeURIComponent(activeItem.path)}`}
                    controls
                    playsInline
                    style={{ maxHeight: 'calc(86vh - 210px)' }}
                    className="h-auto w-auto max-h-full max-w-full rounded-xl shadow-2xl"
                  />
                ) : (
                  <img
                    key={activeItem.path}
                    src={`/api/image?path=${encodeURIComponent(activeItem.path)}`}
                    alt={activeItem.path.split('/').pop() || activeItem.path}
                    onClick={() => onToggleSelectPath(activeItem.path)}
                    onError={(e) => {
                      const imgEl = e.currentTarget;
                      if (!imgEl.dataset.fallbackTried) {
                        imgEl.dataset.fallbackTried = '1';
                        imgEl.src = `/api/image?path=${encodeURIComponent(activeItem.path)}&hd=true`;
                      }
                    }}
                    title="Click image (or Space) to toggle selection"
                    style={{ maxHeight: 'calc(86vh - 210px)' }}
                    className="h-auto w-auto max-h-full max-w-full rounded-xl object-contain shadow-2xl cursor-pointer"
                  />
                ))}

              {items.length > 1 && (
                <button
                  type="button"
                  aria-label="Next item"
                  onClick={() => setActiveIndex((prev) => (prev + 1) % items.length)}
                  className="absolute right-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/15 bg-black/65 p-2 text-zinc-200 transition-colors hover:bg-black/90 hover:text-white cursor-pointer"
                >
                  <RiArrowRightSLine className="size-5" />
                </button>
              )}
            </div>

            {/* Filmstrip Thumbnails */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {items.slice(0, 120).map((item, idx) => {
                const isSel = selected.has(item.path);
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    className={`relative size-11 shrink-0 overflow-hidden rounded-lg border transition-all cursor-pointer ${
                      idx === activeIndex
                        ? 'border-zinc-100 ring-1 ring-zinc-100'
                        : isSel
                        ? 'border-white/50 opacity-90'
                        : 'border-white/10 opacity-55 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={`/api/image?path=${encodeURIComponent(item.path)}&thumbnail=true`}
                      alt=""
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>

            {/* Metadata + Atomic Select + Category Reassign Footer */}
            {activeItem && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-zinc-100">
                    {activeItem.path.split('/').pop()}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {activeItem.width && activeItem.height
                      ? `${activeItem.width}×${activeItem.height} · `
                      : ''}
                    {formatSize(activeItem.size)} · {formatDate(activeItem.mtimeMs)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void revealInFinder(activeItem.path)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] cursor-pointer"
                  >
                    <RiFolderOpenLine className="size-3.5" />
                    Show in Finder
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleSelectPath(activeItem.path)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      selected.has(activeItem.path)
                        ? 'bg-zinc-100 text-zinc-950'
                        : 'border border-white/12 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]'
                    }`}
                  >
                    <RiCheckLine className="size-3.5" />
                    {selected.has(activeItem.path) ? 'Selected' : 'Select'}
                  </button>

                  <select
                    aria-label="Reassign category"
                    value={categoryKey}
                    onChange={(e) => {
                      const target = e.target.value as SortCategoryKey;
                      if (target !== categoryKey) {
                        onReassignCategory(activeItem.path, target);
                      }
                    }}
                    className="rounded-xl border border-white/12 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 outline-none cursor-pointer"
                  >
                    {SORT_CATEGORIES.map((c) => (
                      <option key={c.key} value={c.key}>
                        Move to: {c.emoji} {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
