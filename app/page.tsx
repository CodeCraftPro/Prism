"use client";

import { useState, useEffect, useRef } from 'react';
import PhotoGrid, { FileInfo } from '../components/PhotoGrid';
import FolderBrowser from '../components/FolderBrowser';
import CustomSelect from '../components/CustomSelect';
import { Search, FolderOpen, Loader2, FolderSearch, SlidersHorizontal } from 'lucide-react';
import styles from './page.module.css';

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico', 'cur', 'tif', 'tiff', 'psd', 'raw', 'heif', 'heic', 'jp2', 'jpx', 'apng', 'svg', 'jxl'];
const VIDEO_EXTS = ['mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts'];

export default function Home() {
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isTrashing, setIsTrashing] = useState(false);
  const [isBrowserOpen, setIsBrowserOpen] = useState(false);
  const [error, setError] = useState('');
  
  // Progress State
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    percent: number;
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
    path: string;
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
    etaSeconds?: number | null;
  } | null>(null);
  const [junkStatus, setJunkStatus] = useState<string>('');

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

  const renderProgressBanner = (opts: {
    title: string;
    subtitle?: string | null;
    current: number;
    total: number;
    percentOverride?: number;
    etaSeconds?: number | null;
    statusText: string;
    barGradient?: string;
    badges?: Array<{ label: string; color: string; bold?: boolean }>;
    stopLabel?: string;
    onStop?: () => void;
  }) => {
    const pct = opts.percentOverride !== undefined
      ? Math.min(100, Math.max(0, opts.percentOverride))
      : Math.min(100, Math.round((opts.current / Math.max(1, opts.total)) * 100));
    const countLabel = opts.total > 0
      ? `${opts.current.toLocaleString()} / ${opts.total.toLocaleString()} (${pct}%)`
      : `${pct}%`;

    return (
      <div
        style={{
          marginTop: '14px',
          padding: '12px 16px',
          borderRadius: '10px',
          background: 'rgba(18, 22, 28, 0.92)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontWeight: 600, color: '#fff' }}>
              {opts.title}: {countLabel}
            </span>
            {opts.subtitle ? (
              <span style={{ color: '#9ca3af', fontSize: '0.8rem' }}>{opts.subtitle}</span>
            ) : null}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.8rem' }}>
            {opts.badges?.map((b, idx) => (
              <span key={idx} style={{ color: b.color, fontWeight: b.bold ? 600 : 400 }}>{b.label}</span>
            ))}
            <span style={{ color: '#60a5fa', fontWeight: 600 }}>{formatEta(opts.etaSeconds)}</span>
            {opts.onStop ? (
              <button
                type="button"
                onClick={opts.onStop}
                style={{
                  padding: '3px 10px',
                  borderRadius: '6px',
                  border: '1px solid rgba(248, 113, 113, 0.5)',
                  background: 'rgba(239, 68, 68, 0.18)',
                  color: '#fca5a5',
                  cursor: 'pointer',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                }}
              >
                {opts.stopLabel || 'Stop'}
              </button>
            ) : null}
          </div>
        </div>
        <div style={{ width: '100%', height: '8px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              background: opts.barGradient || 'linear-gradient(90deg, #16db65, #3b82f6)',
              transition: 'width 0.25s ease-out',
            }}
          />
        </div>
        <div style={{ fontSize: '0.76rem', color: '#9ca3af', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {opts.statusText}
        </div>
      </div>
    );
  };

  // Organization & Move/Copy State
  const [transferPaths, setTransferPaths] = useState<string[] | null>(null);
  const [transferMode, setTransferMode] = useState<'move' | 'copy'>('move');
  const [isOrganizeOpen, setIsOrganizeOpen] = useState(false);
  const [isOrganizeDestPickerOpen, setIsOrganizeDestPickerOpen] = useState(false);
  const [organizeDest, setOrganizeDest] = useState('');
  const [organizeTemplate, setOrganizeTemplate] = useState('timeline1');
  const [organizeAction, setOrganizeAction] = useState('move');
  const [isOrganizing, setIsOrganizing] = useState(false);
  const [organizeProgress, setOrganizeProgress] = useState<{percent: number, processed: number, total: number} | null>(null);
  const [organizeAbortController, setOrganizeAbortController] = useState<AbortController | null>(null);
  const [organizeDupAction, setOrganizeDupAction] = useState('rename');
  const [organizeDupAppend, setOrganizeDupAppend] = useState('_1');
  const [organizeDateLogic, setOrganizeDateLogic] = useState('exif_fallback_ctime');
  const [organizeCustomTemplate, setOrganizeCustomTemplate] = useState('{YYYY}/{MM}-{MonthName}/{FileName}');
  const [dryRunLogs, setDryRunLogs] = useState<{old: string, new: string, action: string}[] | null>(null);
  
  // Tagging State
  const [tagPaths, setTagPaths] = useState<string[] | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [untagPaths, setUntagPaths] = useState<string[] | null>(null);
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
    if (workerRef.current) {
      workerRef.current.postMessage({ files, searchQuery, sortOrder });
    }
  }, [files, searchQuery, sortOrder]);

  const clearFilters = () => {
    setTypes('all');
    setExtensions(new Set());
    setMinSize('');
    setMaxSize('');
    setNamePattern('');
    setSortOrder('none');
  };

  const toggleExtension = (ext: string) => {
    setExtensions(prev => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const handleScan = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!folder.trim()) return;

    const scanStartedAt = Date.now();
    setIsScanning(true);
    setError('');
    setScanProgress({ current: 0, total: 0, percent: 0, etaSeconds: null });
    setScanStatus('Counting files...');
    setFiles([]);
    
    try {
      const getMultiplier = (unit: string) => {
        if (unit === 'GB') return 1024 * 1024 * 1024;
        if (unit === 'MB') return 1024 * 1024;
        return 1024; // KB
      };

      const minBytes = minSize ? parseFloat(minSize) * getMultiplier(minSizeUnit) : 0;
      const maxBytes = maxSize ? parseFloat(maxSize) * getMultiplier(maxSizeUnit) : 1099511627776;

      const query = new URLSearchParams({
        folder,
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
                  setScanProgress({ current: 0, total: data.totalFiles, percent: 0, etaSeconds: null });
                }
              } else if (data.type === 'progress') {
                const processed = Number(data.processed || 0);
                const totalFiles = Number(data.totalFiles || 0);
                const percent = Number(data.percent || 0);
                const etaSeconds = computeEtaSeconds(scanExtractStartedAt, processed, totalFiles);
                setScanProgress({ current: processed, total: totalFiles, percent, etaSeconds });
                setScanStatus(`Scanning ${processed.toLocaleString()} of ${totalFiles.toLocaleString()} files • ${formatEta(etaSeconds)}`);
              } else if (data.type === 'batch') {
                setFiles(prev => [...prev, ...data.files]);
              } else if (data.type === 'done') {
                setScanProgress(prev => prev ? { ...prev, current: prev.total, percent: 100, etaSeconds: 0 } : { current: 1, total: 1, percent: 100, etaSeconds: 0 });
                setScanStatus('Scan complete!');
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

    const controller = new AbortController();
    trashAbortRef.current = controller;
    const trashStartedAt = Date.now();

    setIsTrashing(true);
    setTrashStatus(`Moving ${paths.length.toLocaleString()} files to Trash...`);
    setTrashProgress({ current: 0, total: paths.length, trashed: 0, unlocked: 0, skipped: 0, path: '', etaSeconds: null });

    let finalSummary: { trashedCount: number; unlockedCount: number; skippedCount: number; skipped: Array<{ path: string; error: string }> } | null = null;
    const trashedSoFar = new Set<string>();

    try {
      const res = await fetch('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to trash files');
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
                if (trashedChunk.length > 0) {
                  for (const p of trashedChunk) trashedSoFar.add(p);
                  const chunkSet = new Set(trashedChunk);
                  setFiles(prev => prev.filter(p => !chunkSet.has(p.path)));
                }
              } else if (data.type === 'progress') {
                const current = Number(data.current || 0);
                const total = Number(data.total || paths.length);
                const etaSeconds = computeEtaSeconds(trashStartedAt, current, total);
                setTrashProgress({
                  current,
                  total,
                  trashed: Number(data.trashed || 0),
                  unlocked: Number(data.unlocked || 0),
                  skipped: Number(data.skipped || 0),
                  path: data.path || '',
                  etaSeconds,
                });
                setTrashStatus(`Moving to Trash: ${current.toLocaleString()}/${total.toLocaleString()} (${Math.round((current / Math.max(1, total)) * 100)}%) • ${formatEta(etaSeconds)}`);
              } else if (data.type === 'done') {
                finalSummary = {
                  trashedCount: Number(data.trashedCount || 0),
                  unlockedCount: Number(data.unlockedCount || 0),
                  skippedCount: Number(data.skippedCount || 0),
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

      if (finalSummary && finalSummary.skippedCount > 0) {
        const previewList = finalSummary.skipped
          .slice(0, 5)
          .map(s => `• ${s.path.split('/').pop()}: ${s.error}`)
          .join('\n');
        const extra = finalSummary.skippedCount > 5 ? `\n...and ${finalSummary.skippedCount - 5} more.` : '';
        const unlockedNote = finalSummary.unlockedCount > 0 ? ` (${finalSummary.unlockedCount} auto-unlocked from read-only)` : '';
        alert(
          `Moved ${finalSummary.trashedCount} files to Trash${unlockedNote}.\n\n` +
          `Skipped ${finalSummary.skippedCount} locked/un-deletable file(s):\n${previewList}${extra}`
        );
      } else if (finalSummary && finalSummary.unlockedCount > 0) {
        alert(`Moved ${finalSummary.trashedCount} files to Trash (${finalSummary.unlockedCount} auto-unlocked from read-only/immutable lock).`);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        alert(`Stopped deletion early. Moved ${trashedSoFar.size} files to Trash cleanly.`);
      } else {
        alert(`Error moving to trash: ${err.message}`);
      }
    } finally {
      trashAbortRef.current = null;
      setIsTrashing(false);
      setTimeout(() => {
        setTrashProgress(null);
        setTrashStatus('');
      }, 1500);
    }
  };

  const handleUntagSubmit = async () => {
    if (!untagPaths || untagPaths.length === 0 || !untagInput.trim()) return;
    const tags = untagInput.split(',').map(t => t.trim()).filter(Boolean);
    if (tags.length === 0) return;

    const lowerRemove = new Set(tags.map(t => t.toLowerCase()));
    setIsTrashing(true);
    try {
      const res = await fetch('/api/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: untagPaths, tags, mode: 'remove', source: 'batch' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to untag files');

      const untaggedSet = new Set<string>(data.tagged || untagPaths);
      setFiles(prev => prev.map(p => {
        if (untaggedSet.has(p.path)) {
          return {
            ...p,
            tags: (p.tags || []).filter(t => !lowerRemove.has(t.toLowerCase()))
          };
        }
        return p;
      }));

      alert(`Successfully removed tags (${tags.join(', ')}) from ${untaggedSet.size} files.`);
      setUntagPaths(null);
      setUntagInput('');
    } catch (err: any) {
      console.error(err);
      alert(err.message);
    } finally {
      setIsTrashing(false);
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
          setFiles(prev => prev.filter(p => !transferPaths.includes(p.path)));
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
    setIsTrashing(true);
    const tags = tagInput.split(',').map(t => t.trim()).filter(Boolean);
    try {
      const res = await fetch('/api/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: tagPaths, tags, mode: 'append' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to tag files');
      
      // Update local state to reflect new appended tags instantly
      setFiles(prev => prev.map(f => {
        if (data.tagged.includes(f.path)) {
          const merged = Array.from(new Set([...(f.tags || []), ...tags]));
          return { ...f, tags: merged }; // Update the tags for successfully tagged files
        }
        return f;
      }));

      alert(`Successfully tagged ${data.tagged.length} files with: ${tags.join(', ')}`);
      setTagPaths(null);
      setTagInput('');
    } catch (err: any) {
      alert(`Error tagging files: ${err.message}`);
    } finally {
      setIsTrashing(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!renamePaths || !renameBase.trim()) return;
    setIsTrashing(true);
    try {
      const res = await fetch('/api/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: renamePaths, baseName: renameBase, addDate: renameAddDate, capitalize: renameCapitalize })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to rename files');
      
      // Update local state to reflect new paths
      setFiles(prev => prev.map(f => {
        const renamed = data.renamed.find((r: any) => r.old === f.path);
        if (renamed) return { ...f, path: renamed.new };
        return f;
      }));
      
      setRenamePaths(null);
      setRenameBase('');
    } catch (err: any) {
      alert(`Error renaming files: ${err.message}`);
    } finally {
      setIsTrashing(false);
    }
  };

  const startOrganize = async (isDryRun = false) => {
    if (!organizeDest) return alert('Please select a destination folder first.');
    if (files.length === 0) return alert('No files to organize in the current view.');
    
    setIsOrganizing(true);
    if (!isDryRun) {
      setOrganizeProgress({percent: 0, processed: 0, total: files.length});
      setDryRunLogs(null);
    } else {
      setDryRunLogs([]);
    }
    
    const controller = new AbortController();
    setOrganizeAbortController(controller);
    
    try {
      const res = await fetch('/api/organize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paths: files.map(f => f.path),
          destination: organizeDest,
          template: organizeTemplate,
          customTemplate: organizeCustomTemplate,
          action: organizeAction,
          dupAction: organizeDupAction,
          dupAppend: organizeDupAppend,
          dateLogic: organizeDateLogic,
          dryRun: isDryRun
        }),
        signal: controller.signal
      });
      
      if (!res.ok) throw new Error('Failed to start organization');
      if (!res.body) throw new Error('Stream not supported');
      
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
            const data = JSON.parse(line.slice(6));
            if (data.type === 'progress') {
              if (!isDryRun) {
                setOrganizeProgress({ percent: data.percent, processed: data.processed, total: data.total });
              }
            } else if (data.type === 'dry_run_log') {
              setDryRunLogs(prev => [...(prev || []), data.log]);
            } else if (data.type === 'done') {
              if (isDryRun) {
                // Done with dry run
              } else {
                alert(`Successfully organized ${data.success} files!`);
                if (organizeAction === 'move') {
                  setFiles([]); // Clear grid because files moved
                }
                setIsOrganizeOpen(false);
              }
            } else if (data.type === 'error') {
              alert(`Error: ${data.message}`);
            }
          }
        }
      }
    } catch (e: any) {
      if (e.name !== 'AbortError') alert(e.message);
    } finally {
      setIsOrganizing(false);
      setOrganizeProgress(null);
      setOrganizeAbortController(null);
    }
  };

  const handleJunkDetect = async () => {
    if (isJunkDetecting && junkAbortRef.current) {
      junkAbortRef.current.abort();
      return;
    }

    // Only scan files that aren't already marked as Junk or Nudity to allow smooth stop/delete/resume
    const filesToScan = sortedFiles.filter(f => {
      const lowerTags = (f.tags || []).map(t => t.toLowerCase());
      return !lowerTags.includes('junk') && !lowerTags.includes('nudity');
    });
    if (filesToScan.length === 0) {
      alert("No files to scan or all files are already marked as Junk/Nudity.");
      return;
    }

    const abortController = new AbortController();
    junkAbortRef.current = abortController;

    const scanStartedAt = Date.now();
    setIsJunkDetecting(true);
    setJunkStatus('Waking up offline AI...');
    setJunkProgress({ current: 0, total: filesToScan.length, path: '', junk: 0, nudity: 0, kept: 0, etaSeconds: null });

    const pendingByTag = new Map<string, string[]>();
    const pendingTagsMap = new Map<string, string[]>();
    let totalTaggedCount = 0;
    let totalJunkTagged = 0;
    let totalNudityTagged = 0;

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

      totalTaggedCount += batchTagsMap.size;
      for (const tags of batchTagsMap.values()) {
        if (tags.includes('Nudity')) totalNudityTagged += 1;
        else totalJunkTagged += 1;
      }
      setFiles(prev => prev.map(f => {
        const newTags = batchTagsMap.get(f.path);
        if (newTags) {
          const merged = Array.from(new Set([...(f.tags || []), ...newTags]));
          return { ...f, tags: merged };
        }
        return f;
      }));
    };

    try {
      const paths = filesToScan.map(f => f.path);
      const res = await fetch('/api/junk-detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
        signal: abortController.signal,
      });

      if (!res.ok) {
        throw new Error('Failed to start junk detection');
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
                setJunkStatus(data.message);
              } else if (data.type === 'progress') {
                // Flush tags completed in this 50-image macro-batch right away
                if (pendingTagsMap.size > 0) {
                  await flushPendingTags();
                }
                const current = Number(data.current || 0);
                const total = filesToScan.length;
                const etaSeconds = computeEtaSeconds(scanStartedAt, current, total);

                setJunkProgress({
                  current,
                  total,
                  path: data.path || '',
                  junk: data.junk,
                  nudity: data.nudity,
                  kept: data.kept,
                  batch: data.batch,
                  totalBatches: data.totalBatches,
                  etaSeconds,
                });
                setJunkStatus(`Scanned ${current}/${total} (${Math.round((current / Math.max(1, total)) * 100)}%) • ${formatEta(etaSeconds)}`);
              } else if (data.type === 'result') {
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
                console.error('Junk detect error:', data.message);
              }
            } catch (e) {
              console.error('Error parsing SSE:', e);
            }
          }
        }
      }

      setJunkStatus('Finalizing local tags...');
      await flushPendingTags();

      if (totalTaggedCount > 0) {
        alert(`Scan complete! Tagged ${totalJunkTagged} Junk/Meme files and ${totalNudityTagged} Nudity files locally. Search "Junk", "Meme", or "Nudity" to review them.`);
      } else {
        alert("The AI couldn't find any Junk or Nudity files in this batch. Looks clean!");
      }

    } catch (err: any) {
      if (err?.name === 'AbortError') {
        await flushPendingTags();
        alert(`Stopped scan early. Saved ${totalJunkTagged} Junk/Meme and ${totalNudityTagged} Nudity tags found so far — you can delete & rescan anytime.`);
      } else {
        console.error(err);
        alert("Error during junk detection: " + err.message);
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
      {/* Sidebar */}
      <aside className={`${styles.sidebar} ${showFilters ? styles.sidebarOpen : ''}`}>
        <div className={styles.sidebarHeader}>
          <h2>Filters & Options</h2>
          <button className={styles.sidebarCloseBtn} onClick={() => setShowFilters(false)}>
             <SlidersHorizontal size={18} />
          </button>
        </div>
        
        <div className={styles.sidebarContent}>
          <div className={styles.filtersGroupVertical}>
            <div className={styles.filterItemVertical}>
              <span className={styles.filterLabel}>Type:</span>
              <CustomSelect 
                style={{ width: '100%' }}
                value={types} 
                onChange={val => {
                  setTypes(val);
                  setExtensions(new Set()); 
                }}
                options={[
                  { value: 'all', label: 'All Media' },
                  { value: 'images', label: 'Images Only' },
                  { value: 'videos', label: 'Videos Only' }
                ]}
              />
            </div>
            <div className={styles.filterItemVertical}>
              <span className={styles.filterLabel}>Name Pattern:</span>
              <input 
                type="text" 
                className={styles.filterInput} 
                style={{ width: '100%' }}
                placeholder="%IMG%" 
                value={namePattern}
                onChange={e => setNamePattern(e.target.value)}
              />
            </div>
            <div className={styles.filterItemVertical}>
              <span className={styles.filterLabel}>Size (Min-Max):</span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <div style={{ display: 'flex', flex: 1 }}>
                  <input 
                    type="number" 
                    className={styles.filterInput} 
                    style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0, width: '100%', minWidth: '40px' }}
                    placeholder="Min" 
                    min="0"
                    value={minSize}
                    onChange={e => setMinSize(e.target.value)}
                  />
                  <CustomSelect 
                    value={minSizeUnit} 
                    onChange={val => setMinSizeUnit(val)}
                    options={[
                      { value: 'KB', label: 'KB' },
                      { value: 'MB', label: 'MB' },
                      { value: 'GB', label: 'GB' }
                    ]}
                  />
                </div>
                <div style={{ display: 'flex', flex: 1 }}>
                  <input 
                    type="number" 
                    className={styles.filterInput} 
                    style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0, width: '100%', minWidth: '40px' }}
                    placeholder="Max" 
                    min="0"
                    value={maxSize}
                    onChange={e => setMaxSize(e.target.value)}
                  />
                  <CustomSelect 
                    value={maxSizeUnit} 
                    onChange={val => setMaxSizeUnit(val)}
                    options={[
                      { value: 'KB', label: 'KB' },
                      { value: 'MB', label: 'MB' },
                      { value: 'GB', label: 'GB' }
                    ]}
                  />
                </div>
              </div>
            </div>
          </div>
          
          <div className={styles.filtersGroupVertical} style={{ marginTop: '24px' }}>
            <div className={styles.filterItemVertical}>
              <span className={styles.filterLabel}>Sort By:</span>
              <CustomSelect 
                style={{ width: '100%' }}
                value={sortOrder} 
                onChange={val => setSortOrder(val)}
                options={[
                  { value: 'none', label: 'None (Default Order)' },
                  { value: 'name-asc', label: 'Name (A-Z)' },
                  { value: 'name-desc', label: 'Name (Z-A)' },
                  { value: 'newest', label: 'Newest First' },
                  { value: 'oldest', label: 'Oldest First' },
                  { value: 'largest', label: 'Largest First' },
                  { value: 'smallest', label: 'Smallest First' }
                ]}
              />
            </div>
            <button 
              type="button" 
              className={styles.cancelBtnRed} 
              style={{ marginTop: '8px', padding: '10px' }}
              onClick={clearFilters}
              title="Reset all filters to default"
            >
              Clear Filters
            </button>
          </div>

          {(types === 'images' || types === 'videos') && (
            <div style={{ marginTop: '24px', paddingTop: '16px', borderTop: '1px solid var(--surface-border)' }}>
              <span className={styles.filterLabel} style={{ marginBottom: '12px', display: 'block' }}>
                Include extensions:
              </span>
              <div className={styles.extensionPills}>
                {(types === 'images' ? IMAGE_EXTS : VIDEO_EXTS).map(ext => (
                  <button
                    key={ext}
                    type="button"
                    className={`${styles.extPill} ${extensions.has(ext) ? styles.extPillActive : ''}`}
                    onClick={() => toggleExtension(ext)}
                  >
                    .{ext}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>

      <main className={`${styles.mainContent} ${showFilters ? styles.mainContentShift : ''}`}>
        <header className={`glass-panel ${styles.header}`}>
          <div className={styles.headerContent}>
            <div className={styles.logo}>
              <FolderOpen size={24} className={styles.logoIcon} />
              <h1 style={{ fontSize: '1.25rem' }}>Prism</h1>
            </div>

            <form className={styles.scanForm} onSubmit={handleScan}>
              <div className={styles.inputWrapper}>
                <FolderSearch size={18} className={styles.searchIcon} />
                <input 
                  type="text" 
                  placeholder="Absolute path..."
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  className={styles.input}
                  style={{ padding: '10px 36px', fontSize: '0.9rem' }}
                />
                <button 
                  type="button"
                  className={styles.browseButton}
                  onClick={() => setIsBrowserOpen(true)}
                  title="Browse Folders"
                  style={{ width: '30px', height: '30px' }}
                >
                  <FolderSearch size={16} />
                </button>
              </div>
              
              <button 
                type="submit" 
                className={styles.scanButton}
                disabled={isScanning || !folder.trim()}
                style={{ padding: '10px 16px', fontSize: '0.9rem' }}
              >
                {isScanning ? 'Scanning...' : 'Scan'}
              </button>
            </form>

            {/* Live Tag/Name Search */}
            <div className={styles.searchForm}>
              <div className={styles.inputWrapper}>
                <Search className={styles.searchIcon} size={16} />
                <input
                  type="text"
                  placeholder="Live Search..."
                  className={styles.input}
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  disabled={files.length === 0}
                  style={{ padding: '10px 10px 10px 36px', fontSize: '0.9rem' }}
                />
              </div>
            </div>
            
            <div className={styles.toolbarActions}>
              <button
                type="button"
                className={`${styles.toolbarBtn} ${showFilters ? styles.toolbarBtnActive : ''}`}
                onClick={() => setShowFilters(!showFilters)}
                title="Toggle Sidebar"
              >
                <SlidersHorizontal size={16} />
              </button>
              <button
                type="button"
                className={styles.toolbarBtn}
                onClick={() => setIsOrganizeOpen(true)}
                disabled={files.length === 0}
                title="Auto-Organize Library"
              >
                Organize
              </button>
              <button
                type="button"
                className={styles.toolbarBtnPrimary}
                onClick={handleJunkDetect}
                disabled={sortedFiles.length === 0}
                title={isJunkDetecting ? "Click to stop scan and save progress so far" : "Scan library for memes and junk images using AI"}
              >
                {isJunkDetecting ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className={styles.spinner} style={{ borderColor: 'rgba(255,255,255,0.3)', borderTopColor: 'white', width: '16px', height: '16px', borderWidth: '2px' }}></span>
                    {junkStatus} (Click to Stop)
                  </div>
                ) : (
                  <>
                    <svg fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" style={{ width: '16px', height: '16px' }}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z" />
                    </svg>
                    Detect Junk ✨
                  </>
                )}
              </button>
            </div>
          </div>

          {scanProgress !== null && renderProgressBanner({
            title: 'Scanning Library',
            current: scanProgress.current,
            total: scanProgress.total,
            percentOverride: scanProgress.percent,
            etaSeconds: scanProgress.etaSeconds,
            statusText: scanStatus || 'Scanning files...',
            barGradient: 'linear-gradient(90deg, #16db65, #10b981)',
            stopLabel: isScanning ? 'Stop Scan' : undefined,
            onStop: isScanning && abortController ? () => abortController.abort() : undefined,
          })}

          {trashProgress !== null && renderProgressBanner({
            title: 'Moving to Trash',
            current: trashProgress.current,
            total: trashProgress.total,
            etaSeconds: trashProgress.etaSeconds,
            statusText: trashProgress.path || trashStatus,
            barGradient: 'linear-gradient(90deg, #ef4444, #f97316)',
            badges: [
              { label: `Deleted: ${trashProgress.trashed}`, color: '#34d399', bold: true },
              ...(trashProgress.unlocked > 0 ? [{ label: `Unlocked: ${trashProgress.unlocked}`, color: '#fbbf24', bold: true }] : []),
              ...(trashProgress.skipped > 0 ? [{ label: `Skipped: ${trashProgress.skipped}`, color: '#f87171', bold: true }] : []),
            ],
            stopLabel: isTrashing ? 'Stop' : undefined,
            onStop: isTrashing ? () => trashAbortRef.current?.abort() : undefined,
          })}

          {isJunkDetecting && junkProgress !== null && renderProgressBanner({
            title: 'Offline AI Scan',
            subtitle: junkProgress.batch && junkProgress.totalBatches ? `Batch ${junkProgress.batch}/${junkProgress.totalBatches} (50/batch)` : null,
            current: junkProgress.current,
            total: junkProgress.total,
            etaSeconds: junkProgress.etaSeconds,
            statusText: junkStatus,
            barGradient: 'linear-gradient(90deg, #16db65, #3b82f6)',
            badges: [
              { label: `Junk: ${junkProgress.junk ?? 0}`, color: '#f87171', bold: true },
              { label: `Nudity: ${junkProgress.nudity ?? 0}`, color: '#fbbf24', bold: true },
              { label: `Keep: ${junkProgress.kept ?? 0}`, color: '#34d399' },
            ],
            stopLabel: 'Stop & Save',
            onStop: handleJunkDetect,
          })}
        </header>

      <div className={styles.content}>
        {error && (
          <div className={styles.error}>
            <p>{error}</p>
          </div>
        )}

        {sortedFiles.length > 0 ? (
          <PhotoGrid 
            files={sortedFiles} 
            onTrash={handleTrash} 
            onMoveRequest={(paths) => { setTransferMode('move'); setTransferPaths(paths); }}
            onCopyRequest={(paths) => { setTransferMode('copy'); setTransferPaths(paths); }}
            onTagRequest={(paths) => setTagPaths(paths)}
            onUntagRequest={(paths) => { setUntagPaths(paths); setUntagInput(''); }}
            onRenameRequest={(paths) => setRenamePaths(paths)}
            onSingleTagUpdate={(path, newTags) => {
              setFiles(prev => prev.map(f => f.path === path ? { ...f, tags: newTags } : f));
            }}
            isTrashing={isTrashing}
            sortOrder={sortOrder}
          />
        ) : (
          !isScanning && !error && (
            <div className={styles.welcome}>
              <FolderOpen size={64} className={styles.welcomeIcon} />
              <h2>{files.length === 0 && folder ? 'No files match your filters' : 'Welcome to Prism'}</h2>
              <p>Enter a folder path and adjust filters above to start scanning for media.</p>
            </div>
          )
        )}
      </div>

      <FolderBrowser 
        isOpen={isBrowserOpen} 
        onClose={() => setIsBrowserOpen(false)} 
        onSelect={(path) => {
          setFolder(path);
          setTimeout(() => {
            const form = document.querySelector('form');
            if (form) form.requestSubmit();
          }, 100);
        }} 
      />

      {/* Manual Move/Copy Destination Picker */}
      {transferPaths !== null && (
        <FolderBrowser 
          isOpen={true} 
          onClose={() => setTransferPaths(null)} 
          onSelect={handleTransferConfirm} 
        />
      )}

      {/* Auto-Organize Destination Picker */}
      {isOrganizeDestPickerOpen && (
        <FolderBrowser 
          isOpen={true} 
          onClose={() => setIsOrganizeDestPickerOpen(false)} 
          onSelect={(path) => { setOrganizeDest(path); setIsOrganizeDestPickerOpen(false); }} 
        />
      )}

      {/* Auto-Organize Config Modal */}
      {isOrganizeOpen && (
        <div className={styles.overlay} onClick={() => !isOrganizing && setIsOrganizeOpen(false)}>
          <div className={styles.organizeModal} onClick={e => e.stopPropagation()}>
            <div className={styles.header} style={{ borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
              <h2>Organize Library</h2>
            </div>
            
            <div className={styles.content} style={{ padding: '24px 32px', gap: '24px', display: 'flex', flexDirection: 'column', maxHeight: '70vh', overflowY: 'auto' }}>
              {/* 1. Paths */}
              <div>
                <p style={{ color: '#e4e4e7', marginBottom: '8px', fontSize: '0.95rem', fontWeight: 600 }}>1. Paths</p>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ color: '#a1a1aa', width: '120px', fontSize: '0.9rem' }}>Source:</span>
                  <code style={{ flex: 1, padding: '10px 14px', background: 'rgba(255,255,255,0.05)', borderRadius: '6px', color: '#a1a1aa', border: '1px solid rgba(255,255,255,0.05)', fontSize: '0.9rem', wordBreak: 'break-all' }}>
                    {folder || 'No folder scanned'}
                  </code>
                </div>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                  <span style={{ color: '#a1a1aa', width: '120px', fontSize: '0.9rem' }}>Target:</span>
                  <code style={{ flex: 1, padding: '10px 14px', background: 'rgba(0,0,0,0.4)', borderRadius: '6px', color: organizeDest ? 'white' : '#71717a', border: '1px solid rgba(255,255,255,0.1)', fontSize: '0.9rem', wordBreak: 'break-all' }}>
                    {organizeDest || 'Select a destination'}
                  </code>
                  <button className={styles.extPill} style={{ padding: '8px 16px' }} onClick={() => setIsOrganizeDestPickerOpen(true)} disabled={isOrganizing}>
                    Browse
                  </button>
                </div>
              </div>

              {/* 2. Operation Mode */}
              <div>
                <p style={{ color: '#e4e4e7', marginBottom: '12px', fontSize: '0.95rem', fontWeight: 600 }}>2. Operation Mode</p>
                <div style={{ display: 'flex', gap: '16px', flexDirection: 'column' }}>
                  <CustomSelect 
                    style={{ width: '100%' }}
                    value={organizeAction} 
                    onChange={val => setOrganizeAction(val)} 
                    disabled={isOrganizing}
                    options={[
                      { value: 'move', label: 'Move Files (Delete originals after transfer)' },
                      { value: 'copy', label: 'Copy Files (Keep originals)' }
                    ]}
                  />
                  
                  <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <span style={{ color: '#a1a1aa', minWidth: '140px', fontSize: '0.9rem' }}>Duplicate Handling:</span>
                    <CustomSelect 
                      style={{ flex: 1 }}
                      value={organizeDupAction} 
                      onChange={val => setOrganizeDupAction(val)} 
                      disabled={isOrganizing}
                      options={[
                        { value: 'rename', label: 'Rename (Append custom string)' },
                        { value: 'skip', label: 'Skip (Keep existing target)' },
                        { value: 'overwrite', label: 'Overwrite (Replace existing target)' }
                      ]}
                    />
                    {organizeDupAction === 'rename' && (
                      <input 
                        type="text" 
                        className={styles.filterInput}
                        style={{ width: '80px', padding: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '6px' }}
                        value={organizeDupAppend}
                        onChange={e => setOrganizeDupAppend(e.target.value)}
                        placeholder="_1"
                        disabled={isOrganizing}
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* 3. Folder Structure */}
              <div>
                <p style={{ color: '#e4e4e7', marginBottom: '12px', fontSize: '0.95rem', fontWeight: 600 }}>3. Folder Structure</p>
                <div className={styles.radioList}>
                  {[
                    { id: 'timeline_basic', title: 'Timeline Basic', example: '/2026/file.jpg' },
                    { id: 'timeline_standard', title: 'Timeline Standard', example: '/2026/01-Jan/file.jpg' },
                    { id: 'timeline_deep', title: 'Timeline Deep', example: '/2026/01-Jan/2026-01-15/file.jpg' },
                    { id: 'media', title: 'Media Type', example: '/Photos/2026/file.jpg' },
                    { id: 'custom', title: 'Custom', example: '{YYYY}/{MM}-{MonthName}/{FileName}' }
                  ].map(tmpl => (
                    <div 
                      key={tmpl.id}
                      className={`${styles.radioOption} ${organizeTemplate === tmpl.id ? styles.radioOptionActive : ''}`} 
                      onClick={() => !isOrganizing && setOrganizeTemplate(tmpl.id)}
                    >
                      <div style={{ width: '18px', height: '18px', borderRadius: '50%', border: organizeTemplate === tmpl.id ? '5px solid var(--primary)' : '1px solid rgba(255,255,255,0.3)', transition: 'all 0.2s' }} />
                      <span className={styles.radioLabel}>{tmpl.title}</span>
                      {tmpl.id === 'custom' && organizeTemplate === 'custom' ? (
                        <input 
                          type="text" 
                          className={styles.filterInput}
                          style={{ flex: 1, padding: '4px 8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '4px', fontSize: '0.85rem' }}
                          value={organizeCustomTemplate}
                          onChange={e => setOrganizeCustomTemplate(e.target.value)}
                          onClick={e => e.stopPropagation()}
                        />
                      ) : (
                        <span className={styles.radioExample}>{tmpl.example}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* 4. Edge Cases */}
              <div>
                <p style={{ color: '#e4e4e7', marginBottom: '12px', fontSize: '0.95rem', fontWeight: 600 }}>4. Edge Cases</p>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                  <span style={{ color: '#a1a1aa', fontSize: '0.9rem' }}>Date Logic:</span>
                  <CustomSelect 
                    style={{ flex: 1 }}
                    value={organizeDateLogic} 
                    onChange={val => setOrganizeDateLogic(val)} 
                    disabled={isOrganizing}
                    options={[
                      { value: 'exif_fallback_ctime', label: 'Use EXIF Creation Date (Fallback to File Date)' },
                      { value: 'ctime_only', label: 'Use File Creation Date Only (Faster)' }
                    ]}
                  />
                </div>
              </div>

              {/* Dry Run / Progress area */}
              {dryRunLogs !== null ? (
                <div className={styles.dryRunContainer}>
                  {dryRunLogs.length === 0 ? (
                    <div style={{ color: '#a1a1aa' }}>Simulating...</div>
                  ) : (
                    dryRunLogs.map((log, i) => (
                      <div key={i} className={styles.dryRunLine}>
                        <span className={log.action === 'SKIP' ? styles.dryRunSkip : log.action === 'MOVE' ? styles.dryRunMove : styles.dryRunCopy}>
                          [{log.action}]
                        </span> {log.old} → {log.new}
                      </div>
                    ))
                  )}
                </div>
              ) : isOrganizing && organizeProgress && (
                <div className={styles.progressContainer} style={{ margin: '8px 0 0 0' }}>
                  <div className={styles.progressBar} style={{ width: `${organizeProgress.percent}%` }} />
                  <div className={styles.progressText}>
                    Processing {organizeProgress.processed} of {organizeProgress.total} ({organizeProgress.percent}%)
                  </div>
                </div>
              )}
            </div>

            <div className={styles.footer} style={{ display: 'flex', justifyContent: 'flex-end', gap: '16px', borderTop: '1px solid rgba(255,255,255,0.1)', padding: '16px 32px' }}>
              {isOrganizing ? (
                <button 
                  className={styles.toolbarBtn} 
                  style={{ background: 'rgba(239, 68, 68, 0.2)', color: '#fca5a5', borderColor: 'var(--danger)' }}
                  onClick={() => organizeAbortController?.abort()}
                >
                  Stop Engine
                </button>
              ) : (
                <>
                  <button className={styles.toolbarBtn} style={{ background: 'rgba(255,255,255,0.05)', marginRight: 'auto' }} onClick={() => startOrganize(true)}>
                    Preview Changes (Dry Run)
                  </button>
                  <button className={styles.cancelBtnRed} onClick={() => { setIsOrganizeOpen(false); setDryRunLogs(null); }}>Cancel</button>
                  <button className={styles.toolbarBtnPrimary} style={{ padding: '10px 24px' }} onClick={() => startOrganize(false)}>
                    Start Organizing {files.length} Files
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tag Modal */}
      {tagPaths !== null && (
        <div className={styles.overlay} onClick={() => setTagPaths(null)}>
          <div className={`glass-panel ${styles.modal}`} onClick={e => e.stopPropagation()} style={{ width: '450px', padding: '32px' }}>
            <h2 style={{ fontSize: '1.5rem', marginBottom: '8px', color: 'white' }}>Batch Tag ({tagPaths.length} items)</h2>
            <p style={{ color: '#a1a1aa', fontSize: '0.95rem', marginBottom: '24px' }}>Embed EXIF/IPTC Keywords directly into the files.</p>
            
            <input 
              type="text" 
              className={styles.filterInput}
              style={{ width: '100%', padding: '14px', fontSize: '1rem', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px' }}
              placeholder="e.g. Birthday, Trek, Dinner Date (comma separated)"
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              autoFocus
            />
            
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '32px' }}>
              <button className={styles.cancelBtnRed} onClick={() => setTagPaths(null)}>Cancel</button>
              <button className={styles.toolbarBtnPrimary} style={{ padding: '10px 24px', borderRadius: '8px' }} onClick={handleTagSubmit} disabled={isTrashing || !tagInput.trim()}>
                {isTrashing ? 'Applying...' : 'Apply Tags'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Untag Modal */}
      {untagPaths !== null && (() => {
        const selectedSet = new Set(untagPaths);
        const existingTags = Array.from(new Set(
          files.filter(f => selectedSet.has(f.path)).flatMap(f => f.tags || [])
        ));
        const activeList = untagInput.split(',').map(t => t.trim()).filter(Boolean);
        const activeLower = new Set(activeList.map(t => t.toLowerCase()));
        const toggleChip = (tag: string) => {
          if (activeLower.has(tag.toLowerCase())) {
            setUntagInput(activeList.filter(t => t.toLowerCase() !== tag.toLowerCase()).join(', '));
          } else {
            setUntagInput([...activeList, tag].join(', '));
          }
        };
        return (
          <div className={styles.overlay} onClick={() => setUntagPaths(null)}>
            <div className={`glass-panel ${styles.modal}`} onClick={e => e.stopPropagation()} style={{ width: '450px', padding: '32px' }}>
              <h2 style={{ fontSize: '1.5rem', marginBottom: '8px', color: 'white' }}>Batch Untag ({untagPaths.length} items)</h2>
              <p style={{ color: '#a1a1aa', fontSize: '0.95rem', marginBottom: '16px' }}>Select or enter EXIF/IPTC tags to remove from the selected files.</p>

              {existingTags.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' }}>
                  {existingTags.map(tag => {
                    const selected = activeLower.has(tag.toLowerCase());
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleChip(tag)}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '999px',
                          fontSize: '0.85rem',
                          cursor: 'pointer',
                          border: selected ? '1px solid #ef4444' : '1px solid rgba(255,255,255,0.18)',
                          background: selected ? 'rgba(239, 68, 68, 0.22)' : 'rgba(255,255,255,0.06)',
                          color: selected ? '#fca5a5' : '#e4e4e7',
                        }}
                      >
                        {selected ? `✕ ${tag}` : tag}
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                type="text"
                className={styles.filterInput}
                style={{ width: '100%', padding: '14px', fontSize: '1rem', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px' }}
                placeholder="e.g. Junk, Meme, SocialMedia (comma separated)"
                value={untagInput}
                onChange={e => setUntagInput(e.target.value)}
                autoFocus
              />

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '32px' }}>
                <button className={styles.cancelBtnRed} onClick={() => setUntagPaths(null)}>Cancel</button>
                <button className={styles.toolbarBtnPrimary} style={{ padding: '10px 24px', borderRadius: '8px' }} onClick={handleUntagSubmit} disabled={isTrashing || !untagInput.trim()}>
                  {isTrashing ? 'Removing...' : 'Remove Tags'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Rename Modal */}
      {renamePaths !== null && (
        <div className={styles.overlay} onClick={() => setRenamePaths(null)}>
          <div className={`glass-panel ${styles.modal}`} onClick={e => e.stopPropagation()} style={{ width: '480px', padding: '32px' }}>
            <h2 style={{ fontSize: '1.5rem', marginBottom: '24px', color: 'white' }}>Batch Rename ({renamePaths.length} items)</h2>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div>
                <label style={{ display: 'block', color: '#a1a1aa', fontSize: '0.95rem', marginBottom: '8px' }}>Base Keyword</label>
                <input 
                  type="text" 
                  className={styles.filterInput}
                  style={{ width: '100%', padding: '14px', fontSize: '1rem', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px' }}
                  placeholder="e.g. GrandmaBirthday"
                  value={renameBase}
                  onChange={e => setRenameBase(e.target.value)}
                  autoFocus
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', fontSize: '0.95rem', color: '#e4e4e7' }}>
                <input 
                  type="checkbox" 
                  checked={renameAddDate}
                  onChange={e => setRenameAddDate(e.target.checked)}
                  style={{ width: '18px', height: '18px', accentColor: 'var(--primary)', cursor: 'pointer' }}
                />
                Prepend EXIF Date (YYMMDD_)
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', fontSize: '0.95rem', color: '#e4e4e7' }}>
                <input 
                  type="checkbox" 
                  checked={renameCapitalize}
                  onChange={e => setRenameCapitalize(e.target.checked)}
                  style={{ width: '18px', height: '18px', accentColor: 'var(--primary)', cursor: 'pointer' }}
                />
                Format Name (CamelCase, strip special chars)
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '32px' }}>
              <button className={styles.cancelBtnRed} onClick={() => setRenamePaths(null)}>Cancel</button>
              <button className={styles.toolbarBtnPrimary} style={{ padding: '10px 24px', borderRadius: '8px' }} onClick={handleRenameSubmit} disabled={isTrashing || !renameBase.trim()}>
                {isTrashing ? 'Renaming...' : 'Rename Files'}
              </button>
            </div>
          </div>
        </div>
      )}

      </main>
    </div>
  );
}
