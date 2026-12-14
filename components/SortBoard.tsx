'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Folder,
  FolderOutput,
  Minus,
  Play,
  Plus,
  Sparkles,
  Square,
  Video,
} from 'lucide-react';
import type { FileInfo } from '@/lib/imageMeta';
import {
  SORT_CATEGORIES,
  SORT_CATEGORY_MAP,
  type SortCategoryDef,
  type SortCategoryKey,
  inferFallbackSortCategory,
  isVideoPath,
} from '@/lib/sortCategories';
import SquishSwitch from './reactbits/SquishSwitch';
import styles from './SortBoard.module.css';

export interface SortArrivalEvent {
  seq: number;
  path: string;
  categoryKey: SortCategoryKey;
  reason?: string;
}

export interface SortDupesStats {
  duplicateCount: number;
  groupCount: number;
  reclaimableBytes: number;
  dupePaths?: string[];
}

interface SortBoardProps {
  files: FileInfo[];
  folder?: string;
  selected: Set<string>;
  onToggleCategorySelection: (paths: string[], selectAll: boolean) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onSelectPaths?: (paths: string[]) => void;
  onOpenCategory: (key: SortCategoryKey) => void;
  onStartSort: (forceResort?: boolean) => void;
  onStopSort: () => void;
  onOpenOrganizeFolders: () => void;
  onChooseFolder?: () => void;
  isSorting: boolean;
  sortProgress: {
    processed: number;
    total: number;
    currentFile: string;
    lastCategory?: SortCategoryKey;
    lastReason?: string;
  };
  latestArrival?: SortArrivalEvent | null;
  latestArrivals?: SortArrivalEvent[];
  dupesStats?: SortDupesStats;
  isCheckingDupes?: boolean;
  cloudSortEnabled?: boolean;
  onToggleCloudSort?: (enabled: boolean) => void;
  cloudProvider?: 'claude' | 'gemini';
  onCloudProviderChange?: (provider: 'claude' | 'gemini') => void;
  claudeAvailable?: boolean;
  geminiConfigured?: boolean;
  geminiApiKey?: string;
  onGeminiApiKeyChange?: (key: string) => void;
}

