import React, { useState, memo, useCallback, useEffect, useMemo, useRef } from 'react';
import Selecto from 'react-selecto';
import { Trash2, Film, CheckCircle2, Info, X, ExternalLink, FolderOutput, Copy, Tag, Edit3, Sparkles, CheckSquare } from 'lucide-react';
import styles from './PhotoGrid.module.css';

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  createdMs?: number;
  width?: number;
  height?: number;
  quality?: 'Very Poor' | 'Poor' | 'Fair' | 'Good' | 'Excellent';
  tags?: string[];
}

const QUALITY_BADGE_COLORS: Record<string, { bg: string; fg: string }> = {
  'Very Poor': { bg: 'rgba(239, 68, 68, 0.78)', fg: '#fff' },
  'Poor': { bg: 'rgba(249, 115, 22, 0.78)', fg: '#fff' },
  'Fair': { bg: 'rgba(234, 179, 8, 0.78)', fg: '#111827' },
  'Good': { bg: 'rgba(59, 130, 246, 0.78)', fg: '#fff' },
  'Excellent': { bg: 'rgba(16, 185, 129, 0.78)', fg: '#fff' },
};

interface PhotoGridProps {
  files: FileInfo[];
  onTrash: (paths: string[]) => void;
  onMoveRequest: (paths: string[]) => void;
  onCopyRequest: (paths: string[]) => void;
  onTagRequest: (paths: string[]) => void;
  onUntagRequest: (paths: string[]) => void;
  onRenameRequest: (paths: string[]) => void;
  onSingleTagUpdate?: (path: string, newTags: string[]) => void;
  isTrashing: boolean;
  isTagging?: boolean;
  permanentDelete?: boolean;
  onTogglePermanentDelete?: () => void;
  sortOrder: string;
}

function formatBytes(bytes: number, decimals = 2) {
  if (!+bytes) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

const PhotoItem = memo(({ 
  file, 
  isSelected, 
  isVideo, 
  onPreview 
}: { 
  file: FileInfo, 
  isSelected: boolean, 
  isVideo: boolean, 
  onPreview: (f: FileInfo) => void 
}) => {
  return (
    <div 
      data-path={file.path}
      className={`photo-item ${styles.item} ${isSelected ? styles.selected : ''}`}
    >
      <div className={styles.mediaWrapper}>
        {isVideo ? (
          <>
            <video 
              src={`/api/image?path=${encodeURIComponent(file.path)}`} 
              preload="none"
              muted
              loop
              className={styles.image}
              onMouseOver={(e) => (e.target as HTMLVideoElement).play().catch(() => {})}
              onMouseOut={(e) => {
                const v = e.target as HTMLVideoElement;
                v.pause();
              }}
            />
            <div style={{ position: 'absolute', bottom: '12px', left: '12px', background: 'rgba(0,0,0,0.6)', padding: '6px', borderRadius: '50%', pointerEvents: 'none', zIndex: 10 }}>
              <Film size={16} color="white" />
            </div>
          </>
        ) : (
          <img 
            src={`/api/image?path=${encodeURIComponent(file.path)}&thumbnail=true`} 
            alt={file.path.split('/').pop()} 
            loading="lazy"
            decoding="async"
            className={styles.image}
          />
        )}
        
        {file.tags && file.tags.length > 0 && (
          <div className={styles.tagIndicator} title={`Tags: ${file.tags.join(', ')}`}>
            <Tag size={12} />
          </div>
        )}

        {!isVideo && file.quality && (
          <div
            style={{
              position: 'absolute',
              bottom: '8px',
              left: '8px',
              padding: '2px 7px',
              borderRadius: '6px',
              fontSize: '0.68rem',
              fontWeight: 600,
              pointerEvents: 'none',
              zIndex: 9,
              background: QUALITY_BADGE_COLORS[file.quality]?.bg || 'rgba(0,0,0,0.65)',
              color: QUALITY_BADGE_COLORS[file.quality]?.fg || '#fff',
              backdropFilter: 'blur(4px)',
            }}
            title={`Image Quality: ${file.quality}`}
          >
            {file.quality}
          </div>
        )}

        <div className={`${styles.checkOverlay} ${isSelected ? styles.checkVisible : ''}`}>
          <CheckCircle2 size={24} color="white" fill="#4f46e5" />
        </div>

        <button 
          className={`${styles.infoButton} ignore-selecto`}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onPreview(file);
          }}
          onMouseDown={(e) => e.stopPropagation()}
          title="Preview & Info"
        >
          <Info size={16} />
        </button>
      </div>
    </div>
  );
});
PhotoItem.displayName = 'PhotoItem';

