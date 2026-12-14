/**
 * Staged Action Types for Prism Review-Before-Apply Workflow
 * 
 * Tracks pending operations per file path that are staged for review
 * before being applied to disk.
 */

export type StagedTrashReason = 'junk' | 'shot_defect' | 'manual';

export interface StagedTrash {
  type: 'trash';
  reason: StagedTrashReason;
  defectTags?: string[];  // For shot_defect reason
  junkCategory?: string;  // For junk reason
}

export interface StagedMove {
  type: 'move';
  destination: string;
}

export interface StagedRename {
  type: 'rename';
  newName: string;
}

export interface StagedTag {
  type: 'tag';
  tags: string[];
  mode: 'append' | 'remove' | 'overwrite';
}

export type StagedAction = StagedTrash | StagedMove | StagedRename | StagedTag;

export interface StagedActionsMap {
  [filePath: string]: StagedAction;
}

export interface StagedActionsState {
  actions: StagedActionsMap;
  folderPath: string;
  stageChangesEnabled: boolean;
}

export interface ReviewGroup {
  id: string;
  title: string;
  count: number;
  items: ReviewItem[];
}

export interface ReviewItem {
  path: string;
  fileName: string;
  action: StagedAction;
  thumbnailUrl: string;
  reasonPills: string[];
}

export const STAGED_STORAGE_KEY = 'prism_staged_actions';

export function getStorageKey(folderPath: string): string {
  return `${STAGED_STORAGE_KEY}_${folderPath.replace(/[^a-zA-Z0-9]/g, '_')}`;
}

export function loadStagedActions(folderPath: string): StagedActionsMap {
  if (typeof window === 'undefined') return {};
  try {
    const stored = sessionStorage.getItem(getStorageKey(folderPath));
    if (stored) {
      return JSON.parse(stored);
    }
  } catch {}
  return {};
}

export function saveStagedActions(folderPath: string, actions: StagedActionsMap): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(getStorageKey(folderPath), JSON.stringify(actions));
  } catch {}
}

export function clearStagedActions(folderPath: string): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(getStorageKey(folderPath));
  } catch {}
}