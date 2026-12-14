"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { FileInfo } from '../lib/imageMeta';
import { FolderTreePicker } from '../components/base/tree-view/tree-view';
import {
  BatchRenamePopup,
  BatchTagPopup,
  BatchUntagPopup,
  FilterPopup,
  OrganizeFoldersPopup,
  SearchPopup,
} from '../components/base/tree-view/library-popups';
import CircularStage from '../components/CircularStage';
import Prism from '../components/Prism';
import PrismHero from '../components/PrismHero';
import SortBoard, { type SortArrivalEvent, type SortDupesStats } from '../components/SortBoard';
import CategoryModal from '../components/CategoryModal';
import SortSelectionDock from '../components/SortSelectionDock';
import GooeyNav, { type GooeyNavItem } from '../components/reactbits/GooeyNav';
import {
  CommandMenu,
  type CommandMenuAction,
} from '../components/ui/command-menu';
import { SoundToggle, setSoundMuted, useSoundMuted } from '../components/ui/sound';
import {
  SORT_CATEGORY_MAP,
  type SortCategoryKey,
  inferFallbackSortCategory,
} from '../lib/sortCategories';
import {
  type FilterChip,
  type FilterField,
} from '../components/arc/filter-toolbar/filter-toolbar';
import styles from './page.module.css';

const IMAGE_EXTS = [
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico', 'cur', 'icns',
  'tif', 'tiff', 'psd', 'raw', 'dng', 'cr2', 'cr3', 'crw', 'nef', 'nefx', 'nrw',
  'arw', 'orf', 'rw2', 'rwl', 'raf', 'pef', 'srw', 'erf', '3fr', 'fff', 'dcr',
  'mrw', 'mos', 'iiq', 'heif', 'heic', 'hif', 'jp2', 'jpx', 'apng', 'svg', 'jxl',
  'tga', 'exr', 'sgi', 'pict', 'pct',
];
const VIDEO_EXTS = ['mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts'];

