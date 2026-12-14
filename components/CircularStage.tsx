'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FileInfo } from '../lib/imageMeta';
import GradualBlur from './reactbits/GradualBlur';
import { ContextWarmTooltip } from './reactbits/WarmTooltip';
import { isVideoPath } from '@/lib/sortCategories';

interface CircularStageProps {
  files: FileInfo[];
  selected: Set<string>;
  onToggleSelectPath: (path: string) => void;
  onStartSort: () => void;
}

function formatSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

const PAGE_STEP = 60;

export default function CircularStage({
  files,
  selected,
  onToggleSelectPath,
  onStartSort,
}: CircularStageProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);
  const [activeIndex, setActiveIndex] = useState(0);
  const [fullscreenFile, setFullscreenFile] = useState<FileInfo | null>(null);
  const [tooltipState, setTooltipState] = useState<{
    open: boolean;
    anchor: { x: number; y: number } | null;
    fileIndex: number;
    detailsExpanded: boolean;
  }>({ open: false, anchor: null, fileIndex: 0, detailsExpanded: false });

  const firstPath = files[0]?.path ?? '';
  useEffect(() => {
    setVisibleCount(PAGE_STEP);
    setActiveIndex(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [firstPath]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || visibleCount >= files.length) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(files.length, prev + PAGE_STEP));
        }
      },
      { root, rootMargin: '600px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [files.length, visibleCount]);

  const visibleFiles = useMemo(() => files.slice(0, visibleCount), [files, visibleCount]);
  const activeFile = files[activeIndex] ?? null;
  const inspectedFile = files[tooltipState.fileIndex] ?? activeFile;
  const isInspectedSelected = inspectedFile ? selected.has(inspectedFile.path) : false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (fullscreenFile) {
        const idx = files.findIndex((f) => f.path === fullscreenFile.path);
        if (e.key === 'Escape') {
          setFullscreenFile(null);
          return;
        }
        if (e.key === 'ArrowRight' && idx >= 0 && idx < files.length - 1) {
          setFullscreenFile(files[idx + 1]);
          setActiveIndex(idx + 1);
          return;
        }
        if (e.key === 'ArrowLeft' && idx > 0) {
          setFullscreenFile(files[idx - 1]);
          setActiveIndex(idx - 1);
          return;
        }
      }
      if (e.key === ' ' && (fullscreenFile || activeFile)) {
        e.preventDefault();
        onToggleSelectPath((fullscreenFile ?? activeFile)!.path);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeFile, fullscreenFile, files, onToggleSelectPath]);

  const inspectedName = inspectedFile?.path.split('/').pop() || inspectedFile?.path || '';
  const inspectedDims =
    inspectedFile?.width && inspectedFile?.height
      ? `${inspectedFile.width}×${inspectedFile.height}`
      : '';
  const inspectedDate =
    inspectedFile?.createdMs || inspectedFile?.mtimeMs
      ? new Date(inspectedFile.createdMs || inspectedFile.mtimeMs).toLocaleString()
      : '';

  const fullscreenIdx = fullscreenFile ? files.findIndex((f) => f.path === fullscreenFile.path) : -1;
  const fullscreenName = fullscreenFile?.path.split('/').pop() || fullscreenFile?.path || '';
  const fullscreenDims =
    fullscreenFile?.width && fullscreenFile?.height
      ? `${fullscreenFile.width}×${fullscreenFile.height}`
      : '';
  const isFullscreenSelected = fullscreenFile ? selected.has(fullscreenFile.path) : false;

  return (
    <section
      style={{
        position: 'relative',
        width: '100%',
        height: '100dvh',
        overflow: 'hidden',
      }}
      aria-label="Library"
    >
      <div
        ref={scrollRef}
        style={{
          height: '100%',
          overflowY: 'auto',
          padding: '84px 28px 112px',
          scrollbarWidth: 'thin',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(215px, 1fr))',
            gap: '14px',
            maxWidth: '1560px',
            margin: '0 auto',
          }}
        >
          {visibleFiles.map((file, index) => {
            const name = file.path.split('/').pop() || file.path;
            const isVid = isVideoPath(file.path);
            const isSel = selected.has(file.path);

            return (
              <div
                key={file.path}
                onClick={(e) => {
                  setActiveIndex(index);
                  setTooltipState((prev) => ({ ...prev, open: false }));
                  if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    onToggleSelectPath(file.path);
                    return;
                  }
                  setFullscreenFile(file);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setActiveIndex(index);
                  setTooltipState({
                    open: true,
                    anchor: { x: e.clientX, y: e.clientY },
                    fileIndex: index,
                    detailsExpanded: false,
                  });
                }}
                style={{
                  position: 'relative',
                  aspectRatio: '4 / 5',
                  borderRadius: '14px',
                  overflow: 'hidden',
                  background: 'rgba(18, 20, 28, 0.58)',
                  border: isSel ? '2px solid #f4f4f5' : '1px solid rgba(255, 255, 255, 0.08)',
                  cursor: 'pointer',
                  contentVisibility: 'auto',
                  containIntrinsicSize: '220px 275px',
                  transition: 'transform 180ms ease, border-color 150ms ease',
                }}
              >
                {isVid && (
                  <span
                    style={{
                      position: 'absolute',
                      left: '8px',
                      bottom: '8px',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      background: 'rgba(0, 0, 0, 0.72)',
                      color: '#f4f4f5',
                      fontSize: '0.68rem',
                      fontWeight: 600,
                      letterSpacing: '0.03em',
                      zIndex: 2,
                      pointerEvents: 'none',
                    }}
                  >
                    VIDEO
                  </span>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/image?path=${encodeURIComponent(file.path)}&thumbnail=true`}
                  alt={name}
                  loading="lazy"
                  decoding="async"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
              </div>
            );
          })}
        </div>

        {visibleCount < files.length && (
          <div
            ref={sentinelRef}
            style={{
              height: '56px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#71717a',
              fontSize: '0.82rem',
            }}
          >
            Loading more ({visibleCount.toLocaleString()} / {files.length.toLocaleString()})…
          </div>
        )}
      </div>

      {/* Top GradualBlur softly blending scrolling photos under GooeyNav */}
      <GradualBlur
        position="top"
        target="parent"
        container={scrollRef}
        height="5rem"
        strength={1.6}
        layers={6}
        curve="linear"
        exponential
        tint="rgba(10, 10, 14, 0.55)"
        autoHide
        zIndex={35}
      />

      {/* Bottom GradualBlur */}
      <GradualBlur
        position="bottom"
        target="parent"
        container={scrollRef}
        height="6rem"
        strength={2}
        layers={8}
        curve="linear"
        exponential
        tint="rgba(18, 15, 23, 0.6)"
        autoHide
        zIndex={35}
      />

      {/* Collapsible WarmTooltip triggered on right-click */}
      <ContextWarmTooltip
        open={tooltipState.open && Boolean(inspectedFile)}
        anchor={tooltipState.anchor}
        onClose={() => setTooltipState((prev) => ({ ...prev, open: false }))}
      >
        {inspectedFile && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '230px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <span
                style={{
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  color: '#f4f4f5',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: '210px',
                }}
                title={inspectedName}
              >
                {inspectedName}
              </span>
              <span style={{ fontSize: '0.7rem', color: '#a1a1aa', fontVariantNumeric: 'tabular-nums' }}>
                {tooltipState.fileIndex + 1} / {files.length.toLocaleString()}
              </span>
            </div>

            <div style={{ fontSize: '0.74rem', color: '#a1a1aa', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {inspectedDims && <span>{inspectedDims}</span>}
              {inspectedFile.size ? <span>· {formatSize(inspectedFile.size)}</span> : null}
              {inspectedFile.quality ? <span>· {inspectedFile.quality}</span> : null}
            </div>

            <button
              type="button"
              onClick={() => setTooltipState((prev) => ({ ...prev, detailsExpanded: !prev.detailsExpanded }))}
              style={{
                alignSelf: 'flex-start',
                border: 0,
                background: 'transparent',
                padding: 0,
                color: '#71717a',
                fontSize: '0.72rem',
                cursor: 'pointer',
              }}
            >
              {tooltipState.detailsExpanded ? 'Hide file details ▲' : 'Show file details ▼'}
            </button>

            {tooltipState.detailsExpanded && (
              <div
                style={{
                  padding: '6px 8px',
                  borderRadius: '8px',
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  fontSize: '0.71rem',
                  color: '#d4d4d8',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  wordBreak: 'break-all',
                }}
              >
                {inspectedDate && <span style={{ color: '#a1a1aa' }}>{inspectedDate}</span>}
                {inspectedFile.tags && inspectedFile.tags.length > 0 && (
                  <span>Tags: {inspectedFile.tags.join(', ')}</span>
                )}
                <span style={{ color: '#71717a', fontFamily: 'monospace', fontSize: '0.68rem' }}>
                  {inspectedFile.path}
                </span>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', paddingTop: '2px' }}>
              <button
                type="button"
                data-sound="toggle"
                onClick={() => onToggleSelectPath(inspectedFile.path)}
                style={{
                  padding: '5px 10px',
                  borderRadius: '8px',
                  border: isInspectedSelected ? '1px solid #ffffff' : '1px solid rgba(255,255,255,0.16)',
                  background: isInspectedSelected ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)',
                  color: '#fafafa',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {isInspectedSelected ? 'Selected' : 'Select'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTooltipState((prev) => ({ ...prev, open: false }));
                  setFullscreenFile(inspectedFile);
                }}
                style={{
                  padding: '5px 10px',
                  borderRadius: '8px',
                  border: '1px solid rgba(255,255,255,0.16)',
                  background: 'rgba(255,255,255,0.05)',
                  color: '#e4e4e7',
                  fontSize: '0.74rem',
                  cursor: 'pointer',
                }}
              >
                Full View
              </button>
              <button
                type="button"
                onClick={() => {
                  setTooltipState((prev) => ({ ...prev, open: false }));
                  onStartSort();
                }}
                style={{
                  marginLeft: 'auto',
                  padding: '5px 10px',
                  borderRadius: '8px',
                  border: '1px solid rgba(255,255,255,0.22)',
                  background: 'rgba(255,255,255,0.1)',
                  color: '#ffffff',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Sort Stacks
              </button>
            </div>
          </div>
        )}
      </ContextWarmTooltip>

      {/* Fullscreen Media Viewer with compact info strip below */}
      {fullscreenFile && (
        <div
          onClick={() => setFullscreenFile(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setTooltipState({
              open: true,
              anchor: { x: e.clientX, y: e.clientY },
              fileIndex: fullscreenIdx >= 0 ? fullscreenIdx : activeIndex,
              detailsExpanded: false,
            });
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 90,
            background: 'rgba(6, 6, 10, 0.9)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '14px',
            padding: '1.5rem',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '92vw',
              maxHeight: '78vh',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {isVideoPath(fullscreenFile.path) ? (
              <video
                src={`/api/image?path=${encodeURIComponent(fullscreenFile.path)}`}
                controls
                autoPlay
                style={{ maxWidth: '90vw', maxHeight: '76vh', borderRadius: '14px', boxShadow: '0 24px 64px rgba(0,0,0,0.65)' }}
              />
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={`/api/image?path=${encodeURIComponent(fullscreenFile.path)}`}
                alt={fullscreenName}
                style={{ maxWidth: '90vw', maxHeight: '76vh', objectFit: 'contain', borderRadius: '14px', boxShadow: '0 24px 64px rgba(0,0,0,0.65)' }}
              />
            )}
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              padding: '8px 16px',
              borderRadius: '999px',
              background: 'rgba(18, 18, 24, 0.85)',
              border: '1px solid rgba(255,255,255,0.12)',
              fontSize: '0.78rem',
              color: '#d4d4d8',
              maxWidth: '92vw',
            }}
          >
            <span style={{ fontWeight: 600, color: '#fafafa', maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {fullscreenName}
            </span>
            {fullscreenIdx >= 0 && (
              <span style={{ color: '#a1a1aa', fontVariantNumeric: 'tabular-nums' }}>
                {fullscreenIdx + 1} / {files.length.toLocaleString()}
              </span>
            )}
            {fullscreenDims && <span style={{ color: '#a1a1aa' }}>· {fullscreenDims}</span>}
            {fullscreenFile.size ? <span style={{ color: '#a1a1aa' }}>· {formatSize(fullscreenFile.size)}</span> : null}
            {fullscreenFile.quality && <span style={{ color: '#a1a1aa' }}>· {fullscreenFile.quality}</span>}
            {fullscreenFile.tags && fullscreenFile.tags.length > 0 && (
              <span style={{ color: '#a1a1aa' }}>· {fullscreenFile.tags.join(', ')}</span>
            )}

            <button
              type="button"
              data-sound="toggle"
              onClick={() => onToggleSelectPath(fullscreenFile.path)}
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                border: isFullscreenSelected ? '1px solid #ffffff' : '1px solid rgba(255,255,255,0.2)',
                background: isFullscreenSelected ? 'rgba(255,255,255,0.18)' : 'transparent',
                color: '#fafafa',
                fontSize: '0.74rem',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {isFullscreenSelected ? 'Selected' : 'Select'}
            </button>
            <button
              type="button"
              onClick={() => setFullscreenFile(null)}
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                border: '1px solid rgba(255,255,255,0.18)',
                background: 'transparent',
                color: '#a1a1aa',
                fontSize: '0.74rem',
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
