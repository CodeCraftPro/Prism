// components/base/tree-view/tree-view.tsx
"use client";

import { useCallback, useContext, useEffect, useState } from "react";
import type { ComponentProps, ComponentType, ContextType, KeyboardEventHandler, ReactNode, Ref } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { RiArrowRightSLine, RiFileLine, RiFolder3Line, RiFolderAddLine, RiFolderOpenLine, RiHardDrive2Line, RiHome4Line } from "@remixicon/react";
import {
  Button as AriaButton,
  Collection,
  CollectionRendererContext,
  DefaultCollectionRenderer,
  Tree as AriaTree,
  TreeItem as AriaTreeItem,
  TreeItemContent,
  TreeStateContext,
} from "react-aria-components";
import type {
  Key,
  TreeProps as AriaTreeProps,
  TreeItemProps as AriaTreeItemProps,
} from "react-aria-components";
import { useDirection } from "@/components/foundations/direction/direction";
import { MENU_ITEM_ACTIVE } from "@/components/base/dropdown/menu-styles";
import { cx } from "@/utils/cx";

type IconComponent = ComponentType<{
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
}>;

export interface TreeViewProps<T extends object> extends AriaTreeProps<T> {
  /** Medium rows are 36px tall; small rows are 32px. */
  size?: "sm" | "md";
  /** Show connected trunks and curved branches beside nested rows. */
  showGuides?: boolean;
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>;
  ref?: Ref<HTMLDivElement>;
}

/**
 * A source-owned tree for nested folders and structured content. React Aria
 * manages expansion, selection, typeahead, and locale-aware keyboard navigation.
 * Supply an aria-label or aria-labelledby and stable, unique item ids.
 * The tree grows with its content, leaving scrolling to the enclosing page.
 */
export function TreeView<T extends object>({
  size = "md",
  showGuides = true,
  selectionMode = "single",
  renderEmptyState = () => "No items.",
  className,
  onKeyDownCapture,
  ref,
  ...props
}: TreeViewProps<T>) {
  const direction = useDirection();
  const parentRenderer = useContext(CollectionRendererContext);
  const renderer = parentRenderer === DefaultCollectionRenderer && !props.dragAndDropHooks
    ? TREE_VIEW_RENDERER
    : parentRenderer;

  return (
    <div
      className="contents"
      onKeyDownCapture={(event) => {
        onKeyDownCapture?.(event);
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== (direction === "rtl" ? "ArrowLeft" : "ArrowRight")) return;
        const row = event.target;
        if (!(row instanceof HTMLElement) || row.getAttribute("role") !== "row" || row.getAttribute("aria-expanded") !== "true") return;

        // React Aria expands closed branches and handles parent navigation.
        // Complete forward navigation for an already-expanded branch, skipping
        // disabled rows. Focusing the child also updates React Aria's focus state.
        const level = Number(row.getAttribute("aria-level"));
        const tree = row.closest('[role="treegrid"]');
        const rows = Array.from(tree?.querySelectorAll<HTMLElement>('[role="row"][data-key]') ?? [])
          .filter((item) => item.closest('[role="treegrid"]') === tree && !item.closest('[data-tree-view-exiting]'));
        for (let index = rows.indexOf(row) + 1; index < rows.length; index++) {
          const child = rows[index];
          if (Number(child.getAttribute("aria-level")) <= level) break;
          if (child.getAttribute("aria-disabled") !== "true") {
            event.preventDefault();
            event.stopPropagation();
            child.focus();
            return;
          }
        }
      }}
    >
      <CollectionRendererContext.Provider value={renderer}>
        <AriaTree
          {...props}
          ref={ref}
          selectionMode={selectionMode}
          data-size={size}
          data-show-guides={showGuides}
          renderEmptyState={renderEmptyState}
          className={(state) => cx(
            "group/tree-view flex w-full min-w-0 flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-2 outline-none",
            renderer === TREE_VIEW_RENDERER ? "gap-0" : "gap-0.5",
            "data-[empty]:px-4 data-[empty]:py-8 data-[empty]:text-center data-[empty]:text-body-regular data-[empty]:text-text-tertiary",
            "data-[focus-visible]:ring-2 data-[focus-visible]:ring-border-focus-ring",
            typeof className === "function" ? className(state) : className,
          )}
        />
      </CollectionRendererContext.Provider>
    </div>
  );
}

