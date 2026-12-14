"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import {
  RiCheckLine,
  RiCloseLine,
  RiEditLine,
  RiFilmLine,
  RiFilter3Line,
  RiFolder3Line,
  RiFolderTransferLine,
  RiImageLine,
  RiPriceTag3Line,
  RiSearchLine,
} from "@remixicon/react";
import type { FileInfo } from "@/lib/imageMeta";
import { FilterToolbar, type FilterChip, type FilterField } from "@/components/arc/filter-toolbar/filter-toolbar";
import { isVideoPath } from "@/lib/sortCategories";

function formatEntryBytes(bytes?: number): string {
  if (bytes === undefined || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[u]}`;
}

export interface SearchPopupProps {
  isOpen: boolean;
  onClose: () => void;
  searchQuery: string;
  onSearchQueryChange: (val: string) => void;
  allFiles: FileInfo[];
  matchedFiles: FileInfo[];
  folder: string;
}

export function SearchPopup({
  isOpen,
  onClose,
  searchQuery,
  onSearchQueryChange,
  allFiles,
  matchedFiles,
  folder,
}: SearchPopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const previewMatches = useMemo(() => matchedFiles.slice(0, 80), [matchedFiles]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-2xl max-h-[82vh] flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <RiSearchLine className="size-4 shrink-0 text-zinc-400" aria-hidden />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") onClose();
            }}
            placeholder="Search filename, tag, 'untagged', or quality…"
            className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchQueryChange("")}
              className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100 cursor-pointer"
              aria-label="Clear search"
            >
              <RiCloseLine className="size-4" />
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {previewMatches.length === 0 ? (
            <div className="flex h-44 items-center justify-center text-sm text-zinc-400">
              No matching files found in {folder ? folder.split("/").pop() : "library"}.
            </div>
          ) : (
            <div className="flex flex-col gap-0.5 py-1">
              {previewMatches.map((file) => {
                const name = file.path.split("/").pop() || file.path;
                const video = isVideoPath(file.path);
                const sub = [
                  file.quality || "",
                  file.width && file.height ? `${file.width}×${file.height}` : "",
                  formatEntryBytes(file.size),
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => {
                      onSearchQueryChange(name);
                      onClose();
                    }}
                    className="flex min-h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-sm text-zinc-200 transition-colors hover:bg-white/10 cursor-pointer"
                  >
                    {video ? (
                      <RiFilmLine className="size-4 shrink-0 text-zinc-400" aria-hidden />
                    ) : (
                      <RiImageLine className="size-4 shrink-0 text-zinc-400" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {sub && <span className="shrink-0 text-xs text-zinc-500">{sub}</span>}
                  </button>
                );
              })}
              {matchedFiles.length > previewMatches.length && (
                <div className="px-2.5 py-2 text-xs text-zinc-500">
                  +{ (matchedFiles.length - previewMatches.length).toLocaleString() } more matches
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 px-1">
          <span className="text-xs text-zinc-400 font-mono">
            {matchedFiles.length.toLocaleString()} / {allFiles.length.toLocaleString()} items
          </span>
          <div className="flex items-center gap-2">
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface FilterPopupProps {
  isOpen: boolean;
  onClose: () => void;
  folder: string;
  totalCount: number;
  matchedCount: number;
  filters: FilterChip[];
  filterFields: FilterField[];
  onAddFilter: (chip: FilterChip) => void;
  onRemoveFilter: (id: string) => void;
  onClearAll: () => void;
  types: string;
  onTypeChange: (val: string) => void;
  qualityFilter: string;
  onQualityChange: (val: string) => void;
  sortOrder: string;
  onSortOrderChange: (val: string) => void;
  untaggedOnly: boolean;
  onToggleUntagged: () => void;
}

function PillGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-zinc-400">{label}</span>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function PillButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
        active
          ? "bg-zinc-100 text-zinc-950"
          : "border border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-zinc-100"
      }`}
    >
      {children}
    </button>
  );
}

