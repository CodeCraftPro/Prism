'use client';

import React, { useMemo } from 'react';
import {
  CheckSquare,
  Copy,
  Edit3,
  FolderOutput,
  FolderTree,
  Layers,
  ShieldAlert,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import Dock, { type DockItemData } from './reactbits/Dock';
import HoldButton from './reactbits/HoldButton';

interface SortSelectionDockProps {
  selectedCount: number;
  totalCount: number;
  permanentDelete: boolean;
  isTagging: boolean;
  isTrashing: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onTag: () => void;
  onUntag: () => void;
  onRename: () => void;
  onCopy: () => void;
  onMove: () => void;
  onOrganizeFolders: () => void;
  onTogglePermanentDelete: () => void;
  onDeleteHold: () => void;
}

export default function SortSelectionDock({
  selectedCount,
  totalCount,
  permanentDelete,
  isTagging,
  isTrashing,
  onSelectAll,
  onClearSelection,
  onTag,
  onUntag,
  onRename,
  onCopy,
  onMove,
  onOrganizeFolders,
  onTogglePermanentDelete,
  onDeleteHold,
}: SortSelectionDockProps) {
  const dockItems = useMemo<DockItemData[]>(
    () => [
      {
        icon: <CheckSquare size={20} strokeWidth={1.8} />,
        label: `${selectedCount} selected (Right-click options)`,
        active: true,
        badge: selectedCount,
        onClick: selectedCount < totalCount ? onSelectAll : onClearSelection,
        menu: [
          { label: `Select All (${totalCount})`, onClick: onSelectAll },
          { label: 'Clear Selection', onClick: onClearSelection },
          { separator: true },
          {
            label: 'Permanent Delete Mode',
            checked: permanentDelete,
            onClick: onTogglePermanentDelete,
          },
        ],
      },
      { separator: true },
      {
        icon: <Tag size={20} strokeWidth={1.8} />,
        label: isTagging ? 'Tagging...' : 'Tag',
        onClick: onTag,
      },
      {
        icon: <Sparkles size={20} strokeWidth={1.8} />,
        label: 'Untag',
        onClick: onUntag,
      },
      {
        icon: <Edit3 size={20} strokeWidth={1.8} />,
        label: 'Rename',
        onClick: onRename,
      },
      { separator: true },
      {
        icon: <Copy size={20} strokeWidth={1.8} />,
        label: 'Copy',
        onClick: onCopy,
      },
      {
        icon: <FolderOutput size={20} strokeWidth={1.8} />,
        label: 'Move',
        onClick: onMove,
      },
      {
        icon: <FolderTree size={20} strokeWidth={1.8} />,
        label: 'Organize Sorted Folders',
        onClick: onOrganizeFolders,
      },
      { separator: true },
      {
        icon: <ShieldAlert size={20} strokeWidth={1.8} color={permanentDelete ? '#f87171' : '#e4e4e7'} />,
        label: permanentDelete ? 'Perm Delete: ON (click to switch to Trash)' : 'Trash Mode (click for Perm Delete)',
        active: permanentDelete,
        onClick: onTogglePermanentDelete,
      },
      {
        icon: <X size={20} strokeWidth={1.8} />,
        label: 'Clear Selection',
        onClick: onClearSelection,
      },
    ],
    [
      selectedCount,
      totalCount,
      permanentDelete,
      isTagging,
      onSelectAll,
      onClearSelection,
      onTag,
      onUntag,
      onRename,
      onCopy,
      onMove,
      onOrganizeFolders,
      onTogglePermanentDelete,
    ]
  );

  if (selectedCount === 0) return null;

  return (
    <div
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: '16px',
        zIndex: 75,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        padding: '0 16px',
        pointerEvents: 'none',
      }}
    >
      <div style={{ pointerEvents: 'auto' }}>
        <Dock
          items={dockItems}
          theme="dark"
          baseItemSize={48}
          magnification={66}
          panelHeight={66}
          gap={9}
          style={{
            position: 'relative',
            left: 'auto',
            bottom: 'auto',
            transform: 'none',
          }}
        />
      </div>

      <div
        style={{
          pointerEvents: 'auto',
          height: '66px',
          padding: '0 14px',
          borderRadius: '21px',
          background: 'rgba(38, 35, 46, 0.72)',
          backdropFilter: 'blur(20px) saturate(1.6)',
          WebkitBackdropFilter: 'blur(20px) saturate(1.6)',
          boxShadow:
            'inset 0 0 0 1px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 22px 44px -20px rgba(0, 0, 0, 0.8)',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            fontSize: '0.78rem',
            color: 'rgba(244, 244, 245, 0.78)',
            fontWeight: 600,
          }}
        >
          <Layers size={14} />
          {selectedCount}
        </span>

        <HoldButton
          doneLabel={permanentDelete ? 'Deleted' : 'Trashed'}
          backgroundColor="#27272a"
          fillColor="#f90310"
          textColor="#f5f5f5"
          fillTextColor="#ffffff"
          size="sm"
          radius={14}
          fillDirection="right"
          holdTime={2000}
          releaseTime={200}
          pressScale={0.97}
          wave
          waveAmplitude={6}
          glow
          resetAfter={1200}
          disabled={isTrashing}
          onHold={onDeleteHold}
        >
          {isTrashing
            ? 'Deleting...'
            : permanentDelete
            ? 'Hold to perm delete'
            : 'Hold to delete'}
        </HoldButton>
      </div>
    </div>
  );
}