export interface TreeViewItemProps<T extends object = object>
  extends Omit<AriaTreeItemProps<T>, "textValue" | "children"> {
  /** Visible label, also used for accessible naming and typeahead by default. */
  label: string;
  textValue?: string;
  /** Defaults to a folder for branches and a file for leaves. null hides it. */
  icon?: IconComponent | null;
  /** Optional replacement icon while a branch is open. */
  expandedIcon?: IconComponent;
  iconClassName?: string;
  /** Optional metadata or a badge at the end of the row. */
  trailingContent?: ReactNode;
  /** Nested TreeViewItem elements or a TreeViewCollection. */
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

export function TreeViewItem<T extends object = object>({
  label,
  textValue = label,
  icon,
  expandedIcon,
  iconClassName,
  trailingContent,
  children,
  className,
  style,
  ref,
  ...props
}: TreeViewItemProps<T>) {
  const direction = useDirection();

  return (
    <AriaTreeItem
      {...props}
      ref={ref}
      textValue={textValue}
      style={(state) => ({
        paddingInlineStart: `calc(0.5rem + ${(state.level - 1)} * 1.25rem)`,
        ...(typeof style === "function" ? style(state) : style),
      })}
      className={(state) => cx(
        "relative flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-xl pe-2 text-body-regular text-text-primary outline-none",
        "transition-[background-color,color,box-shadow] duration-150 motion-reduce:transition-none",
        "group-data-[size=sm]/tree-view:min-h-8 group-data-[size=sm]/tree-view:text-body-2-regular",
        (state.isHovered || state.isPressed || state.isFocusVisible) && !state.isDisabled && MENU_ITEM_ACTIVE,
        state.isSelected && MENU_ITEM_ACTIVE,
        state.isFocusVisible && "ring-2 ring-inset ring-border-focus-ring",
        state.isDisabled && "cursor-default text-text-placeholder",
        typeof className === "function" ? className(state) : className,
      )}
    >
      <TreeItemContent>
        {({ hasChildItems, isExpanded, isDisabled, level, state, id }) => {
          const Icon = icon === null ? null : (
            isExpanded && expandedIcon
              ? expandedIcon
              : icon ?? (hasChildItems ? (isExpanded ? RiFolderOpenLine : RiFolder3Line) : RiFileLine)
          );

          return (
            <>
              <TreeGuides state={state} id={id} level={level} expanded={hasChildItems && isExpanded} branchWidth={hasChildItems ? 12 : 16} direction={direction} />
              <span className="flex shrink-0 items-center gap-1">
                {hasChildItems ? (
                  <AriaButton
                    slot="chevron"
                    isDisabled={isDisabled}
                    className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors hover:text-foreground-icon-primary data-[focus-visible]:ring-2 data-[focus-visible]:ring-border-focus-ring"
                  >
                    <RiArrowRightSLine
                      aria-hidden
                      className={cx(
                        "size-4 opacity-50 transition-transform duration-150 motion-reduce:transition-none",
                        isExpanded ? "rotate-90" : direction === "rtl" && "rotate-180",
                      )}
                    />
                  </AriaButton>
                ) : (
                  // Leaves need less disclosure space. Keep root icons aligned,
                  // and pull nested leaves in so their branch stays compact.
                  <span aria-hidden className={cx("h-5 shrink-0", level > 1 ? "w-2" : "w-5")} />
                )}
                {Icon && <Icon aria-hidden className={cx(
                  "size-4 shrink-0 opacity-50",
                  hasChildItems ? "text-foreground-icon-primary" : "text-foreground-icon-secondary",
                  iconClassName,
                )} />}
              </span>
              <span className="min-w-0 flex-1 truncate text-start"><bdi>{label}</bdi></span>
              {trailingContent != null && (
                <span className="ms-auto shrink-0 text-caption-1-regular text-text-tertiary">{trailingContent}</span>
              )}
            </>
          );
        }}
      </TreeItemContent>
      {children}
    </AriaTreeItem>
  );
}

/** Use Collection for recursive rendering of data-driven trees. */
export { Collection as TreeViewCollection } from "react-aria-components";

const TREE_VIEW_RENDERER = {
  ...DefaultCollectionRenderer,
  CollectionRoot: AnimatedTreeCollection,
};

function AnimatedTreeCollection({ collection, ...props }: ComponentProps<typeof DefaultCollectionRenderer.CollectionRoot>) {
  const state = useContext(TreeStateContext);
  if (!state) return <DefaultCollectionRenderer.CollectionRoot collection={collection} {...props} />;

  return (
    <AnimatePresence initial={false}>
      {Array.from(collection).filter((node) => node.type !== "content").map((node) => (
        <AnimatedTreeRow key={node.key} state={state}>
          {node.render?.(node)}
        </AnimatedTreeRow>
      ))}
    </AnimatePresence>
  );
}

type TreeState = NonNullable<ContextType<typeof TreeStateContext>>;

function TreeGuides({ state, id, level, expanded, branchWidth, direction }: {
  state: TreeState;
  id: Key;
  level: number;
  expanded: boolean;
  branchWidth: number;
  direction: "ltr" | "rtl";
}) {
  const node = state.collection.getItem(id);
  if (!node) return null;

  // A descendant carries an outer trunk only when its ancestor has a sibling
  // still to come. This keeps the line connected through an expanded subtree,
  // while the final child's elbow closes that level of the tree.
  const continuingLevels: number[] = [];
  let ancestor = node.parentKey != null ? state.collection.getItem(node.parentKey) : null;
  let ancestorLevel = level - 1;
  while (ancestor) {
    if (ancestor.type === "item") {
      if (ancestorLevel > 1 && ancestor.nextKey != null) continuingLevels.push(ancestorLevel - 2);
      ancestorLevel--;
    }
    ancestor = ancestor.parentKey != null ? state.collection.getItem(ancestor.parentKey) : null;
  }

  const axis = (depth: number) => `calc(1.125rem + ${depth} * 1.25rem)`;

  return (
    <span aria-hidden data-tree-view-guides className="pointer-events-none absolute inset-0 text-foreground-icon-quaternary group-data-[show-guides=false]/tree-view:hidden">
      {continuingLevels.map((depth) => (
        <span key={depth} data-tree-view-trunk className="absolute -inset-y-px w-px bg-current" style={{ insetInlineStart: axis(depth) }} />
      ))}
      {level > 1 && (
        <span data-tree-view-branch className="absolute -inset-y-px" style={{ insetInlineStart: axis(level - 2), width: branchWidth }}>
          <span className="absolute start-0 top-0 w-px bg-current" style={{ bottom: "calc(50% + 6px)" }} />
          <svg
            width={branchWidth}
            height="7"
            viewBox={`0 0 ${branchWidth} 7`}
            fill="none"
            className={cx("absolute start-0", direction === "rtl" && "-scale-x-100")}
            style={{ top: "calc(50% - 6px)" }}
          >
            <path d={`M0.5 0 Q0.5 6 6.5 6 H${branchWidth - 0.5}`} stroke="currentColor" strokeWidth="1" />
          </svg>
          {node.nextKey != null && (
            <span data-tree-view-tail className="absolute start-0 bottom-0 w-px bg-current" style={{ top: "calc(50% - 6px)" }} />
          )}
        </span>
      )}
      {expanded && (
        <span data-tree-view-bridge className="absolute -bottom-px w-px bg-current" style={{ insetInlineStart: axis(level - 1), top: "calc(50% + 8px)" }} />
      )}
    </span>
  );
}

function AnimatedTreeRow({ state, children }: { state: TreeState; children: ReactNode }) {
  const isPresent = useIsPresent();
  const reduceMotion = useReducedMotion();
  const [lastPresentState, setLastPresentState] = useState(state);
  if (isPresent && lastPresentState !== state) setLastPresentState(state);

  // Preserve the row's last collection while it fades out. The live tree has
  // already removed it from keyboard navigation; the retained visual is inert.
  return (
    <motion.div
      role="presentation"
      className="relative min-w-0 shrink-0 overflow-hidden"
      data-tree-view-exiting={!isPresent || undefined}
      aria-hidden={!isPresent || undefined}
      inert={!isPresent}
      initial={reduceMotion ? false : { height: 0, paddingTop: 0, paddingBottom: 0, opacity: 0, y: -4, filter: "blur(4px)" }}
      animate={{ height: "auto", paddingTop: 1, paddingBottom: 1, opacity: 1, y: 0, filter: "blur(0px)" }}
      exit={{ height: 0, paddingTop: 0, paddingBottom: 0, opacity: 0, y: reduceMotion ? 0 : -4, filter: reduceMotion ? "blur(0px)" : "blur(4px)" }}
      transition={{ duration: reduceMotion ? 0 : 0.28, ease: [0.22, 1, 0.36, 1] }}
    >
      <TreeStateContext.Provider value={isPresent ? state : lastPresentState}>
        {children}
      </TreeStateContext.Provider>
    </motion.div>
  );
}

interface FsDirectory {
  name: string;
  path: string;
}

interface FsFile {
  name: string;
  path: string;
  size?: number;
}

interface FolderContents {
  directories: FsDirectory[];
  files: FsFile[];
  totalFiles?: number;
  error?: string;
}

function formatEntryBytes(bytes?: number): string {
  if (bytes === undefined || bytes < 0) return "";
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

export interface FolderTreePickerProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  title?: string;
  confirmLabel?: string;
}

/**
 * Self-contained TreeView folder & contents picker with integrated
 * New Folder, Cancel, and Select Folder controls directly inside the TreeView panel.
 */
export function FolderTreePicker({ isOpen, onClose, onSelect, title, confirmLabel }: FolderTreePickerProps) {
  const [roots, setRoots] = useState<FsDirectory[]>([]);
  const [contentsByPath, setContentsByPath] = useState<Record<string, FolderContents>>({});
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set());
  const [expandedKeys, setExpandedKeys] = useState<Set<Key>>(new Set());
  const [selectedFolder, setSelectedFolder] = useState<string>("");
  const [rootLoading, setRootLoading] = useState(false);
  const [rootError, setRootError] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const loadFolder = useCallback(async (dirPath: string) => {
    setLoadingPaths((prev) => new Set(prev).add(dirPath));
    try {
      const res = await fetch(`/api/fs?path=${encodeURIComponent(dirPath)}&includeFiles=1`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to read folder");
      setContentsByPath((prev) => ({
        ...prev,
        [dirPath]: {
          directories: data.directories || [],
          files: data.files || [],
          totalFiles: data.totalFiles || 0,
        },
      }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Unable to open folder";
      setContentsByPath((prev) => ({
        ...prev,
        [dirPath]: { directories: [], files: [], error: message },
      }));
    } finally {
      setLoadingPaths((prev) => {
        const next = new Set(prev);
        next.delete(dirPath);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const loadRoots = async () => {
      setRootLoading(true);
      setRootError("");
      try {
        const res = await fetch("/api/fs");
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load locations");
        if (!cancelled) setRoots(data.directories || []);
      } catch (err: unknown) {
        if (!cancelled) {
          setRootError(err instanceof Error ? err.message : "Failed to load folders");
        }
      } finally {
        if (!cancelled) setRootLoading(false);
      }
    };
    void loadRoots();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const handleExpandedChange = useCallback(
    (keys: Set<Key>) => {
      setExpandedKeys(keys);
      keys.forEach((key) => {
        const keyStr = String(key);
        if (!keyStr.startsWith("file:") && !keyStr.startsWith("meta:") && !contentsByPath[keyStr] && !loadingPaths.has(keyStr)) {
          void loadFolder(keyStr);
        }
      });
    },
    [contentsByPath, loadingPaths, loadFolder]
  );

  const handleSelectionChange = useCallback((keys: "all" | Set<Key>) => {
    if (keys === "all") return;
    const first = Array.from(keys)[0];
    if (!first) return;
    const keyStr = String(first);
    if (!keyStr.startsWith("file:") && !keyStr.startsWith("meta:")) {
      setSelectedFolder(keyStr);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const renderFolderNode = (dir: FsDirectory): ReactNode => {
    const entry = contentsByPath[dir.path];
    const isLoading = loadingPaths.has(dir.path);
    const isRootHome = dir.name === "Home";
    const isRootDrive = dir.path.startsWith("/Volumes") || dir.name === "Root (/)";

    const icon = isRootHome ? RiHome4Line : isRootDrive ? RiHardDrive2Line : RiFolder3Line;
    const expandedIcon = isRootHome ? RiHome4Line : isRootDrive ? RiHardDrive2Line : RiFolderOpenLine;

    const countBadge = entry
      ? `${entry.directories.length + (entry.totalFiles || entry.files.length)}`
      : isLoading
      ? "…"
      : undefined;

    const childNodes: ReactNode[] = [];
    if (isLoading && !entry) {
      childNodes.push(
        <TreeViewItem
          key={`meta:${dir.path}:loading`}
          id={`meta:${dir.path}:loading`}
          label="Loading…"
          icon={null}
          isDisabled
        />
      );
    } else if (entry?.error) {
      childNodes.push(
        <TreeViewItem
          key={`meta:${dir.path}:err`}
          id={`meta:${dir.path}:err`}
          label={entry.error}
          icon={null}
          isDisabled
        />
      );
    } else if (entry) {
      entry.directories.forEach((sub) => {
        childNodes.push(renderFolderNode(sub));
      });
      entry.files.forEach((file) => {
        childNodes.push(
          <TreeViewItem
            key={`file:${file.path}`}
            id={`file:${file.path}`}
            label={file.name}
            icon={RiFileLine}
            trailingContent={formatEntryBytes(file.size)}
            isDisabled
          />
        );
      });
      if ((entry.totalFiles || 0) > entry.files.length) {
        const remaining = (entry.totalFiles || 0) - entry.files.length;
        childNodes.push(
          <TreeViewItem
            key={`meta:${dir.path}:more`}
            id={`meta:${dir.path}:more`}
            label={`+${remaining.toLocaleString()} more files inside`}
            icon={null}
            isDisabled
          />
        );
      }
      if (childNodes.length === 0) {
        childNodes.push(
          <TreeViewItem
            key={`meta:${dir.path}:empty`}
            id={`meta:${dir.path}:empty`}
            label="Empty folder"
            icon={null}
            isDisabled
          />
        );
      }
    }

    return (
      <TreeViewItem
        key={dir.path}
        id={dir.path}
        label={dir.name}
        icon={icon}
        expandedIcon={expandedIcon}
        hasChildItems={true}
        trailingContent={countBadge}
        onAction={() => {
          setSelectedFolder(dir.path);
          onSelect(dir.path);
          onClose();
        }}
      >
        {childNodes.length > 0 ? <Collection>{childNodes}</Collection> : null}
      </TreeViewItem>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-2xl max-h-[82vh] flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs">
            <div className="flex items-center gap-2 text-zinc-100 font-semibold">
              <RiFolder3Line className="size-4 text-zinc-400" aria-hidden />
              <span>{title}</span>
            </div>
            <span className="font-mono text-zinc-400">
              {selectedFolder ? selectedFolder.split("/").pop() || selectedFolder : "Pick destination"}
            </span>
          </div>
        )}
        {isCreatingFolder && selectedFolder && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newFolderName.trim()) return;
              setIsCreatingFolder(false);
              try {
                const res = await fetch("/api/mkdir", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    dirPath: selectedFolder,
                    folderName: newFolderName.trim(),
                  }),
                });
                if (!res.ok) {
                  const data = await res.json();
                  throw new Error(data.error || "Failed to create folder");
                }
                setNewFolderName("");
                await loadFolder(selectedFolder);
                setExpandedKeys((prev) => new Set(prev).add(selectedFolder));
              } catch (err: unknown) {
                alert(err instanceof Error ? err.message : "Failed to create folder");
              }
            }}
            className="mb-2 flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] p-2"
          >
            <input
              type="text"
              autoFocus
              placeholder={`New folder inside ${selectedFolder.split("/").pop() || selectedFolder}`}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-white/12 bg-black/50 px-3 py-1.5 text-sm text-zinc-100 outline-none focus:border-white/30"
            />
            <button
              type="submit"
              className="rounded-xl bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-white cursor-pointer"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => {
                setIsCreatingFolder(false);
                setNewFolderName("");
              }}
              className="rounded-xl px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-white/5 hover:text-zinc-100 cursor-pointer"
            >
              Cancel
            </button>
          </form>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {rootLoading ? (
            <div className="flex h-48 items-center justify-center text-sm text-zinc-400">
              Loading folders…
            </div>
          ) : rootError ? (
            <div className="p-4 text-sm text-zinc-300">{rootError}</div>
          ) : (
            <TreeView
              aria-label="Folders and contents"
              size="md"
              showGuides
              selectionMode="single"
              expandedKeys={expandedKeys}
              onExpandedChange={handleExpandedChange}
              selectedKeys={selectedFolder ? new Set([selectedFolder]) : new Set()}
              onSelectionChange={handleSelectionChange}
              className="border-0 bg-transparent p-0"
            >
              {roots.map((dir) => renderFolderNode(dir))}
            </TreeView>
          )}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 px-1">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              disabled={!selectedFolder}
              onClick={() => setIsCreatingFolder(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/14 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] disabled:opacity-35 cursor-pointer disabled:cursor-default"
            >
              <RiFolderAddLine className="size-4" aria-hidden />
              New Folder
            </button>
            {selectedFolder && (
              <span
                className="truncate text-xs text-zinc-400 font-mono"
                title={selectedFolder}
              >
                {selectedFolder}
              </span>
            )}
          </div>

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
              disabled={!selectedFolder}
              onClick={() => {
                if (selectedFolder) {
                  onSelect(selectedFolder);
                  onClose();
                }
              }}
              className="rounded-xl bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-35 cursor-pointer disabled:cursor-default"
            >
              {confirmLabel || "Select Folder"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