export default function PhotoGrid({ files, onTrash, onMoveRequest, onCopyRequest, onTagRequest, onUntagRequest, onRenameRequest, onSingleTagUpdate, isTrashing, isTagging = false, permanentDelete = false, onTogglePermanentDelete, sortOrder }: PhotoGridProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [multiSelect, setMultiSelect] = useState(false);
  const [previewFile, setPreviewFile] = useState<FileInfo | null>(null);
  const [imgDimensions, setImgDimensions] = useState<{w: number, h: number} | null>(null);
  const [editingTags, setEditingTags] = useState(false);
  const [tagEditValue, setTagEditValue] = useState('');
  const [isSavingTags, setIsSavingTags] = useState(false);
  const [visibleCount, setVisibleCount] = useState(200);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const selectoRef = useRef<Selecto | null>(null);

  useEffect(() => {
    setVisibleCount(200);
  }, [files, sortOrder]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleCount >= files.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(files.length, prev + 200));
        }
      },
      { rootMargin: '600px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, files.length]);

  const groupedFiles = useMemo(() => {
    const isModifiedSort = sortOrder === 'modified-newest' || sortOrder === 'modified-oldest';
    const isCreatedSort = sortOrder === 'newest' || sortOrder === 'oldest';
    if (!isCreatedSort && !isModifiedSort) {
      return [{ groupName: '', files: files.slice(0, visibleCount), maxTime: 0 }];
    }

    const groups = new Map<string, FileInfo[]>();
    const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' });
    const getTime = (f: FileInfo) => (isModifiedSort ? f.mtimeMs : (f.createdMs ?? f.mtimeMs));

    files.forEach(file => {
      const monthYear = formatter.format(new Date(getTime(file)));
      if (!groups.has(monthYear)) {
        groups.set(monthYear, []);
      }
      groups.get(monthYear)!.push(file);
    });

    const isOldest = sortOrder === 'oldest' || sortOrder === 'modified-oldest';
    const sortedGroups = Array.from(groups.entries()).map(([groupName, groupFiles]) => {
      const maxTime = Math.max(...groupFiles.map(getTime));
      return { groupName, files: groupFiles, maxTime };
    }).sort((a, b) => isOldest ? a.maxTime - b.maxTime : b.maxTime - a.maxTime);

    let remaining = visibleCount;
    const windowed: { groupName: string, files: FileInfo[], maxTime: number }[] = [];
    for (const grp of sortedGroups) {
      if (remaining <= 0) break;
      const slice = grp.files.slice(0, remaining);
      windowed.push({ ...grp, files: slice });
      remaining -= slice.length;
    }
    return windowed;
  }, [files, sortOrder, visibleCount]);
  
  const handleSelect = useCallback((e: any) => {
    setSelected(prev => {
      if (!multiSelect) {
        const next = new Set<string>();
        e.selected.forEach((el: HTMLElement) => {
          if (el.dataset.path) next.add(el.dataset.path);
        });
        return next;
      }
      const next = new Set(prev);
      e.added.forEach((el: HTMLElement) => {
        if (el.dataset.path) next.add(el.dataset.path);
      });
      e.removed.forEach((el: HTMLElement) => {
        if (el.dataset.path) next.delete(el.dataset.path);
      });
      return next;
    });
  }, [multiSelect]);

  const syncSelectoTargets = useCallback((nextSet: Set<string>) => {
    if (!selectoRef.current) return;
    const domTargets = Array.from(document.querySelectorAll<HTMLElement>('.photo-item')).filter(
      el => el.dataset.path && nextSet.has(el.dataset.path)
    );
    selectoRef.current.setSelectedTargets(domTargets);
  }, []);

  const isVideo = useCallback((path: string) => {
    const ext = path.split('.').pop()?.toLowerCase();
    return ['mp4', 'mov', 'avi', 'mkv'].includes(ext || '');
  }, []);

  const handlePreview = useCallback((file: FileInfo) => {
    setPreviewFile(file);
    setImgDimensions(null); // Reset dimensions on new preview
    setEditingTags(false);
    setTagEditValue(file.tags ? file.tags.join(', ') : '');
  }, []);

  const handleTrash = useCallback(() => {
    onTrash(Array.from(selected));
    setSelected(new Set());
  }, [onTrash, selected]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if user is typing in an input or textarea
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (previewFile) {
        if (e.key === 'Escape') {
          setPreviewFile(null);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          const currentIndex = files.findIndex(f => f.path === previewFile.path);
          if (currentIndex !== -1) {
            const nextIndex = e.key === 'ArrowRight' ? currentIndex + 1 : currentIndex - 1;
            if (nextIndex >= 0 && nextIndex < files.length) {
              handlePreview(files[nextIndex]);
            }
          }
        }
      } else {
        if (e.key === 'Escape') {
          setSelected(new Set());
          syncSelectoTargets(new Set());
        } else if (e.key === ' ' && !e.ctrlKey && !e.metaKey) {
          e.preventDefault(); // Prevent page scroll on space
          if (selected.size > 0) {
            const firstSelectedPath = Array.from(selected)[0];
            const file = files.find(f => f.path === firstSelectedPath);
            if (file) handlePreview(file);
          } else if (files.length > 0) {
            // Preview the very first file if nothing is selected
            handlePreview(files[0]);
          }
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size > 0 && !isTrashing) {
          handleTrash();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [previewFile, files, selected, handleTrash, handlePreview, isTrashing]);

  if (files.length === 0) {
    return (
      <div className={styles.emptyState}>
        <p>No images or videos found for these filters.</p>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', padding: '0 16px' }}>
        <h3 style={{ fontSize: '1.1rem', fontWeight: '500', color: 'rgba(255,255,255,0.8)' }}>
          {files.length} Item{files.length !== 1 ? 's' : ''}
        </h3>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            className={styles.actionBtn}
            style={multiSelect ? {
              background: 'rgba(79, 70, 229, 0.35)',
              borderColor: '#818cf8',
              color: '#fff',
            } : undefined}
            onClick={() => {
              const nextMode = !multiSelect;
              setMultiSelect(nextMode);
              syncSelectoTargets(selected);
            }}
            title="Toggle Multi-Select mode: click items to add/remove individually or drag-select without clearing existing selection"
          >
            <CheckSquare size={16} />
            Multi-Select: {multiSelect ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => {
              if (selected.size === files.length) {
                const empty = new Set<string>();
                setSelected(empty);
                syncSelectoTargets(empty);
              } else {
                const allSet = new Set(files.map(f => f.path));
                setSelected(allSet);
                setMultiSelect(true);
                syncSelectoTargets(allSet);
              }
            }}
          >
            <CheckCircle2 size={16} />
            {selected.size === files.length ? 'Deselect All' : 'Select All'}
          </button>
        </div>
      </div>
      <Selecto
        ref={selectoRef}
        dragContainer={".photo-grid"}
        selectableTargets={[".photo-item"]}
        hitRate={10}
        selectByClick={true}
        selectFromInside={true}
        continueSelect={multiSelect}
        toggleContinueSelect={[["shift"], ["meta"], ["ctrl"]]}
        onSelect={handleSelect}
        dragCondition={(e) => {
          if (e.inputEvent.target.closest('.ignore-selecto')) return false;
          return true;
        }}
        scrollOptions={
          typeof window !== 'undefined' 
            ? {
                container: document.body,
                threshold: 60,
                throttleTime: 30,
              }
            : undefined
        }
        onScroll={(e) => {
          if (typeof window !== 'undefined') {
            window.scrollBy(e.direction[0] * 15, e.direction[1] * 15);
          }
        }}
      />
      
      {/* Floating Action Bar */}
      <div className={`glass-panel ${styles.actionBar} ${selected.size > 0 ? styles.actionBarVisible : ''}`}>
        <span className={styles.selectionCount}>{selected.size} items selected</span>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button 
            className={styles.actionBtn}
            onClick={() => onTagRequest(Array.from(selected))}
            disabled={isTagging}
          >
            <Tag size={18} />
            Tag
          </button>
          <button 
            className={styles.actionBtn}
            onClick={() => onRenameRequest(Array.from(selected))}
          >
            <Edit3 size={18} />
            Rename
          </button>
          <button 
            className={styles.actionBtn}
            onClick={() => {
              onCopyRequest(Array.from(selected));
            }}
          >
            <Copy size={18} />
            Copy
          </button>
          <button 
            className={styles.actionBtn}
            onClick={() => {
              onMoveRequest(Array.from(selected));
            }}
          >
            <FolderOutput size={18} />
            Move
          </button>
          <button 
            className={styles.actionBtn}
            onClick={() => {
              onUntagRequest(Array.from(selected));
            }}
            disabled={isTagging}
          >
            <Sparkles size={18} />
            Untag
          </button>
          {onTogglePermanentDelete && (
            <button
              type="button"
              className={styles.actionBtn}
              style={permanentDelete ? {
                background: 'rgba(220, 38, 38, 0.35)',
                borderColor: '#ef4444',
                color: '#fecaca',
              } : undefined}
              onClick={onTogglePermanentDelete}
              title="When ON, Delete bypasses Recycle Bin / Trash and deletes permanently at OS speed"
            >
              {permanentDelete ? 'Perm Delete: ON' : 'Perm Delete: OFF'}
            </button>
          )}
          <button 
            className={styles.dangerButton}
            onClick={handleTrash}
            disabled={isTrashing}
          >
            <Trash2 size={18} />
            {isTrashing
              ? (permanentDelete ? 'Deleting...' : 'Moving...')
              : (permanentDelete ? 'Delete Permanently' : 'Trash')}
          </button>
        </div>
      </div>

      <div className={`photo-grid ${styles.gridContainer}`}>
        {groupedFiles.map((group: { groupName: string, files: FileInfo[], maxTime: number }) => (
          <div key={group.groupName || 'all'} className={group.groupName ? styles.timelineGroup : ''}>
            {group.groupName && (
              <div className={styles.stickyHeader}>
                <h3>{group.groupName}</h3>
              </div>
            )}
            <div className={styles.grid}>
              {group.files.map((file: FileInfo) => (
                <PhotoItem 
                  key={file.path}
                  file={file}
                  isSelected={selected.has(file.path)}
                  isVideo={isVideo(file.path)}
                  onPreview={handlePreview}
                />
              ))}
            </div>
          </div>
        ))}
        {visibleCount < files.length && (
          <div ref={sentinelRef} style={{ height: '48px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#71717a', fontSize: '0.85rem' }}>
            Loading more ({visibleCount} / {files.length})...
          </div>
        )}
      </div>

      {/* Fullscreen Preview Modal */}
      {previewFile && (
        <div className={styles.previewOverlay} onClick={() => setPreviewFile(null)}>
          <div className={`glass-panel ${styles.previewModal}`} onClick={e => e.stopPropagation()}>
            <button className={styles.previewClose} onClick={() => setPreviewFile(null)}>
              <X size={24} />
            </button>
            <div className={styles.previewContent}>
              {isVideo(previewFile.path) ? (
                <video 
                  src={`/api/image?path=${encodeURIComponent(previewFile.path)}`}
                  controls
                  autoPlay
                  className={styles.previewMedia}
                  onLoadedMetadata={(e) => {
                    const video = e.target as HTMLVideoElement;
                    setImgDimensions({ w: video.videoWidth, h: video.videoHeight });
                  }}
                />
              ) : (
                <img 
                  src={`/api/image?path=${encodeURIComponent(previewFile.path)}`}
                  alt="Preview"
                  className={styles.previewMedia}
                  onLoad={(e) => {
                    const img = e.target as HTMLImageElement;
                    setImgDimensions({ w: img.naturalWidth, h: img.naturalHeight });
                  }}
                />
              )}
            </div>
            <div className={styles.previewInfo}>
              <div className={styles.previewInfoRow}>
                <span className={styles.previewInfoLabel}>File Path:</span>
                <span className={styles.previewPathText}>{previewFile.path}</span>
              </div>
              <div className={styles.previewInfoRow}>
                <span className={styles.previewInfoLabel}>Directory:</span>
                <span className={styles.previewPathText}>{previewFile.path.substring(0, previewFile.path.lastIndexOf('/'))}</span>
              </div>
              <div className={styles.previewInfoRow}>
                <span className={styles.previewInfoLabel}>Size:</span>
                <span className={styles.previewPathText}>{formatBytes(previewFile.size)}</span>
              </div>
              <div className={styles.previewInfoRow}>
                <span className={styles.previewInfoLabel}>Creation Date:</span>
                <span className={styles.previewPathText}>{new Date(previewFile.createdMs ?? previewFile.mtimeMs).toLocaleString()}</span>
              </div>
              <div className={styles.previewInfoRow}>
                <span className={styles.previewInfoLabel}>Date Modified:</span>
                <span className={styles.previewPathText}>{new Date(previewFile.mtimeMs).toLocaleString()}</span>
              </div>
              {previewFile.quality && (
                <div className={styles.previewInfoRow}>
                  <span className={styles.previewInfoLabel}>Quality:</span>
                  <span className={styles.previewPathText}>{previewFile.quality}</span>
                </div>
              )}
              {imgDimensions && (
                <div className={styles.previewInfoRow}>
                  <span className={styles.previewInfoLabel}>Dimensions:</span>
                  <span className={styles.previewPathText}>{imgDimensions.w} x {imgDimensions.h}</span>
                </div>
              )}
              <div className={styles.previewInfoRow} style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                <span className={styles.previewInfoLabel}>Tags:</span>
                {editingTags ? (
                  <div style={{ display: 'flex', gap: '8px', width: '100%', marginTop: '8px' }}>
                    <input 
                      type="text" 
                      value={tagEditValue}
                      onChange={e => setTagEditValue(e.target.value)}
                      style={{ flex: 1, padding: '8px', borderRadius: '4px', background: 'rgba(0,0,0,0.5)', border: '1px solid var(--surface-border)', color: 'white', fontSize: '0.9rem' }}
                      disabled={isSavingTags}
                      placeholder="e.g. Birthday, Trek"
                      autoFocus
                    />
                    <button 
                      className={styles.selectBtn} 
                      style={{ padding: '8px 12px', fontSize: '0.85rem' }}
                      onClick={async () => {
                        setIsSavingTags(true);
                        const newTags = tagEditValue.split(',').map(t => t.trim()).filter(Boolean);
                        try {
                          await fetch('/api/tag', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ paths: [previewFile.path], tags: newTags })
                          });
                          if (onSingleTagUpdate) onSingleTagUpdate(previewFile.path, newTags);
                          setPreviewFile({ ...previewFile, tags: newTags, mtimeMs: Date.now() });
                          setEditingTags(false);
                        } catch (e) {
                          alert('Failed to update tags');
                        } finally {
                          setIsSavingTags(false);
                        }
                      }}
                      disabled={isSavingTags}
                    >
                      {isSavingTags ? 'Saving' : 'Save'}
                    </button>
                    <button className={styles.cancelBtn} style={{ padding: '8px 12px', fontSize: '0.85rem' }} onClick={() => setEditingTags(false)} disabled={isSavingTags}>Cancel</button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                    {(previewFile.tags && previewFile.tags.length > 0) ? (
                      previewFile.tags.map(tag => (
                        <span key={tag} style={{ background: 'var(--primary)', border: '1px solid var(--primary-hover)', color: 'white', fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', display: 'flex', alignItems: 'center' }}>
                          <Tag size={12} style={{ marginRight: '4px' }} />
                          {tag}
                        </span>
                      ))
                    ) : (
                      <span style={{ color: '#71717a', fontSize: '0.85rem' }}>No tags</span>
                    )}
                    <button 
                      style={{ background: 'transparent', border: 'none', color: '#a1a1aa', cursor: 'pointer', padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%' }}
                      onClick={() => setEditingTags(true)}
                      title="Edit Tags"
                      onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
                      onMouseOut={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <Edit3 size={14} />
                    </button>
                  </div>
                )}
              </div>
              <div style={{ marginTop: '16px' }}>
                <button 
                  className={styles.dangerButton}
                  style={{ background: 'rgba(255, 255, 255, 0.1)', color: 'white' }}
                  onClick={async () => {
                    try {
                      await fetch('/api/reveal', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ path: previewFile.path })
                      });
                    } catch (e) {
                      console.error('Failed to open in finder', e);
                    }
                  }}
                  title="Reveal file in macOS Finder"
                >
                  <ExternalLink size={18} />
                  Open in Finder
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