export function FilterPopup({
  isOpen,
  onClose,
  folder,
  totalCount,
  matchedCount,
  filters,
  filterFields,
  onAddFilter,
  onRemoveFilter,
  onClearAll,
  types,
  onTypeChange,
  qualityFilter,
  onQualityChange,
  sortOrder,
  onSortOrderChange,
  untaggedOnly,
  onToggleUntagged,
}: FilterPopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-2xl max-h-[82vh] flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Folder header strip matching TreeView card style */}
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-300">
            <RiFilter3Line className="size-4 shrink-0 text-zinc-400" aria-hidden />
            <RiFolder3Line className="size-4 shrink-0 text-zinc-500" aria-hidden />
            <span className="truncate font-mono text-zinc-200" title={folder}>
              {folder || "Scanned folder"}
            </span>
          </div>
          <span className="shrink-0 text-xs font-mono text-zinc-400">
            {matchedCount.toLocaleString()} / {totalCount.toLocaleString()}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1 flex flex-col gap-4">
          <FilterToolbar
            filters={filters}
            onRemove={onRemoveFilter}
            onClearAll={onClearAll}
            addFilter={{
              fields: filterFields,
              onAdd: onAddFilter,
              label: "Add filter",
              align: "end",
            }}
          />

          <PillGroup label="Media Type">
            {[
              { value: "all", label: "All Media" },
              { value: "images", label: "Images Only" },
              { value: "videos", label: "Videos Only" },
            ].map((opt) => (
              <PillButton
                key={opt.value}
                active={types === opt.value}
                onClick={() => onTypeChange(opt.value)}
              >
                {opt.label}
              </PillButton>
            ))}
          </PillGroup>

          <PillGroup label="Image Quality">
            {["all", "Excellent", "Good", "Fair", "Poor", "Very Poor"].map((q) => (
              <PillButton
                key={q}
                active={qualityFilter === q}
                onClick={() => onQualityChange(q)}
              >
                {q === "all" ? "All Qualities" : q}
              </PillButton>
            ))}
          </PillGroup>

          <PillGroup label="Tags">
            <PillButton active={untaggedOnly} onClick={onToggleUntagged}>
              {untaggedOnly ? "Untagged Only (Active)" : "Untagged Only"}
            </PillButton>
          </PillGroup>

          <PillGroup label="Sort Order">
            {[
              { value: "none", label: "Default" },
              { value: "newest", label: "Newest" },
              { value: "oldest", label: "Oldest" },
              { value: "name-asc", label: "Name (A–Z)" },
              { value: "name-desc", label: "Name (Z–A)" },
              { value: "quality-high", label: "Quality (High)" },
              { value: "quality-low", label: "Quality (Low)" },
              { value: "largest", label: "Largest" },
              { value: "smallest", label: "Smallest" },
            ].map((s) => (
              <PillButton
                key={s.value}
                active={sortOrder === s.value}
                onClick={() => onSortOrderChange(s.value)}
              >
                {s.label}
              </PillButton>
            ))}
          </PillGroup>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 px-1">
          <button
            type="button"
            onClick={onClearAll}
            className="rounded-xl border border-white/14 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] cursor-pointer"
          >
            Reset All
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white cursor-pointer"
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface OrganizeFoldersPopupProps {
  isOpen: boolean;
  onClose: () => void;
  dest: string;
  onDestChange: (val: string) => void;
  onOpenBrowse: () => void;
  mode: "copy" | "move";
  onModeChange: (mode: "copy" | "move") => void;
  totalAssignments: number;
  breakdown: Array<{ folderName: string; emoji: string; count: number }>;
  isOrganizing: boolean;
  progress: { processed: number; total: number; success: number; failed: number } | null;
  dryRunLogs: Array<{ action: string; source: string; dest: string; folderName: string }> | null;
  onDryRun: () => void;
  onExecute: () => void;
}

