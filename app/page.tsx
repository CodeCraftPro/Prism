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
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [scanStatus, setScanStatus] = useState<string>('');
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  
  const [isJunkDetecting, setIsJunkDetecting] = useState(false);
  const [junkProgress, setJunkProgress] = useState<{current: number, total: number, path: string} | null>(null);
  const [junkStatus, setJunkStatus] = useState<string>('');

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

    setIsScanning(true);
    setError('');
    setScanProgress(0);
    setScanStatus('Starting scan...');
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
              } else if (data.type === 'progress') {
                setScanProgress(data.percent);
                setScanStatus(`Scanning ${data.processed} of ${data.totalFiles}`);
              } else if (data.type === 'batch') {
                setFiles(prev => [...prev, ...data.files]);
              } else if (data.type === 'done') {
                setScanProgress(100);
                setScanStatus('Done!');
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
        // Silently handle abort
      } else {
        setError(err.message);
      }
    } finally {
      setIsScanning(false);
      setAbortController(null);
      setTimeout(() => {
        setScanProgress(null);
        setScanStatus('');
      }, 1500); // Disappear after 1.5s
    }
  };

  const handleTrash = async (paths: string[]) => {
    if (paths.length === 0) return;
    setIsTrashing(true);
    
    try {
      const res = await fetch('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths })
      });
      
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to trash files');
      
      setFiles(prev => prev.filter(p => !paths.includes(p.path)));
    } catch (err: any) {
      alert(`Error moving to trash: ${err.message}`);
    } finally {
      setIsTrashing(false);
    }
  };

  const handleUnmarkJunk = async (paths: string[]) => {
    setIsTrashing(true);
    try {
      const res = await fetch('/api/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths, tags: ['Junk'], mode: 'remove' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unmark junk');
      
      // Update local state by removing the "Junk" tag from affected files
      setFiles(prev => prev.map(p => {
        if (paths.includes(p.path)) {
          return {
            ...p,
            tags: (p.tags || []).filter(t => t.toLowerCase() !== 'junk')
          };
        }
        return p;
      }));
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
    // Only scan files that aren't already marked as Junk to save time
    const filesToScan = sortedFiles.filter(f => !f.tags?.includes('Junk') && !f.tags?.includes('junk'));
    if (filesToScan.length === 0) {
      alert("No files to scan or all files are already marked as junk.");
      return;
    }

    setIsJunkDetecting(true);
    setJunkStatus('Waking up AI...');
    setJunkProgress({ current: 0, total: filesToScan.length, path: '' });

    try {
      const paths = filesToScan.map(f => f.path);
      const res = await fetch('/api/junk-detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
      });

      if (!res.ok) {
        throw new Error('Failed to start junk detection');
      }
      
      if (!res.body) throw new Error('ReadableStream not supported');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const detectedJunkPaths: string[] = [];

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
                setJunkProgress({ current: data.current, total: filesToScan.length, path: data.path });
                setJunkStatus(`Analyzing with AI... ${data.current}/${filesToScan.length}`);
              } else if (data.type === 'result') {
                if (data.isJunk) {
                  detectedJunkPaths.push(data.path);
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

      setJunkStatus('Tagging detected junk files...');
      
      if (detectedJunkPaths.length > 0) {
        // Tag all detected junk files with "Junk" using the append API
        await fetch('/api/tag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths: detectedJunkPaths, tags: ['Junk'], mode: 'append' })
        });
        
        // Update UI state
        setFiles(prev => prev.map(f => {
          if (detectedJunkPaths.includes(f.path)) {
            const merged = Array.from(new Set([...(f.tags || []), 'Junk']));
            return { ...f, tags: merged };
          }
          return f;
        }));
        alert(`Successfully found and tagged ${detectedJunkPaths.length} junk files! You can now search for "Junk" to view them.`);
      } else {
        alert("The AI couldn't find any junk files in this batch. Looks clean!");
      }

    } catch (err: any) {
      console.error(err);
      alert("Error during junk detection: " + err.message);
    } finally {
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
              <h1 style={{ fontSize: '1.25rem' }}>Picasa</h1>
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
                disabled={isJunkDetecting || sortedFiles.length === 0}
                title="Detect and clean junk images using AI"
              >
                {isJunkDetecting ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className={styles.spinner} style={{ borderColor: 'rgba(255,255,255,0.3)', borderTopColor: 'white', width: '16px', height: '16px', borderWidth: '2px' }}></span>
                    {junkStatus}
                  </div>
                ) : (
                  <>
                    <svg fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" style={{ width: '16px', height: '16px' }}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z" />
                    </svg>
                    Clean Junk ✨
                  </>
                )}
              </button>
            </div>
          </div>

          {scanProgress !== null && (
            <div className={styles.inlineProgressContainer} style={{ marginTop: '16px' }}>
              <div className={styles.smallStatusText}>{scanStatus}</div>
              <div className={styles.smallCircularProgress}>
                <svg width="56" height="56" viewBox="0 0 56 56" style={{ position: 'absolute' }}>
                  <circle cx="28" cy="28" r="22" fill="transparent" stroke="#222" strokeWidth="4" />
                  <circle 
                    cx="28" cy="28" r="22" 
                    fill="transparent" 
                    stroke="#16db65" 
                    strokeWidth="4" 
                    strokeDasharray={2 * Math.PI * 22}
                    strokeDashoffset={(2 * Math.PI * 22) - (scanProgress / 100) * (2 * Math.PI * 22)}
                    strokeLinecap="round"
                    className={styles.glowCircleSmall}
                    style={{ transition: 'stroke-dashoffset 0.2s ease-out' }}
                    transform="rotate(-90 28 28)"
                  />
                </svg>
                <div className={styles.smallProgressText}>{scanProgress}%</div>
              </div>
            </div>
          )}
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
            onUnmarkJunkRequest={handleUnmarkJunk}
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
              <h2>{files.length === 0 && folder ? 'No files match your filters' : 'Welcome to Picasa Local'}</h2>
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