const SLOTS_PER_CARD = 12;
const MAX_SPHERE_TILES = 320;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function hashPath(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function resolveCategoryForFile(file: FileInfo): SortCategoryKey | null {
  if (file.sortCategory && file.sortCategory in SORT_CATEGORY_MAP) {
    return file.sortCategory as SortCategoryKey;
  }
  if (file.aiCategory || file.isJunk) {
    return inferFallbackSortCategory(file.path, file.tags, file.aiCategory, file.quality);
  }
  return null;
}

export default function SortBoard({
  files,
  folder,
  selected,
  onToggleCategorySelection,
  onSelectAll,
  onClearSelection,
  onSelectPaths,
  onOpenCategory,
  onStartSort,
  onStopSort,
  onOpenOrganizeFolders,
  onChooseFolder,
  isSorting,
  sortProgress,
  latestArrival,
  latestArrivals,
  dupesStats,
  isCheckingDupes = false,
  cloudSortEnabled = false,
  onToggleCloudSort,
  cloudProvider = 'claude',
  onCloudProviderChange,
  claudeAvailable = true,
  geminiConfigured = false,
  geminiApiKey = '',
  onGeminiApiKeyChange,
}: SortBoardProps) {
  const sphereHostRef = useRef<HTMLDivElement>(null);
  const dotElsRef = useRef<Array<HTMLDivElement | null>>([]);
  const tilePosRef = useRef<Array<{ sx: number; sy: number; scale: number; alive: boolean }>>([]);
  const tileRemainingRef = useRef<number[]>([]);
  const sortedRatioRef = useRef(0);
  const isSortingRef = useRef(isSorting);
  const pathToTileIdxRef = useRef<Map<string, number>>(new Map());
  const sphereAngleRef = useRef(0);
  const flyLayerRef = useRef<HTMLDivElement>(null);
  const pulseTimerRef = useRef<Partial<Record<SortCategoryKey, number>>>({});
  const lastHandledSeqRef = useRef(0);

  const [pulsingCats, setPulsingCats] = useState<Partial<Record<SortCategoryKey, boolean>>>({});

  const dupePathSet = useMemo(() => new Set(dupesStats?.dupePaths ?? []), [dupesStats?.dupePaths]);

  const {
    buckets,
    sortedPaths,
    classifiedCount,
    aiSortedCount,
    photoSortedCount,
    videoSortedCount,
    totalPhotoCount,
    totalVideoCount,
    activeCategoryCount,
  } = useMemo(() => {
    const map: Record<SortCategoryKey, FileInfo[]> = {
      selfies: [],
      people: [],
      pets: [],
      food: [],
      travel: [],
      city: [],
      home: [],
      docs: [],
      memes: [],
      screenshots: [],
      vtalk: [],
      vtravel: [],
      vscreen: [],
      vclips: [],
      dupes: [],
      blurry: [],
      private_18: [],
      icons: [],
    };

    const sPaths: string[] = [];
    let classified = 0;
    let aiCount = 0;
    let pSorted = 0;
    let vSorted = 0;
    let pTotal = 0;
    let vTotal = 0;

    for (const file of files) {
      const isVid = isVideoPath(file.path);
      if (isVid) vTotal += 1;
      else pTotal += 1;

      const isDupe = dupePathSet.has(file.path);
      const aiKey = resolveCategoryForFile(file);
      if (aiKey) aiCount += 1;

      if (isDupe) {
        map.dupes.push(file);
        sPaths.push(file.path);
        if (aiKey) classified += 1;
        continue;
      }

      if (!aiKey) continue;
      map[aiKey].push(file);
      sPaths.push(file.path);
      classified += 1;
      if (isVid) vSorted += 1;
      else pSorted += 1;
    }

    let activeCats = 0;
    for (const cat of SORT_CATEGORIES) {
      if (map[cat.key].length > 0) activeCats += 1;
    }

    return {
      buckets: map,
      sortedPaths: sPaths,
      classifiedCount: classified,
      aiSortedCount: aiCount,
      photoSortedCount: pSorted,
      videoSortedCount: vSorted,
      totalPhotoCount: pTotal,
      totalVideoCount: vTotal,
      activeCategoryCount: activeCats,
    };
  }, [files, dupePathSet]);

  const photoCats = useMemo(() => SORT_CATEGORIES.filter((c) => c.kind === 'photo'), []);
  const videoCats = useMemo(() => SORT_CATEGORIES.filter((c) => c.kind === 'video'), []);
  const reviewCats = useMemo(() => {
    const raw = SORT_CATEGORIES.filter((c) => c.kind === 'review');
    const order: Record<string, number> = { dupes: 0, private_18: 1, blurry: 2, icons: 3 };
    return [...raw].sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));
  }, []);

  const folderName = useMemo(() => {
    if (!folder?.trim()) return '';
    return folder.trim().split('/').filter(Boolean).pop() || folder.trim();
  }, [folder]);

  const validPreviewCandidates = useMemo(() => {
    const valid = files.filter((f) => f.size >= 256 && f.aiCategory !== 'CORRUPT_FILE');
    return valid.length > 0 ? valid : files;
  }, [files]);

  const filesSignature = `${files.length}:${validPreviewCandidates[0]?.path ?? ''}:${validPreviewCandidates[validPreviewCandidates.length - 1]?.path ?? ''}`;

  const sphereSamples = useMemo(() => {
    const pool = validPreviewCandidates;
    const count = Math.min(pool.length, MAX_SPHERE_TILES);
    if (count === 0) return [] as FileInfo[];
    const stride = pool.length / count;
    const sampled: FileInfo[] = new Array(count);
    for (let t = 0; t < count; t += 1) {
      sampled[t] = pool[Math.min(pool.length - 1, Math.floor(t * stride))];
    }
    return sampled;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesSignature]);

  const { tileRemaining, pathToTileIdx } = useMemo(() => {
    const count = sphereSamples.length;
    if (count === 0 || files.length === 0) {
      return { tileRemaining: [] as number[], pathToTileIdx: new Map<string, number>() };
    }
    const remaining = new Array<number>(count).fill(0);
    const pMap = new Map<string, number>();
    for (let i = 0; i < files.length; i += 1) {
      // Uniform pseudo-random distribution across sphere tiles so orb depletes evenly everywhere
      const tIdx = hashPath(files[i].path) % count;
      pMap.set(files[i].path, tIdx);
      if (!resolveCategoryForFile(files[i])) {
        remaining[tIdx] += 1;
      }
    }
    return { tileRemaining: remaining, pathToTileIdx: pMap };
  }, [files, sphereSamples.length]);

  // Keep refs updated smoothly without restarting the 60fps requestAnimationFrame loop
  useEffect(() => {
    tileRemainingRef.current = tileRemaining;
    pathToTileIdxRef.current = pathToTileIdx;
    sortedRatioRef.current = files.length > 0 ? Math.min(1, aiSortedCount / files.length) : 0;
    isSortingRef.current = isSorting;
  }, [tileRemaining, pathToTileIdx, aiSortedCount, files.length, isSorting]);

  // Continuous proportional 3D Fibonacci sphere matching Photo Sorter calm speed & circular geometry
  useEffect(() => {
    if (sphereSamples.length === 0) return;

    const total = sphereSamples.length;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const pts = sphereSamples.map((sample, idx) => {
      const y = 1 - (idx / Math.max(1, total - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * idx;
      const threshold = ((hashPath(sample.path) % 1000) + 0.5) / 1000;
      return { x: Math.cos(theta) * r, y, z: Math.sin(theta) * r, threshold };
    });

    tilePosRef.current = pts.map(() => ({ sx: 0, sy: 0, scale: 1, alive: true }));

    let raf = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const sortingNow = isSortingRef.current;
      // Match claude-photo-sorter speed (0.35 rad/s during sort, gentle 0.22 rad/s idle)
      sphereAngleRef.current += dt * (sortingNow ? 0.35 : 0.22);
      const angle = sphereAngleRef.current;

      const tilt = Math.sin(now / 4000) * 0.35;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const cosT = Math.cos(tilt);
      const sinT = Math.sin(tilt);
      const remArr = tileRemainingRef.current;
      const remainingFraction = Math.max(0, 1 - sortedRatioRef.current);

      const hostRect = sphereHostRef.current?.getBoundingClientRect();
      const hostW = hostRect?.width || 360;
      const hostH = hostRect?.height || 360;
      const radius = Math.max(88, Math.min(hostW, hostH) * (sortingNow ? 0.32 : 0.36));
      const cx = hostRect ? hostRect.left + hostW * 0.5 : 0;
      const cy = hostRect ? hostRect.top + hostH * 0.5 : 0;

      for (let i = 0; i < pts.length; i += 1) {
        const el = dotElsRef.current[i];
        if (!el) continue;
        const p = pts[i];
        const alive = remainingFraction > p.threshold && (remArr[i] ?? 1) > 0;
        const rx = p.x * cosA - p.z * sinA;
        const z0 = p.x * sinA + p.z * cosA;
        const ry = p.y * cosT - z0 * sinT;
        const rz = p.y * sinT + z0 * cosT;
        const depth = (rz + 1) * 0.5;
        const scale = alive ? 0.45 + depth * 0.75 : 0.15;
        const opacity = alive ? 0.2 + depth * 0.8 : 0;

        const tx = rx * radius;
        const ty = ry * radius;
        el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
        el.style.opacity = opacity.toFixed(2);
        el.style.zIndex = String(Math.round(depth * 100));

        tilePosRef.current[i] = {
          sx: cx + tx,
          sy: cy + ty,
          scale,
          alive,
        };
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sphereSamples]);

  // Parabolic rotated-arc flight animation matching claude-photo-sorter release(it)
  const launchFlyThumb = useCallback((filePath: string, categoryKey: SortCategoryKey) => {
    const sphereEl = sphereHostRef.current;
    const layerEl = flyLayerRef.current;
    const targetCard = document.querySelector<HTMLElement>(`[data-sort-cat="${categoryKey}"]`);
    if (!sphereEl || !layerEl || !targetCard) return;

    const slots = targetCard.querySelectorAll<HTMLElement>(`.${styles.slot}`);
    const slotEl = slots.length > 0 ? slots[Math.floor(Math.random() * Math.min(slots.length, 6))] : null;
    const sRect = sphereEl.getBoundingClientRect();
    const to = (slotEl || targetCard).getBoundingClientRect();
    if (sRect.width === 0 || to.width === 0) return;

    const mappedTile = pathToTileIdxRef.current.get(filePath);
    const tilePos = mappedTile !== undefined ? tilePosRef.current[mappedTile] : undefined;
    const s = 30 * (tilePos?.scale || 1);
    const sx = (tilePos && tilePos.sx > 0 ? tilePos.sx : sRect.left + sRect.width / 2);
    const sy = (tilePos && tilePos.sy > 0 ? tilePos.sy : sRect.top + sRect.height / 2);
    const tx = to.left + to.width / 2;
    const ty = to.top + to.height / 2;

    const node = document.createElement('div');
    node.className = styles.flyThumb;
    node.style.width = `${s.toFixed(1)}px`;
    node.style.height = `${s.toFixed(1)}px`;
    const img = document.createElement('img');
    img.className = styles.flyThumbImg;
    img.src = `/api/image?path=${encodeURIComponent(filePath)}&thumbnail=true`;
    img.alt = '';
    node.appendChild(img);
    layerEl.appendChild(node);

    const mx = (sx + tx) / 2 + (Math.random() - 0.5) * 110;
    const my = (sy + ty) / 2 - 55 - Math.random() * 75;
    const rot = (Math.random() - 0.5) * 44;
    const targetScale = Math.max(0.4, (slotEl ? to.width : 28) / s);

    const anim = node.animate(
      [
        { transform: `translate3d(${sx - s / 2}px, ${sy - s / 2}px, 0) scale(1)`, opacity: 1 },
        { transform: `translate3d(${mx - s / 2}px, ${my - s / 2}px, 0) scale(1.22) rotate(${rot.toFixed(1)}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate3d(${tx - s / 2}px, ${ty - s / 2}px, 0) scale(${targetScale.toFixed(3)})`, opacity: 0.9 },
      ],
      { duration: 600 + Math.random() * 340, easing: 'cubic-bezier(.55,0,.25,1)' }
    );

    anim.onfinish = () => {
      node.remove();
      setPulsingCats((prev) => ({ ...prev, [categoryKey]: true }));
      window.clearTimeout(pulseTimerRef.current[categoryKey]);
      pulseTimerRef.current[categoryKey] = window.setTimeout(() => {
        setPulsingCats((prev) => ({ ...prev, [categoryKey]: false }));
      }, 280);
    };
  }, []);

  const flyQueueRef = useRef<SortArrivalEvent[]>([]);
  const flyDrainTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const incoming: SortArrivalEvent[] = [];
    if (latestArrivals && latestArrivals.length > 0) {
      for (const ev of latestArrivals) {
        if (ev.seq > lastHandledSeqRef.current) incoming.push(ev);
      }
    } else if (latestArrival && latestArrival.seq > lastHandledSeqRef.current) {
      incoming.push(latestArrival);
    }
    if (incoming.length === 0) return;

    lastHandledSeqRef.current = incoming[incoming.length - 1].seq;
    // Shuffle incoming batch slightly & cap visual queue to keep animation fluid at ~35ms cadence
    const sampled = incoming.length > 16
      ? incoming.filter((_, idx) => idx % Math.ceil(incoming.length / 16) === 0)
      : incoming;
    flyQueueRef.current.push(...sampled);
    if (flyQueueRef.current.length > 48) {
      flyQueueRef.current = flyQueueRef.current.slice(-48);
    }

    if (flyDrainTimerRef.current === null) {
      const drainNext = () => {
        const next = flyQueueRef.current.shift();
        if (!next) {
          flyDrainTimerRef.current = null;
          return;
        }
        const visualCat: SortCategoryKey = dupePathSet.has(next.path) ? 'dupes' : next.categoryKey;
        launchFlyThumb(next.path, visualCat);
        flyDrainTimerRef.current = window.setTimeout(drainNext, 38);
      };
      flyDrainTimerRef.current = window.setTimeout(drainNext, 10);
    }
  }, [latestArrival, latestArrivals, launchFlyThumb, dupePathSet]);

  useEffect(() => {
    return () => {
      if (flyDrainTimerRef.current !== null) {
        window.clearTimeout(flyDrainTimerRef.current);
      }
    };
  }, []);

  const progressPct = useMemo(() => {
    if (files.length === 0) return 0;
    if (isSorting) {
      const denom = Math.max(1, sortProgress.total || files.length);
      return Math.min(100, Math.round((sortProgress.processed / denom) * 100));
    }
    return Math.min(100, Math.round((classifiedCount / files.length) * 100));
  }, [files.length, isSorting, sortProgress.processed, sortProgress.total, classifiedCount]);

  const [sortStartedAt, setSortStartedAt] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!isSorting) {
      setSortStartedAt(null);
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    setSortStartedAt(start);
    setElapsedSec(0);
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isSorting]);

  const formatElapsed = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const etaLabel = useMemo(() => {
    if (!isSorting || !sortStartedAt || sortProgress.processed <= 0 || sortProgress.total <= 0) {
      return 'starting…';
    }
    const remaining = Math.max(0, sortProgress.total - sortProgress.processed);
    if (remaining === 0) return 'finishing…';
    const rate = sortProgress.processed / Math.max(1, elapsedSec);
    if (rate <= 0) return 'calculating…';
    const etaSec = Math.round(remaining / rate);
    if (etaSec < 60) return `about ${etaSec}s left`;
    const mins = Math.max(1, Math.round(etaSec / 60));
    return `about ${mins} min left`;
  }, [isSorting, sortStartedAt, elapsedSec, sortProgress.processed, sortProgress.total]);

  const isDone = !isSorting && aiSortedCount > 0;
  const activeCatDef = sortProgress.lastCategory ? SORT_CATEGORY_MAP[sortProgress.lastCategory] : null;
  const dupeCount = dupesStats?.duplicateCount ?? 0;

  const renderCategoryCard = (def: SortCategoryDef, wide = false) => {
    const items = buckets[def.key];
    let selectedHere = 0;
    for (const item of items) {
      if (selected.has(item.path)) selectedHere += 1;
    }
    const allSel = items.length > 0 && selectedHere === items.length;
    const someSel = selectedHere > 0 && selectedHere < items.length;
    const isPulsing = Boolean(pulsingCats[def.key]);

    const overflowCount = Math.max(0, items.length - SLOTS_PER_CARD);
    const isAdult = def.key === 'private_18';
    const isReview = def.kind === 'review';

    return (
      <div
        key={def.key}
        role="button"
        tabIndex={0}
        data-sort-cat={def.key}
        className={[
          styles.card,
          wide ? styles.cardWide : '',
          isAdult ? styles.cardAdult : isReview ? styles.cardReview : '',
          items.length === 0 && !isSorting ? styles.cardDimmed : '',
          isPulsing ? styles.cardHit : '',
          allSel ? styles.cardSelectedAll : someSel ? styles.cardSelectedSome : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onOpenCategory(def.key)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenCategory(def.key);
          }
        }}
        title={`${def.label} → ${def.folderName}/`}
      >
        <div className={styles.ch}>
          <span className={styles.emoji} aria-hidden="true">
            {def.emoji}
          </span>
          <span className={styles.name}>{def.label}</span>
          <span className={styles.rightMeta}>
            <span
              className={`${styles.cardCount} ${items.length > 0 ? styles.cardCountOn : ''} ${
                isPulsing ? styles.cardCountPop : ''
              }`}
            >
              {items.length}
            </span>
            <button
              type="button"
              disabled={items.length === 0}
              className={`${styles.selectBox} ${
                allSel ? styles.selectBoxOn : someSel ? styles.selectBoxPartial : ''
              }`}
              title={
                items.length === 0
                  ? 'Empty category'
                  : allSel
                  ? `Deselect all in ${def.label}`
                  : `Select all in ${def.label}`
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleCategorySelection(
                  items.map((f) => f.path),
                  !allSel
                );
              }}
            >
              {allSel ? <Check size={11} strokeWidth={2.6} /> : someSel ? <Minus size={11} strokeWidth={2.6} /> : null}
            </button>
          </span>
        </div>

        {/* Fixed 12-slot architectural grid matching claude-photo-sorter */}
        <div className={styles.gridSlots}>
          {Array.from({ length: SLOTS_PER_CARD }).map((_, slotIdx) => {
            const item = items[slotIdx];
            if (!item) {
              return <div key={slotIdx} className={styles.slot} />;
            }
            const isItemSel = selected.has(item.path);
            const isVid = isVideoPath(item.path);
            const isLastOverflow = slotIdx === SLOTS_PER_CARD - 1 && overflowCount > 0;
            return (
              <div
                key={item.path}
                className={`${styles.slot} ${isItemSel ? styles.slotSelected : ''}`}
              >
                <img
                  src={`/api/image?path=${encodeURIComponent(item.path)}&thumbnail=true`}
                  alt=""
                  decoding="async"
                  loading="eager"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
                {isVid && (
                  <span className={styles.videoBadge} aria-hidden="true">
                    <Video size={9} />
                  </span>
                )}
                {isLastOverflow && <div className={styles.slotOverflow}>+{overflowCount}</div>}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className={styles.boardRoot}>
      {/* Clean Title Row (.mx-title) */}
      <div className={styles.titleBar}>
        <h1>Sorting {folderName || 'my library'}</h1>
        {files.length > 0 && (
          <span className={styles.mxCount}>{files.length.toLocaleString()}</span>
        )}
        <span className={styles.mxSub} title={folder || undefined}>
          {folder || 'No directory scanned'}
        </span>
        <span className={styles.spacer} />

        <div className={styles.titleActions}>
          {onChooseFolder && (
            <button type="button" className={styles.mxBtn} onClick={onChooseFolder}>
              <Plus size={14} />
              New sort
            </button>
          )}

          {sortedPaths.length > 0 && (
            <button
              type="button"
              className={`${styles.mxBtn} ${styles.mxBtnSmall}`}
              onClick={() => {
                if (selected.size > 0) onClearSelection();
                else if (onSelectPaths) onSelectPaths(sortedPaths);
                else onSelectAll();
              }}
            >
              {selected.size > 0 ? `Clear (${selected.size})` : 'Select all'}
            </button>
          )}

          <button
            type="button"
            className={styles.mxBtn}
            disabled={classifiedCount === 0}
            onClick={onOpenOrganizeFolders}
            title={`Create ${activeCategoryCount} physical folder${activeCategoryCount === 1 ? '' : 's'} on disk`}
          >
            <FolderOutput size={14} />
            Organize ({activeCategoryCount} {activeCategoryCount === 1 ? 'folder' : 'folders'})
          </button>

          <div className={styles.enginePill} title="OFF: Local MobileCLIP2 • ON: Claude Code CLI or Free Google AI (contact sheets)">
            <SquishSwitch
              checked={cloudSortEnabled}
              onChange={(next) => onToggleCloudSort?.(next)}
              disabled={isSorting}
              ariaLabel="Toggle Cloud AI sorting"
              trackColor="#27272a"
              trackOnColor="#f5f5f5"
              width={44}
              height={22}
              radius={11}
              speed={50}
              stretch={36}
              hoverScale={1.035}
              colorDuration={320}
            />
            <span className={`${styles.engineText} ${cloudSortEnabled ? styles.engineTextOn : ''}`}>
              {cloudSortEnabled ? (
                <>
                  <Sparkles size={12} />
                  {cloudProvider === 'gemini' ? 'Google AI' : 'Claude AI'}
                </>
              ) : (
                'MobileCLIP'
              )}
            </span>
            {cloudSortEnabled && onCloudProviderChange && (
              <div className={styles.providerSeg} role="group" aria-label="Cloud AI provider">
                <button
                  type="button"
                  disabled={isSorting}
                  className={`${styles.providerBtn} ${cloudProvider === 'claude' ? styles.providerBtnOn : ''}`}
                  onClick={() => onCloudProviderChange('claude')}
                  title={claudeAvailable ? 'Use local Claude Code CLI (no API key needed)' : 'Claude CLI not found on PATH'}
                >
                  Claude
                </button>
                <button
                  type="button"
                  disabled={isSorting}
                  className={`${styles.providerBtn} ${cloudProvider === 'gemini' ? styles.providerBtnOn : ''}`}
                  onClick={() => onCloudProviderChange('gemini')}
                  title="Use free Google AI (Gemini Flash)"
                >
                  Google AI
                </button>
              </div>
            )}
            {classifiedCount > 0 && cloudSortEnabled && cloudProvider === 'gemini' && !geminiConfigured && onGeminiApiKeyChange && (
              <input
                type="password"
                className={styles.keyInput}
                style={{ width: '132px', height: '24px', borderRadius: '999px' }}
                placeholder="GEMINI_API_KEY"
                value={geminiApiKey}
                onChange={(e) => onGeminiApiKeyChange(e.target.value)}
                aria-label="Google AI Studio Gemini API Key"
              />
            )}
          </div>

          <button
            type="button"
            className={`${styles.mxBtn} ${isSorting ? styles.mxBtnStop : styles.mxBtnSolid}`}
            disabled={files.length === 0 && !isSorting}
            onClick={() => (isSorting ? onStopSort() : onStartSort(classifiedCount > 0))}
          >
            {isSorting ? (
              <>
                <Square size={12} fill="currentColor" />
                Stop
              </>
            ) : (
              <>
                <Play size={13} fill="currentColor" />
                {classifiedCount > 0 ? 'Re-sort' : 'Start sorting'}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Unified Segmented KPI Strip (.mx-kpis) */}
      <section className={styles.mxKpis} aria-label="Sorting summary">
        <div className={styles.mxKpi}>
          <h3>Files checked</h3>
          <b>{classifiedCount.toLocaleString()}</b>
          <small>of {files.length.toLocaleString()} scanned</small>
        </div>

        <div className={styles.mxKpi}>
          <h3>Photos sorted</h3>
          <b>{photoSortedCount.toLocaleString()}</b>
          <small>of {totalPhotoCount.toLocaleString()} photos</small>
        </div>

        <div className={styles.mxKpi}>
          <h3>Videos sorted</h3>
          <b>{videoSortedCount.toLocaleString()}</b>
          <small>of {totalVideoCount.toLocaleString()} videos</small>
        </div>

        <div className={styles.mxKpi}>
          <h3>Categories</h3>
          <b>
            {activeCategoryCount}
            <span className={styles.of}>/{SORT_CATEGORIES.length}</span>
          </b>
          <small>
            {activeCategoryCount} {activeCategoryCount === 1 ? 'folder' : 'folders'} on disk
          </small>
        </div>

        <div
          className={`${styles.mxKpi} ${dupeCount > 0 && onSelectPaths ? styles.mxKpiClickable : ''}`}
          onClick={() => {
            if (dupeCount > 0 && onSelectPaths && dupesStats?.dupePaths?.length) {
              onSelectPaths(dupesStats.dupePaths);
            }
          }}
          title={dupeCount > 0 ? `Click to select ${dupeCount} duplicate files` : undefined}
        >
          <h3>Duplicates found</h3>
          <b>{isCheckingDupes ? '…' : dupeCount.toLocaleString()}</b>
          <small>
            {isCheckingDupes
              ? 'Scanning SHA-256…'
              : `${dupesStats?.groupCount ?? 0} exact ${(dupesStats?.groupCount ?? 0) === 1 ? 'group' : 'groups'}`}
          </small>
        </div>

        <div className={styles.mxKpi}>
          <h3>Space saved</h3>
          <b>{isCheckingDupes ? '…' : formatBytes(dupesStats?.reclaimableBytes ?? 0)}</b>
          <small>if duplicates removed</small>
        </div>

        <div className={`${styles.progress} ${isDone ? styles.progressDone : ''}`}>
          <i style={{ width: `${progressPct}%` }} />
        </div>
      </section>

      {/* 3-Column Board: Photos | Free-Floating 3D Sphere Stage | Videos + 18+ Review */}
      <section className={styles.board}>
        {/* Left Column: Photos */}
        <div className={styles.col}>
          <div className={styles.colH}>
            <span>Photos</span>
            <em>{photoSortedCount.toLocaleString()}</em>
          </div>
          <div className={styles.cards}>{photoCats.map((cat) => renderCategoryCard(cat))}</div>
        </div>

        {/* Center Stage */}
        <div className={styles.stage}>
          <div
            ref={sphereHostRef}
            className={`${styles.sphereHost} ${
              isDone ? styles.sphereHidden : !isSorting && files.length > 0 ? styles.sphereQuiet : ''
            }`}
          >
            {!isDone &&
              sphereSamples.map((item, idx) => (
                <div
                  key={item.path}
                  ref={(el) => {
                    dotElsRef.current[idx] = el;
                  }}
                  className={styles.sphereDot}
                >
                  <img
                    src={`/api/image?path=${encodeURIComponent(item.path)}&thumbnail=true`}
                    alt=""
                    decoding="async"
                    loading="lazy"
                    onError={(e) => {
                      const imgEl = e.currentTarget;
                      if (!imgEl.dataset.fallbackTried && sphereSamples.length > 1) {
                        imgEl.dataset.fallbackTried = '1';
                        const altItem = sphereSamples[(idx + 17) % sphereSamples.length];
                        imgEl.src = `/api/image?path=${encodeURIComponent(altItem.path)}&thumbnail=true`;
                      } else {
                        imgEl.style.display = 'none';
                      }
                    }}
                  />
                </div>
              ))}
          </div>

          {isSorting ? (
            <div className={styles.panelRunningSlot}>
              <div className={styles.runCard}>
                <div className={styles.runHead}>
                  <b>{sortProgress.currentFile || 'Classifying…'}</b>
                  <span className={styles.num}>
                    {sortProgress.processed.toLocaleString()} /{' '}
                    {Math.max(1, sortProgress.total).toLocaleString()} · {formatElapsed(elapsedSec)}
                    {sortProgress.processed > 0 ? ` · ${etaLabel}` : ''}
                  </span>
                </div>
                <div className={styles.runBar}>
                  <i style={{ width: `${progressPct}%` }} />
                </div>
                <div className={styles.runSub}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sortProgress.lastReason ||
                      (cloudSortEnabled
                        ? `Sorting 30-up contact sheets via ${cloudProvider === 'gemini' ? 'Google AI' : 'Claude'}…`
                        : 'Running local MobileCLIP2 visual classifier…')}
                  </span>
                  {activeCatDef && (
                    <span className={styles.runTag}>
                      {activeCatDef.emoji} {activeCatDef.label}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.panelOverlay}>
              {isDone ? (
                <div className={styles.doneCenter}>
                  <div className={styles.doneCheck}>
                    <Check size={22} strokeWidth={2.8} />
                  </div>
                  <div className={styles.doneBig}>{classifiedCount.toLocaleString()} sorted</div>
                  <div className={styles.doneSub}>
                    into <b>{activeCategoryCount} {activeCategoryCount === 1 ? 'folder' : 'folders'}</b> with Prism
                  </div>
                  <div className={styles.doneChips}>
                    <span className={styles.mxCount}>
                      {photoSortedCount.toLocaleString()} photos · {videoSortedCount.toLocaleString()} videos
                    </span>
                  </div>
                </div>
              ) : (
                <div className={styles.setupCard}>
                  <div className={`${styles.qStep} ${files.length > 0 ? styles.qDone : ''}`}>
                    <span className={styles.qNum}>
                      {files.length > 0 ? <Check size={13} strokeWidth={2.6} /> : '1'}
                    </span>
                    <div>
                      {files.length > 0 ? (
                        <>
                          <h3>Your folder</h3>
                          <div className={styles.qPicked}>
                            <Folder size={14} />
                            <span>{folderName || 'Scanned library'}</span>
                          </div>
                          <p className={styles.qMeta}>
                            {totalPhotoCount.toLocaleString()} photos · {totalVideoCount.toLocaleString()} videos
                          </p>
                        </>
                      ) : (
                        <>
                          <h2>Choose your photos</h2>
                          <p>
                            Pick any directory on disk. Files stay untouched until you organize folders.
                          </p>
                        </>
                      )}
                    </div>
                    {onChooseFolder && (
                      <button type="button" className={styles.mxLinkish} onClick={onChooseFolder}>
                        {files.length > 0 ? 'Change' : 'Choose'}
                      </button>
                    )}
                  </div>

                  <div className={styles.qStep}>
                    <span className={styles.qNum}>2</span>
                    <div style={{ gridColumn: '2 / -1' }}>
                      <h2>Sort with Prism</h2>
                      <p>
                        {cloudSortEnabled
                          ? cloudProvider === 'claude'
                            ? 'Uses Claude Code CLI on 30-up contact sheets — just like Photo Sorter.'
                            : 'Uses free Google AI (Gemini Flash) on 30-up contact sheets.'
                          : 'Local MobileCLIP2 + OCR classification across photos, videos, and 18+ review.'}
                      </p>

                      <div className={styles.engineSetupBox}>
                        <div className={styles.engineSetupRow}>
                          <div className={styles.engineSetupMeta}>
                            <span className={styles.engineSetupTitle}>
                              {cloudSortEnabled
                                ? cloudProvider === 'claude'
                                  ? 'Claude Vision (Contact Sheets)'
                                  : 'Google AI (Gemini Flash)'
                                : 'Offline MobileCLIP'}
                            </span>
                            <span className={styles.engineSetupSub}>
                              {cloudSortEnabled
                                ? cloudProvider === 'claude'
                                  ? claudeAvailable
                                    ? 'Claude CLI ready · uses your Claude plan'
                                    : 'Claude CLI not found · switch to Google AI or MobileCLIP'
                                  : geminiConfigured || geminiApiKey.trim()
                                  ? 'Gemini Flash free tier ready'
                                  : 'Paste a free Google AI Studio key below'
                                : 'On-device neural sort · private & zero API usage'}
                            </span>
                          </div>
                          <SquishSwitch
                            checked={cloudSortEnabled}
                            onChange={(next) => onToggleCloudSort?.(next)}
                            ariaLabel="Use Claude or Google AI for sorting"
                            trackColor="#27272a"
                            trackOnColor="#f5f5f5"
                            width={52}
                            height={26}
                            radius={13}
                            speed={50}
                            stretch={36}
                            hoverScale={1.035}
                            colorDuration={320}
                          />
                        </div>

                        {cloudSortEnabled && onCloudProviderChange && (
                          <div className={styles.providerSeg} style={{ alignSelf: 'flex-start' }}>
                            <button
                              type="button"
                              className={`${styles.providerBtn} ${cloudProvider === 'claude' ? styles.providerBtnOn : ''}`}
                              onClick={() => onCloudProviderChange('claude')}
                            >
                              Claude CLI
                            </button>
                            <button
                              type="button"
                              className={`${styles.providerBtn} ${cloudProvider === 'gemini' ? styles.providerBtnOn : ''}`}
                              onClick={() => onCloudProviderChange('gemini')}
                            >
                              Free Google AI
                            </button>
                          </div>
                        )}

                        {cloudSortEnabled && cloudProvider === 'gemini' && !geminiConfigured && onGeminiApiKeyChange && (
                          <div className={styles.keyInputRow}>
                            <input
                              type="password"
                              className={styles.keyInput}
                              placeholder="Paste free GEMINI_API_KEY (AIza...)"
                              value={geminiApiKey}
                              onChange={(e) => onGeminiApiKeyChange(e.target.value)}
                              aria-label="Google AI Studio Gemini API Key"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className={styles.qActs}>
                    {files.length > 0 ? (
                      <button
                        type="button"
                        className={`${styles.mxBtn} ${styles.mxBtnSolid} ${styles.mxBtnBig}`}
                        onClick={() => onStartSort(false)}
                      >
                        <Play size={14} fill="currentColor" />
                        Start sorting
                      </button>
                    ) : (
                      onChooseFolder && (
                        <button
                          type="button"
                          className={`${styles.mxBtn} ${styles.mxBtnSolid} ${styles.mxBtnBig}`}
                          onClick={onChooseFolder}
                        >
                          <Folder size={14} />
                          Choose a folder
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Column: Videos + Dedicated 18+ & Review Segment */}
        <div className={styles.col}>
          <div className={styles.colH}>
            <span>Videos</span>
            <em>{videoSortedCount.toLocaleString()}</em>
          </div>
          <div className={styles.cards}>{videoCats.map((cat) => renderCategoryCard(cat))}</div>

          <div className={`${styles.colH} ${styles.colDivider}`}>
            <span>18+ &amp; Review</span>
            <em>{reviewCats.reduce((acc, c) => acc + buckets[c.key].length, 0).toLocaleString()}</em>
          </div>
          <div className={styles.cards}>
            {reviewCats.map((cat) => renderCategoryCard(cat, cat.key === 'private_18' || cat.key === 'dupes'))}
          </div>
        </div>
      </section>

      <div ref={flyLayerRef} className={styles.flyLayer} aria-hidden="true" />
    </div>
  );
}