export function OrganizeFoldersPopup({
  isOpen,
  onClose,
  dest,
  onDestChange,
  onOpenBrowse,
  mode,
  onModeChange,
  totalAssignments,
  breakdown,
  isOrganizing,
  progress,
  dryRunLogs,
  onDryRun,
  onExecute,
}: OrganizeFoldersPopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isOrganizing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isOrganizing, onClose]);

  if (!isOpen) return null;

  const progressPct = progress
    ? Math.min(100, Math.round((progress.processed / Math.max(1, progress.total)) * 100))
    : 0;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={() => !isOrganizing && onClose()}
    >
      <div
        className="flex w-full max-w-2xl max-h-[82vh] flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header bar matching SearchPopup / FilterPopup / FolderTreePicker */}
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-200">
            <RiFolderTransferLine className="size-4 shrink-0 text-zinc-400" aria-hidden />
            <span className="font-semibold text-zinc-100">Organize Sorted Folders</span>
          </div>
          <span className="shrink-0 text-xs font-mono text-zinc-400">
            {totalAssignments.toLocaleString()} items · {breakdown.length} {breakdown.length === 1 ? "folder" : "folders"}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1 flex flex-col gap-4">
          {/* Destination root folder input */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-zinc-400">Destination Root Folder</span>
            <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-1.5">
              <RiFolder3Line className="size-4 shrink-0 text-zinc-500" aria-hidden />
              <input
                type="text"
                value={dest}
                onChange={(e) => onDestChange(e.target.value)}
                placeholder="/path/to/Sorted_Library"
                disabled={isOrganizing}
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 outline-none"
              />
              <button
                type="button"
                onClick={onOpenBrowse}
                disabled={isOrganizing}
                className="rounded-xl border border-white/14 bg-white/[0.06] px-3 py-1 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.12] hover:text-zinc-50 disabled:opacity-45 cursor-pointer"
              >
                Browse
              </button>
            </div>
          </div>

          {/* Transfer Mode */}
          <PillGroup label="Transfer Mode">
            <PillButton active={mode === "copy"} onClick={() => !isOrganizing && onModeChange("copy")}>
              Copy (APFS Clone • Keep Originals)
            </PillButton>
            <PillButton active={mode === "move"} onClick={() => !isOrganizing && onModeChange("move")}>
              Move into Category Folders
            </PillButton>
          </PillGroup>

          {/* Target Folder Structure */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-zinc-400">Folders to Create on Disk</span>
            {breakdown.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-3 py-4 text-center text-xs text-zinc-500">
                No sorted items ready to organize yet.
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {breakdown.map((b) => (
                  <span
                    key={b.folderName}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-200"
                  >
                    <span aria-hidden>{b.emoji}</span>
                    <span className="font-mono text-zinc-200">{b.folderName}/</span>
                    <span className="font-mono text-zinc-400">{b.count.toLocaleString()}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Live Transfer Progress */}
          {progress && (
            <div className="flex flex-col gap-1.5 rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
              <div className="flex items-center justify-between text-xs text-zinc-300 font-mono">
                <span>
                  {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} processed
                </span>
                <span>
                  {progress.success} ok{progress.failed > 0 ? ` · ${progress.failed} failed` : ""}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-zinc-200 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Dry Run Preview Log */}
          {dryRunLogs && (
            <div className="flex flex-col gap-1 max-h-44 overflow-y-auto rounded-2xl border border-white/10 bg-white/[0.03] p-2.5 text-[11px] font-mono text-zinc-300">
              {dryRunLogs.slice(0, 80).map((log, i) => (
                <div key={i} className="flex items-center gap-1.5 truncate">
                  <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-100">
                    {log.action}
                  </span>
                  <span className="truncate text-zinc-400">{log.source.split("/").pop()}</span>
                  <span className="text-zinc-500">→</span>
                  <span className="truncate text-zinc-200">{log.folderName}/</span>
                </div>
              ))}
              {dryRunLogs.length > 80 && (
                <div className="pt-1 text-zinc-500">
                  …and {dryRunLogs.length - 80} more operations
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer matching FilterPopup / FolderTreePicker */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 px-1">
          <button
            type="button"
            onClick={onDryRun}
            disabled={isOrganizing || totalAssignments === 0}
            className="rounded-xl border border-white/14 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
          >
            Dry Run Preview
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isOrganizing}
              className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onExecute}
              disabled={isOrganizing || totalAssignments === 0}
              className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-40 cursor-pointer"
            >
              {isOrganizing ? "Organizing…" : `Apply (${mode === "move" ? "Move" : "Copy"})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface BatchTagPopupProps {
  isOpen: boolean;
  onClose: () => void;
  itemCount: number;
  tagInput: string;
  onTagInputChange: (val: string) => void;
  onSubmit: () => void;
  isBusy: boolean;
}

export function BatchTagPopup({
  isOpen,
  onClose,
  itemCount,
  tagInput,
  onTagInputChange,
  onSubmit,
  isBusy,
}: BatchTagPopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={() => !isBusy && onClose()}
    >
      <div
        className="flex w-full max-w-lg flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex items-center gap-2 text-xs text-zinc-100 font-semibold">
            <RiPriceTag3Line className="size-4 text-zinc-400" aria-hidden />
            <span>Batch Tag</span>
          </div>
          <span className="text-xs font-mono text-zinc-400">{itemCount.toLocaleString()} items</span>
        </div>

        <div className="px-1 py-1 flex flex-col gap-3">
          <p className="text-xs text-zinc-400">
            Write EXIF/IPTC keywords &amp; Finder tags to selected files (comma separated).
          </p>
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
            <input
              type="text"
              autoFocus
              value={tagInput}
              onChange={(e) => onTagInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && tagInput.trim() && !isBusy) onSubmit();
              }}
              placeholder="e.g. Birthday, Trek, Favorites"
              className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
            />
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 border-t border-white/10 pt-2.5 px-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || !tagInput.trim()}
            onClick={onSubmit}
            className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-40 cursor-pointer"
          >
            {isBusy ? "Applying…" : "Apply Tags"}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface BatchUntagPopupProps {
  isOpen: boolean;
  onClose: () => void;
  itemCount: number;
  existingTags: string[];
  hasSortedClassifications: boolean;
  clearSortCategory: boolean;
  onToggleClearSortCategory: () => void;
  untagInput: string;
  onUntagInputChange: (val: string) => void;
  onSubmit: () => void;
  isBusy: boolean;
}

export function BatchUntagPopup({
  isOpen,
  onClose,
  itemCount,
  existingTags,
  hasSortedClassifications,
  clearSortCategory,
  onToggleClearSortCategory,
  untagInput,
  onUntagInputChange,
  onSubmit,
  isBusy,
}: BatchUntagPopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) return null;

  const activeList = untagInput
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const activeLower = new Set(activeList.map((t) => t.toLowerCase()));

  const toggleChip = (tag: string) => {
    if (activeLower.has(tag.toLowerCase())) {
      onUntagInputChange(activeList.filter((t) => t.toLowerCase() !== tag.toLowerCase()).join(", "));
    } else {
      onUntagInputChange([...activeList, tag].join(", "));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={() => !isBusy && onClose()}
    >
      <div
        className="flex w-full max-w-lg max-h-[82vh] flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex items-center gap-2 text-xs text-zinc-100 font-semibold">
            <RiPriceTag3Line className="size-4 text-zinc-400" aria-hidden />
            <span>Batch Untag</span>
          </div>
          <span className="text-xs font-mono text-zinc-400">{itemCount.toLocaleString()} items</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1 flex flex-col gap-3">
          {existingTags.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-zinc-400">
                Tags present on selection (click to mark for removal)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {existingTags.map((tag) => {
                  const sel = activeLower.has(tag.toLowerCase());
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleChip(tag)}
                      className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        sel
                          ? "bg-zinc-100 text-zinc-950"
                          : "border border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]"
                      }`}
                    >
                      {sel && <RiCloseLine className="size-3.5" aria-hidden />}
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-3 py-2.5 text-xs text-zinc-400">
              No Finder/EXIF keyword tags found on these files.
            </div>
          )}

          {hasSortedClassifications && (
            <button
              type="button"
              onClick={onToggleClearSortCategory}
              className={`flex items-center justify-between rounded-2xl border px-3 py-2 text-xs transition-colors cursor-pointer ${
                clearSortCategory
                  ? "border-zinc-200/40 bg-zinc-100/10 text-zinc-100"
                  : "border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/[0.06]"
              }`}
            >
              <span>Also remove from current Sort category</span>
              <span className="inline-flex size-4 items-center justify-center rounded border border-white/20">
                {clearSortCategory && <RiCheckLine className="size-3" />}
              </span>
            </button>
          )}

          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
            <input
              type="text"
              autoFocus
              value={untagInput}
              onChange={(e) => onUntagInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (untagInput.trim() || clearSortCategory) && !isBusy) onSubmit();
              }}
              placeholder="Or type tags to remove (comma separated)…"
              className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
            />
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 border-t border-white/10 pt-2.5 px-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || (!untagInput.trim() && !clearSortCategory)}
            onClick={onSubmit}
            className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-40 cursor-pointer"
          >
            {isBusy ? "Updating…" : "Remove Tags"}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface BatchRenamePopupProps {
  isOpen: boolean;
  onClose: () => void;
  itemCount: number;
  base: string;
  onBaseChange: (val: string) => void;
  addDate: boolean;
  onToggleAddDate: () => void;
  capitalize: boolean;
  onToggleCapitalize: () => void;
  onSubmit: () => void;
  isBusy: boolean;
}

export function BatchRenamePopup({
  isOpen,
  onClose,
  itemCount,
  base,
  onBaseChange,
  addDate,
  onToggleAddDate,
  capitalize,
  onToggleCapitalize,
  onSubmit,
  isBusy,
}: BatchRenamePopupProps) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) return null;

  const formattedKw = capitalize
    ? base
        .trim()
        .replace(/[^a-zA-Z0-9\s]/g, "")
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join("")
    : base.trim() || "Photo";
  const previewName = `${addDate ? "261214_" : ""}${formattedKw || "Photo"}_001.jpg`;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={() => !isBusy && onClose()}
    >
      <div
        className="flex w-full max-w-lg flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex items-center gap-2 text-xs text-zinc-100 font-semibold">
            <RiEditLine className="size-4 text-zinc-400" aria-hidden />
            <span>Batch Rename</span>
          </div>
          <span className="text-xs font-mono text-zinc-400">{itemCount.toLocaleString()} items</span>
        </div>

        <div className="px-1 py-1 flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-zinc-400">Base Keyword</span>
            <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2">
              <input
                type="text"
                autoFocus
                value={base}
                onChange={(e) => onBaseChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && base.trim() && !isBusy) onSubmit();
                }}
                placeholder="e.g. TokyoTrip"
                className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <PillButton active={addDate} onClick={onToggleAddDate}>
              Prepend EXIF Date (YYMMDD_)
            </PillButton>
            <PillButton active={capitalize} onClick={onToggleCapitalize}>
              CamelCase Format
            </PillButton>
          </div>

          <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs">
            <span className="text-zinc-400">Preview</span>
            <span className="font-mono text-zinc-200">{previewName}</span>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 border-t border-white/10 pt-2.5 px-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-transparent px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || !base.trim()}
            onClick={onSubmit}
            className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-40 cursor-pointer"
          >
            {isBusy ? "Renaming…" : "Rename Files"}
          </button>
        </div>
      </div>
    </div>
  );
}
