'use client';

import { useState, useCallback, useEffect } from 'react';
import {
  StagedAction,
  StagedActionsMap,
  StagedTrash,
  StagedMove,
  StagedRename,
  StagedTag,
  StagedTrashReason,
  loadStagedActions,
  saveStagedActions,
  clearStagedActions,
  getStorageKey,
} from '@/types/staged';

interface UseStagedActionsReturn {
  stagedActions: StagedActionsMap;
  stageChangesEnabled: boolean;
  setStageChangesEnabled: (enabled: boolean) => void;
  stageTrash: (path: string, reason: StagedTrashReason, extra?: { defectTags?: string[]; junkCategory?: string }) => void;
  stageMove: (path: string, destination: string) => void;
  stageRename: (path: string, newName: string) => void;
  stageTag: (path: string, tags: string[], mode: 'append' | 'remove' | 'overwrite') => void;
  unstage: (path: string) => void;
  unstageAll: () => void;
  getStagedCount: () => number;
  getStagedTrashCount: (reason?: StagedTrashReason) => number;
  getStagedMoveCount: () => number;
  getStagedRenameCount: () => number;
  getStagedTagCount: () => number;
  setFolderPath: (folderPath: string) => void;
  folderPath: string;
}

export function useStagedActions(initialFolderPath: string = ''): UseStagedActionsReturn {
  const [folderPath, setFolderPath] = useState(initialFolderPath);
  const [stagedActions, setStagedActions] = useState<StagedActionsMap>({});
  const [stageChangesEnabled, setStageChangesEnabled] = useState(true);

  // Load staged actions when folder path changes
  useEffect(() => {
    if (folderPath) {
      const loaded = loadStagedActions(folderPath);
      setStagedActions(loaded);
    } else {
      setStagedActions({});
    }
  }, [folderPath]);

  const persist = useCallback((actions: StagedActionsMap) => {
    if (folderPath) {
      saveStagedActions(folderPath, actions);
    }
  }, [folderPath]);

  const stageTrash = useCallback((path: string, reason: StagedTrashReason, extra?: { defectTags?: string[]; junkCategory?: string }) => {
    setStagedActions(prev => {
      const next = { ...prev };
      const action: StagedTrash = {
        type: 'trash',
        reason,
        defectTags: extra?.defectTags,
        junkCategory: extra?.junkCategory,
      };
      next[path] = action;
      persist(next);
      return next;
    });
  }, [persist]);

  const stageMove = useCallback((path: string, destination: string) => {
    setStagedActions(prev => {
      const next = { ...prev };
      next[path] = { type: 'move', destination };
      persist(next);
      return next;
    });
  }, [persist]);

  const stageRename = useCallback((path: string, newName: string) => {
    setStagedActions(prev => {
      const next = { ...prev };
      next[path] = { type: 'rename', newName };
      persist(next);
      return next;
    });
  }, [persist]);

  const stageTag = useCallback((path: string, tags: string[], mode: 'append' | 'remove' | 'overwrite') => {
    setStagedActions(prev => {
      const next = { ...prev };
      next[path] = { type: 'tag', tags, mode };
      persist(next);
      return next;
    });
  }, [persist]);

  const unstage = useCallback((path: string) => {
    setStagedActions(prev => {
      const next = { ...prev };
      delete next[path];
      persist(next);
      return next;
    });
  }, [persist]);

  const unstageAll = useCallback(() => {
    setStagedActions({});
    if (folderPath) {
      clearStagedActions(folderPath);
    }
  }, [folderPath]);

  const getStagedCount = useCallback(() => Object.keys(stagedActions).length, [stagedActions]);

  const getStagedTrashCount = useCallback((reason?: StagedTrashReason) => {
    return Object.values(stagedActions).filter(a => 
      a.type === 'trash' && (!reason || a.reason === reason)
    ).length;
  }, [stagedActions]);

  const getStagedMoveCount = useCallback(() => {
    return Object.values(stagedActions).filter(a => a.type === 'move').length;
  }, [stagedActions]);

  const getStagedRenameCount = useCallback(() => {
    return Object.values(stagedActions).filter(a => a.type === 'rename').length;
  }, [stagedActions]);

  const getStagedTagCount = useCallback(() => {
    return Object.values(stagedActions).filter(a => a.type === 'tag').length;
  }, [stagedActions]);

  return {
    stagedActions,
    stageChangesEnabled,
    setStageChangesEnabled,
    stageTrash,
    stageMove,
    stageRename,
    stageTag,
    unstage,
    unstageAll,
    getStagedCount,
    getStagedTrashCount,
    getStagedMoveCount,
    getStagedRenameCount,
    getStagedTagCount,
    setFolderPath,
    folderPath,
  };
}