export default function Home() {
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isTrashing, setIsTrashing] = useState(false);
  const [isTagging, setIsTagging] = useState(false);
  const [permanentDelete, setPermanentDelete] = useState(false);
  const [sessionFreedBytes, setSessionFreedBytes] = useState(0);
  const [isBrowserOpen, setIsBrowserOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const soundMuted = useSoundMuted();
  const [error, setError] = useState('');

  const isScanningRef = useRef(false);
  const filesRef = useRef<FileInfo[]>([]);
  const fileMapRef = useRef<Map<string, FileInfo>>(new Map());
  const pendingScanFilesRef = useRef<FileInfo[]>([]);
  const pendingUpdatesRef = useRef<Map<string, Partial<FileInfo>>>(new Map());
  const enrichAbortRef = useRef<AbortController | null>(null);
  useEffect(() => { isScanningRef.current = isScanning; }, [isScanning]);
  useEffect(() => { filesRef.current = files; }, [files]);

  const syncFilesFromMap = () => {
    setFiles(Array.from(fileMapRef.current.values()));
  };

  const queueFileUpdate = (filePath: string, patch: Partial<FileInfo>) => {
    const existing = pendingUpdatesRef.current.get(filePath);
    pendingUpdatesRef.current.set(filePath, existing ? { ...existing, ...patch } : patch);
  };

  const flushPendingUpdates = () => {
    if (pendingUpdatesRef.current.size === 0) return;
    let changed = false;
    for (const [p, patch] of pendingUpdatesRef.current.entries()) {
      const cur = fileMapRef.current.get(p);
      if (cur) {
        fileMapRef.current.set(p, { ...cur, ...patch });
        changed = true;
      }
    }
    pendingUpdatesRef.current.clear();
    if (changed) syncFilesFromMap();
  };
  
  // Progress State
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    percent: number;
    startedAt?: number;
    endedAt?: number | null;
    etaSeconds?: number | null;
  } | null>(null);
  const [scanStatus, setScanStatus] = useState<string>('');
  const [abortController, setAbortController] = useState<AbortController | null>(null);

  const [trashProgress, setTrashProgress] = useState<{
    current: number;
    total: number;
    trashed: number;
    unlocked: number;
    skipped: number;
    freedBytes: number;
    path: string;
    startedAt?: number;
    endedAt?: number | null;
    etaSeconds?: number | null;
  } | null>(null);
  const [trashStatus, setTrashStatus] = useState<string>('');
  const trashAbortRef = useRef<AbortController | null>(null);

  const [isJunkDetecting, setIsJunkDetecting] = useState(false);
  const [junkProgress, setJunkProgress] = useState<{
    current: number;
    total: number;
    path: string;
    junk?: number;
    nudity?: number;
    kept?: number;
    batch?: number;
    totalBatches?: number;
    startedAt?: number;
    endedAt?: number | null;
    etaSeconds?: number | null;
  } | null>(null);
  const [junkStatus, setJunkStatus] = useState<string>('');
  const [rescanActive, setRescanActive] = useState(false);

  // Visual Sort & Atomic Selection State
  const [activePage, setActivePage] = useState<'home' | 'library' | 'sort'>('home');
  const [hasEnteredWorkspace, setHasEnteredWorkspace] = useState(false);

  // Cloud AI Engine Toggle (OFF = local MobileCLIP2; ON = Claude CLI or Free Google AI)
  const [cloudSortEnabled, setCloudSortEnabled] = useState(false);
  const [cloudProvider, setCloudProvider] = useState<'claude' | 'gemini'>('claude');
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [cloudCaps, setCloudCaps] = useState<{ claudeAvailable: boolean; geminiConfigured: boolean }>({
    claudeAvailable: true,
    geminiConfigured: false,
  });

  useEffect(() => {
    try {
      const savedProvider = window.localStorage.getItem('prism_cloud_provider');
      if (savedProvider === 'claude' || savedProvider === 'gemini') {
        setCloudProvider(savedProvider);
      }
      const savedKey = window.localStorage.getItem('prism_gemini_api_key');
      if (savedKey) setGeminiApiKey(savedKey);
    } catch {
      // Ignore storage access errors
    }

    fetch('/api/cloud-sort')
      .then((r) => (r.ok ? r.json() : null))
      .then((caps: { claudeAvailable?: boolean; geminiConfigured?: boolean } | null) => {
        if (!caps) return;
        const cAvail = Boolean(caps.claudeAvailable);
        const gConf = Boolean(caps.geminiConfigured);
        setCloudCaps({ claudeAvailable: cAvail, geminiConfigured: gConf });
        if (!cAvail && gConf) {
          setCloudProvider('gemini');
        }
      })
      .catch(() => {
        // Ignore capability probe failures
      });
  }, []);

  const handleCloudProviderChange = useCallback((next: 'claude' | 'gemini') => {
    setCloudProvider(next);
    try {
      window.localStorage.setItem('prism_cloud_provider', next);
    } catch {
      // Ignore
    }
  }, []);

  const handleGeminiApiKeyChange = useCallback((next: string) => {
    setGeminiApiKey(next);
    try {
      window.localStorage.setItem('prism_gemini_api_key', next);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    if (activePage !== 'home') {
      setHasEnteredWorkspace(true);
    }
  }, [activePage]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openCategoryKey, setOpenCategoryKey] = useState<SortCategoryKey | null>(null);
  const [latestSortArrival, setLatestSortArrival] = useState<SortArrivalEvent | null>(null);
  const [latestSortArrivals, setLatestSortArrivals] = useState<SortArrivalEvent[]>([]);
  const sortArrivalBufferRef = useRef<SortArrivalEvent[]>([]);
  const sortArrivalSeqRef = useRef(0);
  const [sortMetaLive, setSortMetaLive] = useState<{
    currentFile: string;
    lastCategory?: SortCategoryKey;
    lastReason?: string;
  }>({ currentFile: '' });
  const [dupesStats, setDupesStats] = useState<SortDupesStats>({
    duplicateCount: 0,
    groupCount: 0,
    reclaimableBytes: 0,
    dupePaths: [],
  });
  const [isCheckingDupes, setIsCheckingDupes] = useState(false);
  const dupesAbortRef = useRef<AbortController | null>(null);

  const runDupesCheck = useCallback(async (fileList: Array<{ path: string; size?: number }>) => {
    dupesAbortRef.current?.abort();
    if (fileList.length === 0) {
      setDupesStats({ duplicateCount: 0, groupCount: 0, reclaimableBytes: 0, dupePaths: [] });
      setIsCheckingDupes(false);
      return;
    }
    const controller = new AbortController();
    dupesAbortRef.current = controller;
    setIsCheckingDupes(true);
    try {
      const res = await fetch('/api/dupes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: fileList.map((f) => ({ path: f.path, size: f.size ?? 0 })),
        }),
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<SortDupesStats>;
      if (controller.signal.aborted) return;
      setDupesStats({
        duplicateCount: Number(data.duplicateCount ?? 0),
        groupCount: Number(data.groupCount ?? 0),
        reclaimableBytes: Number(data.reclaimableBytes ?? 0),
        dupePaths: Array.isArray(data.dupePaths) ? data.dupePaths : [],
      });
    } catch (err: unknown) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error('Dupes check error:', err);
      }
    } finally {
      if (dupesAbortRef.current === controller) {
        dupesAbortRef.current = null;
        setIsCheckingDupes(false);
      }
    }
  }, []);

  // Category Folder Organize Modal State
  const [isCatOrganizeOpen, setIsCatOrganizeOpen] = useState(false);
  const [catOrgDest, setCatOrgDest] = useState('');
  const [catOrgMode, setCatOrgMode] = useState<'copy' | 'move'>('copy');
  const [isCatOrganizing, setIsCatOrganizing] = useState(false);
  const [catOrgProgress, setCatOrgProgress] = useState<{
    processed: number;
    total: number;
    success: number;
    failed: number;
  } | null>(null);
  const [catOrgDryRunLogs, setCatOrgDryRunLogs] = useState<
    Array<{ action: string; source: string; dest: string; folderName: string }> | null
  >(null);
  const [catOrgBrowseOpen, setCatOrgBrowseOpen] = useState(false);

  const [tagProgress, setTagProgress] = useState<{
    mode: 'tag' | 'untag';
    current: number;
    total: number;
    taggedCount: number;
    errorCount: number;
    path: string;
    startedAt: number;
    etaSeconds?: number | null;
  } | null>(null);
  const [tagStatus, setTagStatus] = useState<string>('');
  const tagAbortRef = useRef<AbortController | null>(null);

  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isScanning && !isTrashing && !isJunkDetecting && !tagProgress) return;
    const id = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(id);
  }, [isScanning, isTrashing, isJunkDetecting, tagProgress]);

  const computeEtaSeconds = (startedAtMs: number, current: number, total: number): number | null => {
    if (total <= 0) return null;
    const remaining = Math.max(0, total - current);
    if (remaining === 0) return 0;
    if (current < 5) return null;
    const elapsedSec = Math.max(0.5, (Date.now() - startedAtMs) / 1000);
    const rate = current / elapsedSec;
    return rate > 0 ? Math.round(remaining / rate) : null;
  };

  const formatEta = (sec: number | null | undefined) => {
    if (sec === null || sec === undefined) return 'Calculating ETA...';
    if (sec <= 0) return 'Wrapping up...';
    if (sec < 60) return `~${sec}s left`;
    if (sec < 3600) return `~${Math.floor(sec / 60)}m ${sec % 60}s left`;
    return `~${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m left`;
  };

  const formatBytesShort = (bytes: number) => {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
  };

  const formatElapsed = (startedAtMs?: number | null, endedAtMs?: number | null) => {
    if (!startedAtMs) return '';
    const end = endedAtMs || nowTick;
    const totalSec = Math.max(0, Math.floor((end - startedAtMs) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
    if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
    return `${secs}s`;
  };

  const renderMinimalProgressPill = (opts: {
    title: string;
    current: number;
    total: number;
    percentOverride?: number;
    startedAt?: number;
    endedAt?: number | null;
    etaSeconds?: number | null;
    statusText: string;
    accentColor?: string;
    stopLabel?: string;
    onStop?: () => void;
  }) => {
    const pct = opts.percentOverride !== undefined
      ? Math.min(100, Math.max(0, opts.percentOverride))
      : Math.min(100, Math.round((opts.current / Math.max(1, opts.total)) * 100));
    const countLabel = opts.total > 0
      ? `${opts.current.toLocaleString()}/${opts.total.toLocaleString()}`
      : `${opts.current.toLocaleString()}`;

    return (
      <div
        style={{
          position: 'relative',
          overflow: 'hidden',
          padding: '9px 12px 11px',
          borderRadius: '14px',
          background: 'rgba(19, 19, 24, 0.94)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5)',
          display: 'flex',
          flexDirection: 'column',
          gap: '3px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '12px' }}>
          <span style={{ fontWeight: 600, color: '#e8e8ee', whiteSpace: 'nowrap' }}>
            {opts.title} · <span style={{ color: '#94a7c4', fontVariantNumeric: 'tabular-nums' }}>{countLabel}</span>
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            {opts.etaSeconds !== undefined && opts.etaSeconds !== null && (
              <span style={{ fontSize: '11px', color: '#8f8f9b', fontVariantNumeric: 'tabular-nums' }}>
                {formatEta(opts.etaSeconds)}
              </span>
            )}
            {opts.onStop && (
              <button
                type="button"
                onClick={opts.onStop}
                style={{
                  padding: '2px 8px',
                  borderRadius: '999px',
                  border: '1px solid rgba(255, 255, 255, 0.16)',
                  background: 'rgba(255, 255, 255, 0.06)',
                  color: '#e8e8ee',
                  fontSize: '11px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                {opts.stopLabel || 'Stop'}
              </button>
            )}
          </div>
        </div>
        <div style={{ fontSize: '11px', color: '#8f8f9b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {opts.statusText}
        </div>
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '2px', background: 'rgba(255, 255, 255, 0.08)' }}>
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              background: opts.accentColor || '#94a7c4',
              transition: 'width 0.25s ease-out',
            }}
          />
        </div>
      </div>
    );
  };

  // Organization & Move/Copy State
  const [transferPaths, setTransferPaths] = useState<string[] | null>(null);
  const [transferMode, setTransferMode] = useState<'move' | 'copy'>('move');
  
  // Tagging State
  const [tagPaths, setTagPaths] = useState<string[] | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [untagPaths, setUntagPaths] = useState<string[] | null>(null);
  const [untagClearSort, setUntagClearSort] = useState(false);
  const [untagInput, setUntagInput] = useState('');
  
  // Renaming State
  const [renamePaths, setRenamePaths] = useState<string[] | null>(null);
  const [renameBase, setRenameBase] = useState('');
  const [renameAddDate, setRenameAddDate] = useState(true);
  const [renameCapitalize, setRenameCapitalize] = useState(true);
  
  // Advanced Filter States
  const [showFilters, setShowFilters] = useState(false);
  const [types, setTypes] = useState('all');
  const [extensions, setExtensions] = useState<Set<string>>(new Set());
  
  const [minSize, setMinSize] = useState('');
  const [minSizeUnit, setMinSizeUnit] = useState('KB');
  const [maxSize, setMaxSize] = useState('');
  const [maxSizeUnit, setMaxSizeUnit] = useState('MB');
  
  const [namePattern, setNamePattern] = useState('');
  const [sortOrder, setSortOrder] = useState('none');
  const [untaggedOnly, setUntaggedOnly] = useState(false);
  const [qualityFilter, setQualityFilter] = useState('all');

  // Live Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [sortedFiles, setSortedFiles] = useState<FileInfo[]>([]);
  const workerRef = useRef<Worker | null>(null);
  const junkAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    workerRef.current = new Worker(new URL('./workers/filter.worker.ts', import.meta.url));
    workerRef.current.onmessage = (e) => {
      setSortedFiles(e.data.sortedFiles);
    };
    return () => {
      workerRef.current?.terminate();
    };
  }, []);

  useEffect(() => {
    if (!workerRef.current) return;
    const mult = (unit: string) => (unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : 1024);
    const minVal = parseFloat(minSize);
    const maxVal = parseFloat(maxSize);
    const minSizeBytes = !isNaN(minVal) && minVal > 0 ? Math.round(minVal * mult(minSizeUnit)) : 0;
    const maxSizeBytes = !isNaN(maxVal) && maxVal > 0 ? Math.round(maxVal * mult(maxSizeUnit)) : 0;
    workerRef.current.postMessage({
      files,
      searchQuery,
      sortOrder,
      untaggedOnly,
      qualityFilter,
      types,
      extensions: Array.from(extensions),
      minSizeBytes,
      maxSizeBytes,
    });
  }, [files, searchQuery, sortOrder, untaggedOnly, qualityFilter, types, extensions, minSize, minSizeUnit, maxSize, maxSizeUnit]);

  const clearFilters = () => {
    setTypes('all');
    setExtensions(new Set());
    setMinSize('');
    setMaxSize('');
    setNamePattern('');
    setSortOrder('none');
    setUntaggedOnly(false);
    setQualityFilter('all');
  };

  const toggleExtension = (ext: string) => {
    setExtensions(prev => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const runBackgroundEnrich = async (pathsToEnrich: string[]) => {
    if (pathsToEnrich.length === 0) return;
    enrichAbortRef.current?.abort();
    const controller = new AbortController();
    enrichAbortRef.current = controller;

    const flushTimer = setInterval(flushPendingUpdates, 400);
    const CHUNK = 500;
    try {
      for (let i = 0; i < pathsToEnrich.length; i += CHUNK) {
        if (controller.signal.aborted) break;
        const slice = pathsToEnrich.slice(i, i + CHUNK);
        const res = await fetch('/api/scan/enrich', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths: slice }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) continue;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            try {
              const evt = JSON.parse(line.slice(6));
              if (evt.type === 'batch' && Array.isArray(evt.items)) {
                for (const item of evt.items as FileInfo[]) {
                  queueFileUpdate(item.path, item);
                }
              }
            } catch {}
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Background enrich error:', err);
      }
    } finally {
      clearInterval(flushTimer);
      flushPendingUpdates();
      if (enrichAbortRef.current === controller) {
        enrichAbortRef.current = null;
      }
    }
  };

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setIsBrowserOpen(true);
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === '/' && filesRef.current.length > 0 && !openCategoryKey) {
        e.preventDefault();
        setIsSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [openCategoryKey]);

  const handleScan = async (e?: React.FormEvent, folderOverride?: string) => {
    if (e) e.preventDefault();
    const targetFolder = (folderOverride ?? folder).trim();
    if (!targetFolder) return;

    enrichAbortRef.current?.abort();
    const scanStartedAt = Date.now();
    isScanningRef.current = true;
    pendingScanFilesRef.current = [];
    pendingUpdatesRef.current.clear();
    fileMapRef.current.clear();
    setSelected(new Set());
    setOpenCategoryKey(null);
    setIsScanning(true);
    setError('');
    setScanProgress({ current: 0, total: 0, percent: 0, startedAt: scanStartedAt, endedAt: null, etaSeconds: null });
    setScanStatus('Scanning folder...');
    setFiles([]);

    const flushPendingScanFiles = () => {
      if (pendingScanFilesRef.current.length === 0) return;
      const chunk = pendingScanFilesRef.current;
      pendingScanFilesRef.current = [];
      for (const item of chunk) {
        fileMapRef.current.set(item.path, item);
      }
      syncFilesFromMap();
    };
    const flushTimer = setInterval(flushPendingScanFiles, 350);
    
    try {
      const getMultiplier = (unit: string) => {
        if (unit === 'GB') return 1024 * 1024 * 1024;
        if (unit === 'MB') return 1024 * 1024;
        return 1024; // KB
      };

      const minBytes = minSize ? parseFloat(minSize) * getMultiplier(minSizeUnit) : 0;
      const maxBytes = maxSize ? parseFloat(maxSize) * getMultiplier(maxSizeUnit) : 1099511627776;

      const query = new URLSearchParams({
        folder: targetFolder,
        types,
        minSize: minBytes.toString(),
        maxSize: maxBytes.toString(),
        namePattern,
        extensions: Array.from(extensions).join(',')
      });
      
      const controller = new AbortController();
      setAbortController(controller);

      const res = await fetch(`/api/scan?${query.toString()}`, { signal: controller.signal });
      
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to scan folder');
      }
      
      if (!res.body) throw new Error('ReadableStream not supported');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let scanExtractStartedAt = scanStartedAt;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        
        buffer += decoder.decode(value, { stream: true });
        
        // Process SSE lines
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || ''; // Keep the incomplete line in the buffer
        
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6);
            try {
              const data = JSON.parse(dataStr);
              if (data.type === 'status') {
                setScanStatus(data.message);
                if (typeof data.totalFiles === 'number') {
                  scanExtractStartedAt = Date.now();
                  setScanProgress(prev => ({
                    current: 0,
                    total: data.totalFiles,
                    percent: 0,
                    startedAt: prev?.startedAt || scanStartedAt,
                    endedAt: null,
                    etaSeconds: null,
                  }));
                }
              } else if (data.type === 'progress') {
                const processed = Number(data.processed || 0);
                const totalFiles = Number(data.totalFiles || 0);
                const cacheHits = Number(data.cacheHits || 0);
                const percent = data.percent !== undefined
                  ? Number(data.percent)
                  : totalFiles > 0
                    ? Math.floor((processed / totalFiles) * 100)
                    : 15;
                const etaSeconds = totalFiles > 0 ? computeEtaSeconds(scanExtractStartedAt, processed, totalFiles) : null;
                setScanProgress(prev => ({
                  current: processed,
                  total: totalFiles,
                  percent,
                  startedAt: prev?.startedAt || scanStartedAt,
                  endedAt: null,
                  etaSeconds,
                }));
                const cacheNote = cacheHits > 0 ? ` (${cacheHits.toLocaleString()} cached)` : '';
                setScanStatus(
                  totalFiles > 0
                    ? `Scanning ${processed.toLocaleString()} of ${totalFiles.toLocaleString()} files${cacheNote} • ${formatEta(etaSeconds)}`
                    : `Found ${processed.toLocaleString()} files${cacheNote}...`
                );
              } else if (data.type === 'batch') {
                pendingScanFilesRef.current.push(...data.files);
              } else if (data.type === 'done') {
                flushPendingScanFiles();
                const doneAt = Date.now();
                const totalFound = Number(data.totalFiles ?? fileMapRef.current.size);
                setScanProgress({
                  current: totalFound,
                  total: totalFound,
                  percent: 100,
                  startedAt: scanStartedAt,
                  endedAt: doneAt,
                  etaSeconds: 0,
                });
                setScanStatus(`Scan complete in ${formatElapsed(scanStartedAt, doneAt)}!`);

                const currentList = Array.from(fileMapRef.current.values());
                const toEnrich: string[] = [];
                for (const item of currentList) {
                  if (item.enriched === false && item.size > 0) {
                    toEnrich.push(item.path);
                  }
                }
                if (toEnrich.length > 0 && !controller.signal.aborted) {
                  void runBackgroundEnrich(toEnrich);
                }
                if (!controller.signal.aborted) {
                  void runDupesCheck(currentList);
                }
              } else if (data.type === 'error') {
                throw new Error(data.message);
              }
            } catch (err) {
              console.error('Parse error', err);
            }
          }
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError' || err.message.includes('aborted')) {
        setScanStatus('Scan stopped early.');
      } else {
        setError(err.message);
      }
    } finally {
      clearInterval(flushTimer);
      flushPendingScanFiles();
      isScanningRef.current = false;
      setIsScanning(false);
      setAbortController(null);
      setTimeout(() => {
        setScanProgress(null);
        setScanStatus('');
      }, 1500);
    }
  };

  const handleTrash = async (paths: string[]) => {
    if (paths.length === 0) return;
    if (permanentDelete) {
      const ok = window.confirm(
        `PERMANENT DELETE is ON.\n\nPermanently delete ${paths.length.toLocaleString()} file(s) from disk? This bypasses Trash/Recycle Bin and cannot be undone.`
      );
      if (!ok) return;
    }

    const controller = new AbortController();
    trashAbortRef.current = controller;
    const trashStartedAt = Date.now();

    setIsTrashing(true);
    setTrashStatus(
      permanentDelete
        ? `Permanently deleting ${paths.length.toLocaleString()} files...`
        : `Moving ${paths.length.toLocaleString()} files to Trash...`
    );
    setTrashProgress({ current: 0, total: paths.length, trashed: 0, unlocked: 0, skipped: 0, freedBytes: 0, path: '', startedAt: trashStartedAt, endedAt: null, etaSeconds: null });

    let finalSummary: { trashedCount: number; unlockedCount: number; skippedCount: number; freedBytes: number; skipped: Array<{ path: string; error: string }> } | null = null;
    const trashedSoFar = new Set<string>();
    let freedSoFar = 0;

    try {
      const res = await fetch('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths, permanent: permanentDelete }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to delete files');
      }
      if (!res.body) throw new Error('ReadableStream not supported');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              if (data.type === 'status') {
                setTrashStatus(data.message);
              } else if (data.type === 'chunk') {
                const trashedChunk: string[] = Array.isArray(data.trashedPaths) ? data.trashedPaths : [];
                const chunkFreed = Number(data.freedBytes || 0);
                if (chunkFreed > 0) {
                  freedSoFar += chunkFreed;
                  setSessionFreedBytes(prev => prev + chunkFreed);
                }
                if (trashedChunk.length > 0) {
                  for (const p of trashedChunk) {
                    trashedSoFar.add(p);
                    fileMapRef.current.delete(p);
                    pendingUpdatesRef.current.delete(p);
                  }
                  setSelected((prev) => {
                    const next = new Set(prev);
                    for (const p of trashedChunk) next.delete(p);
                    return next;
                  });
                  syncFilesFromMap();
                }
              } else if (data.type === 'progress') {
                const current = Number(data.current || 0);
                const total = Number(data.total || paths.length);
                const etaSeconds = computeEtaSeconds(trashStartedAt, current, total);
                const curFreed = Number(data.freedBytes || freedSoFar);
                setTrashProgress(prev => ({
                  current,
                  total,
                  trashed: Number(data.trashed || 0),
                  unlocked: Number(data.unlocked || 0),
                  skipped: Number(data.skipped || 0),
                  freedBytes: curFreed,
                  path: data.path || '',
                  startedAt: prev?.startedAt || trashStartedAt,
                  endedAt: null,
                  etaSeconds,
                }));
                setTrashStatus(
                  `${permanentDelete ? 'Deleting' : 'Moving to Trash'}: ${current.toLocaleString()}/${total.toLocaleString()} (${formatBytesShort(curFreed)} freed) • ${formatEta(etaSeconds)}`
                );
              } else if (data.type === 'done') {
                const doneAt = Date.now();
                const doneFreed = Number(data.freedBytes || freedSoFar);
                setTrashProgress(prev => prev ? { ...prev, freedBytes: doneFreed, endedAt: doneAt, etaSeconds: 0 } : null);
                finalSummary = {
                  trashedCount: Number(data.trashedCount || 0),
                  unlockedCount: Number(data.unlockedCount || 0),
                  skippedCount: Number(data.skippedCount || 0),
                  freedBytes: doneFreed,
                  skipped: Array.isArray(data.skipped) ? data.skipped : [],
                };
              } else if (data.type === 'error') {
                throw new Error(data.message);
              }
            } catch (e: any) {
              if (e?.message && !e.message.includes('JSON')) throw e;
              console.error('Error parsing trash SSE:', e);
            }
          }
        }
      }

      if (finalSummary) {
        const freedLabel = formatBytesShort(finalSummary.freedBytes);
        const actionVerb = permanentDelete ? 'Permanently deleted' : 'Moved to Trash';
        if (finalSummary.skippedCount > 0) {
          const previewList = finalSummary.skipped
            .slice(0, 5)
            .map(s => `• ${s.path.split('/').pop()}: ${s.error}`)
            .join('\n');
          const extra = finalSummary.skippedCount > 5 ? `\n...and ${finalSummary.skippedCount - 5} more.` : '';
          const unlockedNote = finalSummary.unlockedCount > 0 ? ` (${finalSummary.unlockedCount} auto-unlocked)` : '';
          alert(
            `${actionVerb} ${finalSummary.trashedCount} files (${freedLabel} freed)${unlockedNote}.\n\n` +
            `Skipped ${finalSummary.skippedCount} locked/un-deletable file(s):\n${previewList}${extra}`
          );
        } else {
          const unlockedNote = finalSummary.unlockedCount > 0 ? ` (${finalSummary.unlockedCount} auto-unlocked)` : '';
          alert(`${actionVerb} ${finalSummary.trashedCount} files — freed ${freedLabel}${unlockedNote}.`);
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        alert(`Stopped deletion early. ${permanentDelete ? 'Deleted' : 'Moved'} ${trashedSoFar.size} files (${formatBytesShort(freedSoFar)} freed).`);
      } else {
        alert(`Error deleting files: ${err.message}`);
      }
    } finally {
      trashAbortRef.current = null;
      setIsTrashing(false);
      setTimeout(() => {
        setTrashProgress(null);
        setTrashStatus('');
      }, 1500);
      if (trashedSoFar.size > 0) {
        void runDupesCheck(Array.from(fileMapRef.current.values()));
      }
    }
  };

  const runBatchTagStream = async (
    paths: string[],
    tags: string[],
    mode: 'append' | 'remove',
    source: 'user' | 'batch'
  ) => {
    const startedAt = Date.now();
    const controller = new AbortController();
    tagAbortRef.current = controller;
    setIsTagging(true);
    setTagStatus(`${mode === 'remove' ? 'Untagging' : 'Tagging'} ${paths.length.toLocaleString()} files...`);
    setTagProgress({
      mode: mode === 'remove' ? 'untag' : 'tag',
      current: 0,
      total: paths.length,
      taggedCount: 0,
      errorCount: 0,
      path: '',
      startedAt,
      etaSeconds: null,
    });

    let finalTagged: string[] = [];
    try {
      const res = await fetch('/api/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths, tags, mode, source, stream: true }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to ${mode === 'remove' ? 'untag' : 'tag'} files`);
      }
      if (!res.body) throw new Error('ReadableStream not supported');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = JSON.parse(line.slice(6));
          if (data.type === 'status') {
            setTagStatus(data.message);
          } else if (data.type === 'progress') {
            const current = Number(data.current || 0);
            const total = Number(data.total || paths.length);
            const etaSeconds = computeEtaSeconds(startedAt, current, total);
            setTagProgress(prev => prev ? {
              ...prev,
              current,
              total,
              taggedCount: Number(data.taggedCount || 0),
              errorCount: Number(data.errorCount || 0),
              path: data.path || '',
              etaSeconds,
            } : null);
            setTagStatus(`${mode === 'remove' ? 'Untagging' : 'Tagging'} ${current}/${total} (${Math.round((current / Math.max(1, total)) * 100)}%) • ${formatEta(etaSeconds)}`);
          } else if (data.type === 'done') {
            finalTagged = Array.isArray(data.tagged) ? data.tagged : [];
          } else if (data.type === 'error') {
            throw new Error(data.message);
          }
        }
      }
      return { tagged: finalTagged, durationMs: Date.now() - startedAt };
    } finally {
      tagAbortRef.current = null;
      setIsTagging(false);
      setTimeout(() => {
        setTagProgress(null);
        setTagStatus('');
      }, 1500);
    }
  };

  const handleUntagSubmit = async () => {
    if (!untagPaths || untagPaths.length === 0) return;
    const tags = untagInput.split(',').map(t => t.trim()).filter(Boolean);
    if (tags.length === 0 && !untagClearSort) return;

    const targetPaths = [...untagPaths];
    const shouldClearSort = untagClearSort;
    const lowerRemove = new Set(tags.map(t => t.toLowerCase()));
    setUntagPaths(null);
    setUntagInput('');
    setUntagClearSort(false);
    try {
      let updatedCount = targetPaths.length;
      if (tags.length > 0) {
        const result = await runBatchTagStream(targetPaths, tags, 'remove', 'batch');
        updatedCount = result.tagged.length > 0 ? result.tagged.length : targetPaths.length;
      }
      const modifiedNow = Date.now();
      for (const p of targetPaths) {
        const cur = fileMapRef.current.get(p);
        if (cur) {
          const nextTags = tags.length > 0
            ? (cur.tags || []).filter(t => !lowerRemove.has(t.toLowerCase()))
            : cur.tags;
          fileMapRef.current.set(p, {
            ...cur,
            mtimeMs: modifiedNow,
            tags: nextTags,
            ...(shouldClearSort ? { sortCategory: undefined, aiCategory: undefined, aiReason: undefined, isJunk: false } : {}),
          });
        }
      }
      syncFilesFromMap();
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error(err);
        alert(err.message);
      }
    }
  };

  const handleTransferConfirm = async (destinationPath: string) => {
    if (!transferPaths || transferPaths.length === 0) return;
    
    const apiRoute = transferMode === 'move' ? '/api/move' : '/api/copy';
    
    try {
      const res = await fetch(apiRoute, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: transferPaths, destination: destinationPath })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Failed to ${transferMode} files`);
      
      if (transferMode === 'move') {
        // Only remove files from view if we moved them out of the current folder
        if (destinationPath !== folder) {
          for (const p of transferPaths) {
            fileMapRef.current.delete(p);
            pendingUpdatesRef.current.delete(p);
          }
          syncFilesFromMap();
        }
      }
      
      alert(`Successfully ${transferMode === 'move' ? 'moved' : 'copied'} ${transferPaths.length - (data.errors ? data.errors.length : 0)} files.`);
    } catch (err: any) {
      console.error(err);
      alert(err.message);
    } finally {
      setTransferPaths(null);
    }
  };

  const handleTagSubmit = async () => {
    if (!tagPaths || !tagInput.trim()) return;
    const targetPaths = [...tagPaths];
    const tags = tagInput.split(',').map(t => t.trim()).filter(Boolean);
    if (tags.length === 0) return;
    setTagPaths(null);
    setTagInput('');
    try {
      const result = await runBatchTagStream(targetPaths, tags, 'append', 'user');
      const taggedSet = new Set<string>(result.tagged);
      const modifiedNow = Date.now();
      for (const p of taggedSet) {
        const cur = fileMapRef.current.get(p);
        if (cur) {
          const merged = Array.from(new Set([...(cur.tags || []), ...tags]));
          fileMapRef.current.set(p, { ...cur, mtimeMs: modifiedNow, tags: merged });
        }
      }
      syncFilesFromMap();

      alert(`Successfully tagged ${taggedSet.size} files with: ${tags.join(', ')} in ${(result.durationMs / 1000).toFixed(1)}s`);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        alert(`Error tagging files: ${err.message}`);
      }
    }
  };

  const handleRenameSubmit = async () => {
    if (!renamePaths || !renameBase.trim()) return;
    try {
      const res = await fetch('/api/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: renamePaths, baseName: renameBase, addDate: renameAddDate, capitalize: renameCapitalize })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to rename files');
      
      // Update local state to reflect new paths
      const modifiedNow = Date.now();
      if (Array.isArray(data.renamed)) {
        for (const r of data.renamed as Array<{ old: string; new: string }>) {
          const cur = fileMapRef.current.get(r.old);
          if (cur) {
            fileMapRef.current.delete(r.old);
            fileMapRef.current.set(r.new, { ...cur, path: r.new, mtimeMs: modifiedNow });
          }
        }
        syncFilesFromMap();
      }
      
      setRenamePaths(null);
      setRenameBase('');
    } catch (err: any) {
      alert(`Error renaming files: ${err.message}`);
    }
  };

  const toggleAtomicPath = useCallback((path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const toggleCategorySelection = useCallback((paths: string[], selectAll: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const p of paths) {
        if (selectAll) next.add(p);
        else next.delete(p);
      }
      return next;
    });
  }, []);

  const dupePathSet = useMemo(() => new Set(dupesStats.dupePaths ?? []), [dupesStats.dupePaths]);

  const reassignFileCategory = useCallback((filePath: string, targetCategory: SortCategoryKey) => {
    const cur = fileMapRef.current.get(filePath);
    if (cur) {
      fileMapRef.current.set(filePath, { ...cur, sortCategory: targetCategory });
      syncFilesFromMap();
    }
    // If user manually moved a duplicate copy into a regular folder, remove it from dupePaths
    if (targetCategory !== 'dupes' && dupesStats.dupePaths?.includes(filePath)) {
      setDupesStats((prev) => ({
        ...prev,
        dupePaths: (prev.dupePaths ?? []).filter((p) => p !== filePath),
        duplicateCount: Math.max(0, prev.duplicateCount - 1),
      }));
    }
  }, [dupesStats.dupePaths]);

  const sortedFolderAssignments = useMemo(() => {
    const list = sortedFiles.length > 0 ? sortedFiles : files;
    const out: Array<{ path: string; folderName: string; categoryKey: SortCategoryKey }> = [];
    for (const file of list) {
      let key: SortCategoryKey | undefined;
      if (dupePathSet.has(file.path) && (file.sortCategory || file.aiCategory || file.isJunk)) {
        key = 'dupes';
      } else if (file.sortCategory && file.sortCategory in SORT_CATEGORY_MAP) {
        key = file.sortCategory as SortCategoryKey;
      } else if (file.isJunk || file.aiCategory) {
        key = inferFallbackSortCategory(file.path, file.tags, file.aiCategory, file.quality);
      }
      if (key && SORT_CATEGORY_MAP[key]) {
        out.push({
          path: file.path,
          folderName: SORT_CATEGORY_MAP[key].folderName,
          categoryKey: key,
        });
      }
    }
    return out;
  }, [sortedFiles, files, dupePathSet]);

  const sortedFolderBreakdown = useMemo(() => {
    const counts = new Map<string, { label: string; emoji: string; folderName: string; count: number }>();
    for (const item of sortedFolderAssignments) {
      const def = SORT_CATEGORY_MAP[item.categoryKey];
      const existing = counts.get(def.key);
      if (existing) existing.count += 1;
      else counts.set(def.key, { label: def.label, emoji: def.emoji, folderName: def.folderName, count: 1 });
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count);
  }, [sortedFolderAssignments]);

  const openCategoryFoldersModal = useCallback(() => {
    if (!catOrgDest && folder) {
      const clean = folder.replace(/\/+$/, '');
      setCatOrgDest(`${clean}_Sorted`);
    }
    setCatOrgDryRunLogs(null);
    setCatOrgProgress(null);
    setIsCatOrganizeOpen(true);
  }, [catOrgDest, folder]);

  const gooeyNavItems = useMemo<Array<GooeyNavItem & { keyId: string }>>(() => {
    if (activePage === 'sort') {
      return [
        { keyId: 'home', label: 'Home' },
        { keyId: 'library', label: 'Library' },
        { keyId: 'browse', label: 'Browse' },
        { keyId: 'organize', label: 'Organize' },
        { keyId: 'rescan', label: 'Rescan' },
      ];
    }
    return [
      { keyId: 'home', label: 'Home' },
      { keyId: 'library', label: 'Library' },
      { keyId: 'browse', label: 'Browse' },
      { keyId: 'search', label: 'Search' },
      { keyId: 'filters', label: 'Filters' },
      { keyId: 'organize', label: 'Organize' },
      { keyId: 'rescan', label: 'Rescan' },
    ];
  }, [activePage]);

  const filterFields = useMemo<FilterField[]>(() => {
    const fields: FilterField[] = [
      {
        id: 'type',
        label: 'Media Type',
        options: [
          { value: 'images', label: 'Images Only' },
          { value: 'videos', label: 'Videos Only' },
        ],
      },
      {
        id: 'quality',
        label: 'Image Quality',
        options: ['Excellent', 'Good', 'Fair', 'Poor', 'Very Poor'],
      },
      {
        id: 'tags',
        label: 'Tag Status',
        options: [{ value: 'untagged', label: 'Untagged Only' }],
      },
      {
        id: 'size',
        label: 'File Size',
        options: [
          { value: 'lt-500kb', label: 'Under 500 KB' },
          { value: 'gt-1mb', label: 'Over 1 MB' },
          { value: 'gt-5mb', label: 'Over 5 MB' },
          { value: 'gt-25mb', label: 'Over 25 MB' },
        ],
      },
      {
        id: 'sort',
        label: 'Sort Order',
        options: [
          { value: 'newest', label: 'Newest First' },
          { value: 'oldest', label: 'Oldest First' },
          { value: 'name-asc', label: 'Name (A-Z)' },
          { value: 'name-desc', label: 'Name (Z-A)' },
          { value: 'quality-high', label: 'Quality (High -> Low)' },
          { value: 'quality-low', label: 'Quality (Low -> High)' },
          { value: 'largest', label: 'Largest First' },
          { value: 'smallest', label: 'Smallest First' },
        ],
      },
    ];
    if (types === 'images' || types === 'videos') {
      const exts = (types === 'images' ? IMAGE_EXTS : VIDEO_EXTS).slice(0, 12);
      fields.splice(1, 0, {
        id: 'extension',
        label: 'Extension',
        options: exts.map((ext) => ({ value: ext, label: `.${ext}` })),
      });
    }
    return fields;
  }, [types]);

  const activeFilterChips = useMemo<FilterChip[]>(() => {
    const chips: FilterChip[] = [];
    if (types !== 'all') {
      chips.push({
        id: 'type',
        label: 'Media Type',
        value: types === 'images' ? 'Images Only' : 'Videos Only',
      });
    }
    if (extensions.size > 0) {
      chips.push({
        id: 'extension',
        label: 'Extension',
        value: Array.from(extensions).map((e) => `.${e}`).join(', '),
      });
    }
    if (qualityFilter !== 'all') {
      chips.push({
        id: 'quality',
        label: 'Image Quality',
        value: qualityFilter,
      });
    }
    if (untaggedOnly) {
      chips.push({
        id: 'tags',
        label: 'Tag Status',
        value: 'Untagged Only',
      });
    }
    if (minSize || maxSize) {
      const labelVal = minSize
        ? `Over ${minSize} ${minSizeUnit}`
        : `Under ${maxSize} ${maxSizeUnit}`;
      chips.push({ id: 'size', label: 'File Size', value: labelVal });
    }
    if (sortOrder !== 'none') {
      const sortLabels: Record<string, string> = {
        newest: 'Newest First',
        oldest: 'Oldest First',
        'modified-newest': 'Modified (Newest)',
        'modified-oldest': 'Modified (Oldest)',
        'name-asc': 'Name (A-Z)',
        'name-desc': 'Name (Z-A)',
        'quality-high': 'Quality (High -> Low)',
        'quality-low': 'Quality (Low -> High)',
        largest: 'Largest First',
        smallest: 'Smallest First',
      };
      chips.push({
        id: 'sort',
        label: 'Sort Order',
        value: sortLabels[sortOrder] || sortOrder,
      });
    }
    if (searchQuery.trim()) {
      chips.push({ id: 'search', label: 'Search', value: searchQuery.trim() });
    }
    if (namePattern.trim()) {
      chips.push({ id: 'pattern', label: 'Pattern', value: namePattern.trim() });
    }
    return chips;
  }, [
    types,
    extensions,
    qualityFilter,
    untaggedOnly,
    minSize,
    maxSize,
    minSizeUnit,
    maxSizeUnit,
    sortOrder,
    searchQuery,
    namePattern,
  ]);

  const handleAddFilterChip = useCallback(
    (chip: FilterChip) => {
      const val = chip.value || '';
      if (chip.id === 'type') {
        const nextType = val === 'Images Only' ? 'images' : val === 'Videos Only' ? 'videos' : val;
        setTypes(nextType);
        setExtensions(new Set());
      } else if (chip.id === 'extension') {
        const cleaned = val.replace(/^\./, '');
        if (cleaned) setExtensions(new Set([cleaned]));
      } else if (chip.id === 'quality') {
        setQualityFilter(val);
      } else if (chip.id === 'tags') {
        setUntaggedOnly(true);
      } else if (chip.id === 'size') {
        if (val === 'Under 500 KB' || val === 'lt-500kb') {
          setMinSize('');
          setMaxSize('500');
          setMaxSizeUnit('KB');
        } else if (val === 'Over 1 MB' || val === 'gt-1mb') {
          setMaxSize('');
          setMinSize('1');
          setMinSizeUnit('MB');
        } else if (val === 'Over 5 MB' || val === 'gt-5mb') {
          setMaxSize('');
          setMinSize('5');
          setMinSizeUnit('MB');
        } else if (val === 'Over 25 MB' || val === 'gt-25mb') {
          setMaxSize('');
          setMinSize('25');
          setMinSizeUnit('MB');
        }
      } else if (chip.id === 'sort') {
        const mapVal: Record<string, string> = {
          'Newest First': 'newest',
          'Oldest First': 'oldest',
          'Name (A-Z)': 'name-asc',
          'Name (Z-A)': 'name-desc',
          'Quality (High -> Low)': 'quality-high',
          'Quality (Low -> High)': 'quality-low',
          'Largest First': 'largest',
          'Smallest First': 'smallest',
        };
        setSortOrder(mapVal[val] || val);
      }
    },
    []
  );

  const handleRemoveFilterChip = useCallback((id: string) => {
    if (id === 'type') {
      setTypes('all');
      setExtensions(new Set());
    } else if (id === 'extension') {
      setExtensions(new Set());
    } else if (id === 'quality') {
      setQualityFilter('all');
    } else if (id === 'tags') {
      setUntaggedOnly(false);
    } else if (id === 'size') {
      setMinSize('');
      setMaxSize('');
    } else if (id === 'sort') {
      setSortOrder('none');
    } else if (id === 'search') {
      setSearchQuery('');
    } else if (id === 'pattern') {
      setNamePattern('');
    }
  }, []);

  const activeNavKeyId = isBrowserOpen
    ? 'browse'
    : isSearchOpen
    ? 'search'
    : rescanActive
    ? 'rescan'
    : showFilters && activePage !== 'sort'
    ? 'filters'
    : activePage === 'sort'
    ? 'organize'
    : activePage === 'library'
    ? 'library'
    : 'home';

  const effectiveNavIndex = Math.max(
    0,
    gooeyNavItems.findIndex((item) => item.keyId === activeNavKeyId)
  );

  const handleGooeyNavChange = useCallback(
    (index: number) => {
      const picked = gooeyNavItems[index]?.keyId;
      if (picked === 'home') {
        setShowFilters(false);
        setIsSearchOpen(false);
        setIsBrowserOpen(false);
        setActivePage('home');
        return;
      }
      if (picked === 'library') {
        setShowFilters(false);
        if (filesRef.current.length > 0) {
          setActivePage('library');
        } else {
          setIsBrowserOpen(true);
        }
        return;
      }
      if (picked === 'browse') {
        setIsBrowserOpen(true);
        return;
      }
      if (picked === 'search') {
        if (filesRef.current.length > 0) setIsSearchOpen(true);
        else setIsBrowserOpen(true);
        return;
      }
      if (picked === 'filters') {
        if (filesRef.current.length > 0) {
          setShowFilters(true);
        } else {
          setIsBrowserOpen(true);
        }
        return;
      }
      if (picked === 'organize') {
        setShowFilters(false);
        setIsSearchOpen(false);
        setActivePage('sort');
        return;
      }
      if (picked === 'rescan') {
        if (folder.trim()) {
          setRescanActive(true);
          void handleScan();
          setTimeout(() => setRescanActive(false), 650);
        } else {
          setIsBrowserOpen(true);
        }
      }
    },
    [gooeyNavItems, folder]
  );

  const executeOrganizeCategories = async (dryRun: boolean) => {
    if (!catOrgDest.trim()) {
      alert('Please choose a destination folder first.');
      return;
    }
    if (sortedFolderAssignments.length === 0) {
      alert('Run Sort first to classify files into folders.');
      return;
    }

    setIsCatOrganizing(true);
    setCatOrgDryRunLogs(dryRun ? [] : null);
    setCatOrgProgress({ processed: 0, total: sortedFolderAssignments.length, success: 0, failed: 0 });

    try {
      const res = await fetch('/api/organize-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: sortedFolderAssignments.map(({ path, folderName }) => ({ path, folderName })),
          destination: catOrgDest.trim(),
          mode: catOrgMode,
          dryRun,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to organize sorted folders');
      }
      if (!res.body) throw new Error('ReadableStream not supported');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          if (!chunk.startsWith('data: ')) continue;
          const data = JSON.parse(chunk.slice(6));
          if (data.type === 'dry_run_log') {
            setCatOrgDryRunLogs((prev) => [
              ...(prev || []),
              { action: data.action, source: data.source, dest: data.dest, folderName: data.folderName },
            ]);
          } else if (data.type === 'progress') {
            setCatOrgProgress({
              processed: Number(data.processed || 0),
              total: Number(data.total || sortedFolderAssignments.length),
              success: Number(data.success || 0),
              failed: Number(data.failed || 0),
            });
          } else if (data.type === 'done') {
            if (!dryRun) {
              if (catOrgMode === 'move' && Array.isArray(data.movedPaths)) {
                for (const mv of data.movedPaths as Array<{ from: string; to: string }>) {
                  const cur = fileMapRef.current.get(mv.from);
                  if (cur) {
                    fileMapRef.current.delete(mv.from);
                    fileMapRef.current.set(mv.to, { ...cur, path: mv.to });
                  }
                }
                setSelected(new Set());
                syncFilesFromMap();
              }
              alert(`Organized ${data.success} file(s) into ${catOrgDest} (${data.failed} failed).`);
              setIsCatOrganizeOpen(false);
            }
          } else if (data.type === 'error') {
            throw new Error(data.message);
          }
        }
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Organization failed');
    } finally {
      setIsCatOrganizing(false);
    }
  };

  const handleJunkDetect = async (forceResort = false) => {
    if (isJunkDetecting && junkAbortRef.current) {
      junkAbortRef.current.abort();
      return;
    }

    const initialSource = sortedFiles.length > 0 ? sortedFiles : filesRef.current;
    if (initialSource.length === 0) {
      return;
    }

    if (forceResort) {
      for (const f of initialSource) {
        const cur = fileMapRef.current.get(f.path);
        if (cur) {
          fileMapRef.current.set(f.path, {
            ...cur,
            sortCategory: undefined,
            aiCategory: undefined,
            aiReason: undefined,
            isJunk: false,
          });
        }
      }
      syncFilesFromMap();
    }

    const isEligible = (f: FileInfo, seen: Set<string>) => {
      if (seen.has(f.path)) return false;
      if (forceResort) return true;
      return !(f.sortCategory && f.sortCategory in SORT_CATEGORY_MAP);
    };

    setActivePage('sort');

    const dispatchedPaths = new Set<string>();
    const initialBatch = initialSource.filter(f => isEligible(f, dispatchedPaths));
    if (initialBatch.length === 0) {
      // Every loaded item already has tags or classification; populate any missing sortCategory cleanly
      let updated = false;
      for (const f of filesRef.current) {
        if (!f.sortCategory) {
          const fallback = inferFallbackSortCategory(f.path, f.tags, f.aiCategory, f.quality);
          fileMapRef.current.set(f.path, { ...f, sortCategory: fallback });
          updated = true;
        }
      }
      if (updated) syncFilesFromMap();
      return;
    }

    const abortController = new AbortController();
    junkAbortRef.current = abortController;

    const scanStartedAt = Date.now();
    if (cloudSortEnabled && cloudProvider === 'gemini' && !cloudCaps.geminiConfigured && !geminiApiKey.trim()) {
      setActivePage('sort');
      alert('Paste your free Google AI Studio GEMINI_API_KEY in Sort options (or switch provider to Claude CLI) before starting.');
      return;
    }

    setIsJunkDetecting(true);
    setJunkStatus(
      cloudSortEnabled
        ? cloudProvider === 'gemini'
          ? 'Preparing contact sheets for Google AI (Gemini Flash)...'
          : 'Preparing contact sheets for Claude Vision...'
        : 'Waking up offline vision sorter...'
    );
    setSortMetaLive({ currentFile: 'Preparing batches...' });
    setJunkProgress({ current: 0, total: initialBatch.length, path: '', junk: 0, nudity: 0, kept: 0, startedAt: scanStartedAt, endedAt: null, etaSeconds: null });

    const pendingByTag = new Map<string, string[]>();
    const pendingTagsMap = new Map<string, string[]>();
    let processedAcrossWaves = 0;
    let waveJunkAcc = 0;
    let waveNudityAcc = 0;
    let waveKeptAcc = 0;
    let lastWorkerError = '';
    let workerResultCount = 0;

    const flushPendingTags = async () => {
      if (pendingTagsMap.size === 0) return;
      const batchByTag = new Map(pendingByTag);
      const batchTagsMap = new Map(pendingTagsMap);
      pendingByTag.clear();
      pendingTagsMap.clear();

      for (const [, groupPaths] of batchByTag.entries()) {
        const groupTags = batchTagsMap.get(groupPaths[0]) || ['Junk'];
        await fetch('/api/tag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths: groupPaths, tags: groupTags, mode: 'append', source: 'auto' })
        });
      }

      const modifiedNow = Date.now();
      for (const [p, newTags] of batchTagsMap.entries()) {
        const cur = fileMapRef.current.get(p);
        if (cur) {
          const merged = Array.from(new Set([...(cur.tags || []), ...newTags]));
          fileMapRef.current.set(p, { ...cur, mtimeMs: modifiedNow, tags: merged });
        }
      }
      flushPendingUpdates();
      syncFilesFromMap();
    };

    try {
      let wavePaths = initialBatch.map(f => f.path);
      while (wavePaths.length > 0 && !abortController.signal.aborted) {
        wavePaths.forEach(p => dispatchedPaths.add(p));
        let waveJunkCur = 0;
        let waveNudityCur = 0;
        let waveKeptCur = 0;
        let waveDoneCount = 0;

        const res = await fetch(cloudSortEnabled ? '/api/cloud-sort' : '/api/junk-detect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            cloudSortEnabled
              ? {
                  paths: wavePaths,
                  provider: cloudProvider,
                  geminiApiKey: geminiApiKey.trim(),
                  force: forceResort,
                }
              : { paths: wavePaths }
          ),
          signal: abortController.signal,
        });

        if (!res.ok) {
          throw new Error('Failed to start AI visual sort');
        }
        if (!res.body) throw new Error('ReadableStream not supported');

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            try {
              const data = JSON.parse(line.slice(6));

              if (data.type === 'status') {
                setJunkStatus(data.message);
              } else if (data.type === 'progress') {
                flushPendingUpdates();
                if (sortArrivalBufferRef.current.length > 0) {
                  setLatestSortArrivals(sortArrivalBufferRef.current.splice(0));
                }
                if (pendingTagsMap.size > 0) {
                  await flushPendingTags();
                }
                waveDoneCount = Number(data.current || 0);
                waveJunkCur = Number(data.junk || 0);
                waveNudityCur = Number(data.nudity || 0);
                waveKeptCur = Number(data.kept || 0);

                const currentGlobal = processedAcrossWaves + waveDoneCount;
                const pendingNow = filesRef.current.filter(f => isEligible(f, dispatchedPaths)).length;
                const dynamicTotal = dispatchedPaths.size + pendingNow;
                const etaSeconds = computeEtaSeconds(scanStartedAt, currentGlobal, dynamicTotal);

                setJunkProgress(prev => ({
                  current: currentGlobal,
                  total: dynamicTotal,
                  path: data.path || '',
                  junk: waveJunkAcc + waveJunkCur,
                  nudity: waveNudityAcc + waveNudityCur,
                  kept: waveKeptAcc + waveKeptCur,
                  batch: data.batch,
                  totalBatches: data.totalBatches,
                  startedAt: prev?.startedAt || scanStartedAt,
                  endedAt: null,
                  etaSeconds,
                }));
                setJunkStatus(`Sorted ${currentGlobal}/${dynamicTotal} (${Math.round((currentGlobal / Math.max(1, dynamicTotal)) * 100)}%) • ${formatEta(etaSeconds)}`);
              } else if (data.type === 'result') {
                workerResultCount += 1;
                const resolvedCat: SortCategoryKey =
                  data.sortCategory && data.sortCategory in SORT_CATEGORY_MAP
                    ? (data.sortCategory as SortCategoryKey)
                    : inferFallbackSortCategory(data.path, data.tags, data.category, data.quality);

                const patch: Partial<FileInfo> = {
                  sortCategory: resolvedCat,
                  aiCategory: data.category,
                  aiReason: data.reason,
                  isJunk: Boolean(data.isJunk),
                };
                if (data.quality) {
                  patch.quality = data.quality;
                } else if (data.category === 'CORRUPT_FILE' || data.category === 'BLURRY_HAZY') {
                  patch.quality = 'Very Poor';
                }
                queueFileUpdate(data.path, patch);

                sortArrivalSeqRef.current += 1;
                const arrivalEv: SortArrivalEvent = {
                  seq: sortArrivalSeqRef.current,
                  path: data.path,
                  categoryKey: resolvedCat,
                  reason: data.reason,
                };
                sortArrivalBufferRef.current.push(arrivalEv);
                setLatestSortArrival(arrivalEv);
                setSortMetaLive({
                  currentFile: String(data.path || '').split('/').pop() || data.path,
                  lastCategory: resolvedCat,
                  lastReason: data.reason,
                });
                setJunkProgress((prev) =>
                  prev
                    ? {
                        ...prev,
                        current: Math.max(prev.current, processedAcrossWaves + workerResultCount),
                      }
                    : prev
                );

                const hasTags = data.isJunk || (Array.isArray(data.tags) && data.tags.length > 0);
                if (hasTags) {
                  const tags: string[] = Array.isArray(data.tags) && data.tags.length > 0 ? data.tags : ['Junk'];
                  pendingTagsMap.set(data.path, tags);
                  const key = tags.slice().sort().join('|');
                  const existing = pendingByTag.get(key) || [];
                  existing.push(data.path);
                  pendingByTag.set(key, existing);

                  if (pendingTagsMap.size >= 25) {
                    await flushPendingTags();
                  }
                }
              } else if (data.type === 'error') {
                console.error('Visual sort error:', data.message);
                lastWorkerError = String(data.message || 'Visual sort error');
                setJunkStatus(lastWorkerError);
                setSortMetaLive((prev) => ({ ...prev, lastReason: lastWorkerError }));
              }
            } catch (e) {
              console.error('Error parsing SSE:', e);
            }
          }
        }

        processedAcrossWaves += Math.max(waveDoneCount, wavePaths.length);
        waveJunkAcc += waveJunkCur;
        waveNudityAcc += waveNudityCur;
        waveKeptAcc += waveKeptCur;

        // Check if directory scan added more files while this wave ran
        let nextBatch = filesRef.current.filter(f => isEligible(f, dispatchedPaths));
        if (nextBatch.length === 0 && isScanningRef.current && !abortController.signal.aborted) {
          setJunkStatus('Waiting for newly scanned files...');
          await new Promise(r => setTimeout(r, 600));
          nextBatch = filesRef.current.filter(f => isEligible(f, dispatchedPaths));
        }
        wavePaths = nextBatch.map(f => f.path);
      }

      setJunkStatus('Finalizing local tags...');
      flushPendingUpdates();
      if (sortArrivalBufferRef.current.length > 0) {
        setLatestSortArrivals(sortArrivalBufferRef.current.splice(0));
      }
      await flushPendingTags();

      // Guarantee every scanned file is assigned a safe sortCategory when worker succeeded
      if (!abortController.signal.aborted && (!lastWorkerError || workerResultCount > 0)) {
        let filledRemaining = false;
        for (const f of filesRef.current) {
          if (!f.sortCategory || !(f.sortCategory in SORT_CATEGORY_MAP)) {
            const safeFallback = inferFallbackSortCategory(f.path, f.tags, f.aiCategory, f.quality);
            fileMapRef.current.set(f.path, { ...f, sortCategory: safeFallback });
            filledRemaining = true;
          }
        }
        if (filledRemaining) {
          syncFilesFromMap();
        }
      } else if (lastWorkerError && workerResultCount === 0 && !abortController.signal.aborted) {
        alert(lastWorkerError);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        flushPendingUpdates();
        await flushPendingTags();
      } else {
        console.error(err);
        alert("Error during visual sort: " + err.message);
      }
    } finally {
      junkAbortRef.current = null;
      setIsJunkDetecting(false);
      setJunkProgress(null);
      setJunkStatus('');
    }
  };



  return (
    <div className={styles.layout}>
      {/* Prism ambient light background */}
      <div className={styles.prismBackground}>
        <Prism
          animationType="hover"
          baseWidth={5}
          colorFrequency={1.3}
          glow={0.85}
          height={3.2}
          hoverStrength={1.8}
          hueShift={0}
          noise={0.035}
          resolution={0.75}
          scale={2}
          timeScale={0.5}
        />
      </div>

      <main className={styles.mainContent}>
        {/* Centered GooeyNav: hidden on initial landing, stays visible once workspace is entered */}
        {(hasEnteredWorkspace || activePage !== 'home') && (
          <div
            style={{
              position: 'fixed',
              top: '16px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 55,
              maxWidth: 'calc(100vw - 24px)',
            }}
          >
            <GooeyNav
              items={gooeyNavItems}
              activeIndex={effectiveNavIndex}
              onChange={handleGooeyNavChange}
              theme="dark"
              size="md"
              frame={false}
              particleCount={8}
              spread={28}
              animationTime={520}
              timeVariance={300}
              gooeyness={0.5}
              wobble={0.2}
              hoverEffect={true}
            />
          </div>
        )}

        <div
          style={{
            position: 'fixed',
            top: '18px',
            right: '20px',
            zIndex: 55,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          {sessionFreedBytes > 0 && (
            <span
              style={{
                padding: '6px 12px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.16)',
                border: '1px solid rgba(16, 185, 129, 0.38)',
                color: '#6ee7b7',
                fontSize: '0.78rem',
                fontWeight: 600,
                backdropFilter: 'blur(12px)',
              }}
              title="Total disk space freed across all deletions in this session"
            >
              Freed {formatBytesShort(sessionFreedBytes)}
            </span>
          )}
          <div
            style={{
              padding: '4px',
              borderRadius: '999px',
              background: 'rgba(12, 12, 16, 0.56)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              backdropFilter: 'blur(12px)',
              WebkitBackdropFilter: 'blur(12px)',
            }}
          >
            <SoundToggle />
          </div>
        </div>

        {(scanProgress !== null || trashProgress !== null || tagProgress !== null || (activePage !== 'sort' && isJunkDetecting && junkProgress !== null)) && (
          <div
            style={{
              position: 'fixed',
              bottom: selected.size > 0 && sortedFiles.length > 0 ? '96px' : '20px',
              right: '20px',
              width: 'min(340px, calc(100vw - 32px))',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              zIndex: 52,
              pointerEvents: 'auto',
            }}
          >
            {scanProgress !== null && renderMinimalProgressPill({
              title: 'Scanning',
              current: scanProgress.current,
              total: scanProgress.total,
              percentOverride: scanProgress.percent,
              startedAt: scanProgress.startedAt,
              endedAt: scanProgress.endedAt,
              etaSeconds: scanProgress.etaSeconds,
              statusText: scanStatus || 'Walking files...',
              accentColor: '#5fb387',
              stopLabel: isScanning ? 'Stop' : undefined,
              onStop: isScanning && abortController ? () => abortController.abort() : undefined,
            })}

            {trashProgress !== null && renderMinimalProgressPill({
              title: permanentDelete ? 'Deleting' : 'Trashing',
              current: trashProgress.current,
              total: trashProgress.total,
              startedAt: trashProgress.startedAt,
              endedAt: trashProgress.endedAt,
              etaSeconds: trashProgress.etaSeconds,
              statusText: `${trashProgress.trashed} removed (${formatBytesShort(trashProgress.freedBytes)})`,
              accentColor: '#f0705c',
              stopLabel: isTrashing ? 'Stop' : undefined,
              onStop: isTrashing ? () => trashAbortRef.current?.abort() : undefined,
            })}

            {tagProgress !== null && renderMinimalProgressPill({
              title: tagProgress.mode === 'untag' ? 'Untagging' : 'Tagging',
              current: tagProgress.current,
              total: tagProgress.total,
              startedAt: tagProgress.startedAt,
              etaSeconds: tagProgress.etaSeconds,
              statusText: `${tagProgress.taggedCount} updated`,
              accentColor: '#94a7c4',
              stopLabel: tagAbortRef.current ? 'Stop' : undefined,
              onStop: () => tagAbortRef.current?.abort(),
            })}

            {activePage !== 'sort' && isJunkDetecting && junkProgress !== null && renderMinimalProgressPill({
              title: 'Sorting',
              current: junkProgress.current,
              total: junkProgress.total,
              startedAt: junkProgress.startedAt,
              endedAt: junkProgress.endedAt,
              etaSeconds: junkProgress.etaSeconds,
              statusText: junkStatus,
              accentColor: '#94a7c4',
              stopLabel: 'Stop',
              onStop: () => { void handleJunkDetect(false); },
            })}
          </div>
        )}

      <div className={styles.content}>
        {error && (
          <div className={styles.error}>
            <p>{error}</p>
          </div>
        )}

        {activePage === 'home' ? (
          <PrismHero
            hasFilteredEmpty={false}
            onBrowseFolder={() => setIsBrowserOpen(true)}
            onStartScan={() => handleScan()}
            hasFolderInput={Boolean(folder.trim())}
            onResetFilters={() => {
              clearFilters();
              setSearchQuery('');
            }}
          />
        ) : activePage === 'sort' ? (
          <SortBoard
            files={sortedFiles}
            folder={folder}
            selected={selected}
            onToggleCategorySelection={toggleCategorySelection}
            onSelectAll={() => setSelected(new Set(sortedFolderAssignments.map((a) => a.path)))}
            onClearSelection={() => setSelected(new Set())}
            onSelectPaths={(paths) => setSelected(new Set(paths))}
            onOpenCategory={(key) => setOpenCategoryKey(key)}
            onStartSort={(force) => { void handleJunkDetect(Boolean(force)); }}
            onStopSort={() => { void handleJunkDetect(false); }}
            onOpenOrganizeFolders={openCategoryFoldersModal}
            onChooseFolder={() => setIsBrowserOpen(true)}
            isSorting={isJunkDetecting}
            sortProgress={{
              processed: junkProgress?.current ?? 0,
              total: junkProgress?.total ?? sortedFiles.length,
              currentFile: sortMetaLive.currentFile,
              lastCategory: sortMetaLive.lastCategory,
              lastReason: sortMetaLive.lastReason,
            }}
            latestArrival={latestSortArrival}
            latestArrivals={latestSortArrivals}
            dupesStats={dupesStats}
            isCheckingDupes={isCheckingDupes}
            cloudSortEnabled={cloudSortEnabled}
            onToggleCloudSort={setCloudSortEnabled}
            cloudProvider={cloudProvider}
            onCloudProviderChange={handleCloudProviderChange}
            claudeAvailable={cloudCaps.claudeAvailable}
            geminiConfigured={cloudCaps.geminiConfigured}
            geminiApiKey={geminiApiKey}
            onGeminiApiKeyChange={handleGeminiApiKeyChange}
          />
        ) : sortedFiles.length > 0 ? (
          <CircularStage
            files={sortedFiles}
            selected={selected}
            onToggleSelectPath={toggleAtomicPath}
            onStartSort={handleJunkDetect}
          />
        ) : (
          !isScanning && !error && (
            <PrismHero
              hasFilteredEmpty={files.length > 0}
              onBrowseFolder={() => setIsBrowserOpen(true)}
              onStartScan={() => handleScan()}
              hasFolderInput={Boolean(folder.trim())}
              onResetFilters={() => {
                clearFilters();
                setSearchQuery('');
              }}
            />
          )
        )}
      </div>

      <FolderTreePicker
        isOpen={isBrowserOpen}
        onClose={() => setIsBrowserOpen(false)}
        onSelect={(selectedPath) => {
          setFolder(selectedPath);
          if (activePage !== 'sort') {
            setActivePage('library');
          }
          void handleScan(undefined, selectedPath);
        }}
      />

      {/* Manual Move/Copy Destination Picker */}
      {transferPaths !== null && (
        <FolderTreePicker
          isOpen={true}
          onClose={() => setTransferPaths(null)}
          onSelect={handleTransferConfirm}
          title={`${transferMode === 'move' ? 'Move' : 'Copy'} ${transferPaths.length.toLocaleString()} item${transferPaths.length === 1 ? '' : 's'} to…`}
          confirmLabel={transferMode === 'move' ? 'Move Here' : 'Copy Here'}
        />
      )}

      {/* Batch Tag Popup */}
      <BatchTagPopup
        isOpen={tagPaths !== null}
        onClose={() => setTagPaths(null)}
        itemCount={tagPaths?.length ?? 0}
        tagInput={tagInput}
        onTagInputChange={setTagInput}
        onSubmit={handleTagSubmit}
        isBusy={isTrashing || isTagging}
      />

      {/* Batch Untag Popup */}
      <BatchUntagPopup
        isOpen={untagPaths !== null}
        onClose={() => {
          setUntagPaths(null);
          setUntagClearSort(false);
        }}
        itemCount={untagPaths?.length ?? 0}
        existingTags={Array.from(
          new Set(
            files
              .filter((f) => untagPaths?.includes(f.path))
              .flatMap((f) => f.tags || [])
          )
        )}
        hasSortedClassifications={Boolean(
          untagPaths &&
            files.some(
              (f) =>
                untagPaths.includes(f.path) &&
                Boolean(f.sortCategory || f.aiCategory || f.isJunk)
            )
        )}
        clearSortCategory={untagClearSort}
        onToggleClearSortCategory={() => setUntagClearSort((v) => !v)}
        untagInput={untagInput}
        onUntagInputChange={setUntagInput}
        onSubmit={handleUntagSubmit}
        isBusy={isTrashing || isTagging}
      />

      {/* Batch Rename Popup */}
      <BatchRenamePopup
        isOpen={renamePaths !== null}
        onClose={() => setRenamePaths(null)}
        itemCount={renamePaths?.length ?? 0}
        base={renameBase}
        onBaseChange={setRenameBase}
        addDate={renameAddDate}
        onToggleAddDate={() => setRenameAddDate((v) => !v)}
        capitalize={renameCapitalize}
        onToggleCapitalize={() => setRenameCapitalize((v) => !v)}
        onSubmit={handleRenameSubmit}
        isBusy={isTrashing}
      />

      {/* Bottom macOS Dock + HoldButton when items are selected in SortBoard */}
      {sortedFiles.length > 0 && selected.size > 0 && (
        <SortSelectionDock
          selectedCount={selected.size}
          totalCount={sortedFiles.length}
          permanentDelete={permanentDelete}
          isTagging={isTagging}
          isTrashing={isTrashing}
          onSelectAll={() => setSelected(new Set(sortedFiles.map((f) => f.path)))}
          onClearSelection={() => setSelected(new Set())}
          onTag={() => setTagPaths(Array.from(selected))}
          onUntag={() => { setUntagPaths(Array.from(selected)); setUntagInput(''); setUntagClearSort(false); }}
          onRename={() => setRenamePaths(Array.from(selected))}
          onCopy={() => { setTransferMode('copy'); setTransferPaths(Array.from(selected)); }}
          onMove={() => { setTransferMode('move'); setTransferPaths(Array.from(selected)); }}
          onOrganizeFolders={openCategoryFoldersModal}
          onTogglePermanentDelete={() => setPermanentDelete((v) => !v)}
          onDeleteHold={() => handleTrash(Array.from(selected))}
        />
      )}

      {/* Category Stack Inspector Modal (Grid + Carousel + Metadata) */}
      {openCategoryKey && (
        <CategoryModal
          categoryKey={openCategoryKey}
          items={(sortedFiles.length > 0 ? sortedFiles : files).filter((file) => {
            if (dupePathSet.has(file.path)) {
              return openCategoryKey === 'dupes';
            }
            const k =
              file.sortCategory && file.sortCategory in SORT_CATEGORY_MAP
                ? file.sortCategory
                : file.isJunk || file.aiCategory
                ? inferFallbackSortCategory(file.path, file.tags, file.aiCategory, file.quality)
                : undefined;
            return k === openCategoryKey;
          })}
          selected={selected}
          onToggleSelectPath={toggleAtomicPath}
          onToggleCategorySelection={toggleCategorySelection}
          onReassignCategory={reassignFileCategory}
          onClose={() => setOpenCategoryKey(null)}
        />
      )}

      {/* Category Folder Destination Picker */}
      {catOrgBrowseOpen && (
        <FolderTreePicker
          isOpen={true}
          onClose={() => setCatOrgBrowseOpen(false)}
          onSelect={(chosen) => {
            setCatOrgDest(chosen);
            setCatOrgBrowseOpen(false);
          }}
        />
      )}

      {/* Organize Sorted Folders Popup matching Browse / Search / Filter */}
      <OrganizeFoldersPopup
        isOpen={isCatOrganizeOpen}
        onClose={() => setIsCatOrganizeOpen(false)}
        dest={catOrgDest}
        onDestChange={setCatOrgDest}
        onOpenBrowse={() => setCatOrgBrowseOpen(true)}
        mode={catOrgMode}
        onModeChange={setCatOrgMode}
        totalAssignments={sortedFolderAssignments.length}
        breakdown={sortedFolderBreakdown}
        isOrganizing={isCatOrganizing}
        progress={catOrgProgress}
        dryRunLogs={catOrgDryRunLogs}
        onDryRun={() => executeOrganizeCategories(true)}
        onExecute={() => executeOrganizeCategories(false)}
      />

      {/* Search Popup matching FolderTreePicker aesthetics */}
      <SearchPopup
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        allFiles={files}
        matchedFiles={sortedFiles}
        folder={folder}
      />

      {/* Filter Popup matching FolderTreePicker aesthetics (only applies on scanned folders) */}
      <FilterPopup
        isOpen={showFilters && activePage !== 'sort' && files.length > 0}
        onClose={() => setShowFilters(false)}
        folder={folder}
        totalCount={files.length}
        matchedCount={sortedFiles.length}
        filters={activeFilterChips}
        filterFields={filterFields}
        onAddFilter={handleAddFilterChip}
        onRemoveFilter={handleRemoveFilterChip}
        onClearAll={() => {
          clearFilters();
          setSearchQuery('');
        }}
        types={types}
        onTypeChange={(val) => {
          setTypes(val);
          setExtensions(new Set());
        }}
        qualityFilter={qualityFilter}
        onQualityChange={setQualityFilter}
        sortOrder={sortOrder}
        onSortOrderChange={setSortOrder}
        untaggedOnly={untaggedOnly}
        onToggleUntagged={() => setUntaggedOnly((v) => !v)}
      />

      {/* Nested KMenu Command Menu */}
      <CommandMenu
        actions={[
          {
            id: 'scan-choose',
            label: 'Choose & Scan Folder…',
            group: 'Library',
            shortcut: ['⌘', 'O'],
            keywords: ['browse', 'folder', 'directory', 'open', 'scan'],
            action: () => setIsBrowserOpen(true),
          },
          {
            id: 'rescan',
            label: folder ? `Rescan ${folder.split('/').pop() || folder}` : 'Scan Current Folder',
            group: 'Library',
            disabled: !folder.trim() || isScanning,
            hidden: !folder.trim(),
            keywords: ['refresh', 'rescan', 'reload'],
            action: () => { void handleScan(); },
          },
          {
            id: 'search-library',
            label: 'Search Tag, Filename or Quality…',
            group: 'Library',
            shortcut: ['/'],
            badge: searchQuery || undefined,
            disabled: files.length === 0,
            keywords: ['find', 'search', 'tag', 'query'],
            action: () => setIsSearchOpen(true),
          },
          {
            id: 'sort-ai',
            label: isJunkDetecting ? 'Stop Visual Sort' : 'Sort Into Visual Stacks (AI)',
            group: 'Library',
            badge: isJunkDetecting ? 'Running' : undefined,
            disabled: sortedFiles.length === 0 && !isScanning,
            keywords: ['sort', 'classify', 'junk', 'memes', 'blurry', '18+'],
            action: () => { void handleJunkDetect(); },
          },
          {
            id: 'filters-menu',
            label: 'Filter & Sort Order',
            group: 'Filters',
            crumb: 'Filters',
            keywords: ['filter', 'untagged', 'quality', 'type', 'sort', 'timeline', 'images', 'videos'],
            children: [
              {
                id: 'filter-untagged',
                label: 'Toggle Untagged Only (Keep)',
                badge: untaggedOnly ? 'ON' : 'OFF',
                action: () => setUntaggedOnly((v) => !v),
              },
              {
                id: 'filter-toolbar-toggle',
                label: showFilters ? 'Hide Filter Toolbar' : 'Show Filter Toolbar',
                hint: 'Type, quality & sort chips',
                action: () => setShowFilters((v) => !v),
              },
              {
                id: 'filter-type',
                label: 'Media Type',
                crumb: 'Type',
                badge: types === 'all' ? undefined : types,
                children: [
                  { id: 'type-all', label: 'All Media', badge: types === 'all' ? 'Active' : undefined, action: () => { setTypes('all'); setExtensions(new Set()); } },
                  { id: 'type-images', label: 'Images Only', badge: types === 'images' ? 'Active' : undefined, action: () => { setTypes('images'); setExtensions(new Set()); } },
                  { id: 'type-videos', label: 'Videos Only', badge: types === 'videos' ? 'Active' : undefined, action: () => { setTypes('videos'); setExtensions(new Set()); } },
                ],
              },
              {
                id: 'filter-quality',
                label: 'Image Quality',
                crumb: 'Quality',
                badge: qualityFilter === 'all' ? undefined : qualityFilter,
                children: ['all', 'Excellent', 'Good', 'Fair', 'Poor', 'Very Poor'].map((q) => ({
                  id: `qual-${q}`,
                  label: q === 'all' ? 'All Qualities' : q,
                  badge: qualityFilter === q ? 'Active' : undefined,
                  action: () => setQualityFilter(q),
                })),
              },
              {
                id: 'filter-sort-order',
                label: 'Sort Order',
                crumb: 'Order',
                children: [
                  { id: 'order-none', label: 'Default Order', action: () => setSortOrder('none') },
                  { id: 'order-newest', label: 'Timeline (Newest First)', action: () => setSortOrder('newest') },
                  { id: 'order-oldest', label: 'Timeline (Oldest First)', action: () => setSortOrder('oldest') },
                  { id: 'order-mod-new', label: 'Modified (Newest First)', action: () => setSortOrder('modified-newest') },
                  { id: 'order-mod-old', label: 'Modified (Oldest First)', action: () => setSortOrder('modified-oldest') },
                  { id: 'order-qual-hi', label: 'Quality (Excellent → Very Poor)', action: () => setSortOrder('quality-high') },
                  { id: 'order-qual-lo', label: 'Quality (Very Poor → Excellent)', action: () => setSortOrder('quality-low') },
                  { id: 'order-largest', label: 'Largest First', action: () => setSortOrder('largest') },
                  { id: 'order-smallest', label: 'Smallest First', action: () => setSortOrder('smallest') },
                ],
              },
              {
                id: 'filter-reset',
                label: 'Reset All Filters & Search',
                action: () => { clearFilters(); setSearchQuery(''); },
              },
            ],
          },
          {
            id: 'org-categories',
            label: 'Organize Sorted Folders…',
            group: 'Organize',
            badge: `${sortedFolderAssignments.length}`,
            disabled: sortedFolderAssignments.length === 0,
            keywords: ['organize', 'folders', 'export', 'move', 'copy'],
            action: () => openCategoryFoldersModal(),
          },
          {
            id: 'selection-menu',
            label: 'Selection Controls',
            group: 'Actions',
            crumb: 'Selection',
            disabled: sortedFiles.length === 0,
            badge: selected.size > 0 ? `${selected.size}` : undefined,
            children: [
              { id: 'sel-all', label: `Select All Visible (${sortedFiles.length})`, action: () => setSelected(new Set(sortedFiles.map((f) => f.path))) },
              { id: 'sel-clear', label: 'Clear Selection', disabled: selected.size === 0, action: () => setSelected(new Set()) },
              { id: 'sel-perm', label: 'Toggle Permanent Delete', badge: permanentDelete ? 'ON' : 'OFF', action: () => setPermanentDelete((v) => !v) },
            ],
          },
          {
            id: 'sound-toggle',
            label: soundMuted ? 'Enable Interface Sounds' : 'Mute Interface Sounds',
            group: 'Preferences',
            badge: soundMuted ? 'Muted' : 'On',
            keywords: ['audio', 'sound', 'mute', 'unmute'],
            action: () => setSoundMuted(!soundMuted),
          },
        ] satisfies CommandMenuAction[]}
      />

      </main>
    </div>
  );
}
