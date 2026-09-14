import React, { useState, useEffect } from 'react';
import { X, Folder, ChevronRight, HardDrive, Home, Loader2, ArrowLeft, FolderPlus } from 'lucide-react';
import styles from './FolderBrowser.module.css';

interface FolderBrowserProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
}

interface Directory {
  name: string;
  path: string;
}

export default function FolderBrowser({ isOpen, onClose, onSelect }: FolderBrowserProps) {
  const [currentPath, setCurrentPath] = useState<string>('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [directories, setDirectories] = useState<Directory[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const fetchDirectories = async (path: string) => {
    setIsLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`);
      const data = await res.json();
      
      if (!res.ok) throw new Error(data.error || 'Failed to load directories');
      
      setDirectories(data.directories || []);
      setParentPath(data.parent || null);
      setCurrentPath(path);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchDirectories(currentPath);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const getIcon = (name: string, path: string) => {
    if (name === 'Home') return <Home size={20} className={styles.icon} />;
    if (path.startsWith('/Volumes') || name === 'Root (/)') return <HardDrive size={20} className={styles.icon} />;
    return <Folder size={20} className={styles.icon} />;
  };

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={`glass-panel ${styles.modal}`} onClick={e => e.stopPropagation()}>
        <div className={styles.header}>
          <h2>Browse Folders</h2>
          <button className={styles.closeBtn} onClick={onClose}><X size={24} /></button>
        </div>

        <div className={styles.pathBar}>
          {currentPath ? (
            <>
              <button 
                className={styles.backBtn}
                onClick={() => fetchDirectories(parentPath || '')}
              >
                <ArrowLeft size={16} />
              </button>
              <span className={styles.currentPathText} title={currentPath}>
                {currentPath}
              </span>
            </>
          ) : (
            <span className={styles.currentPathText}>Select a starting point</span>
          )}
        </div>

        <div className={styles.content}>
          {isLoading ? (
            <div className={styles.loading}>
              <Loader2 size={32} className={styles.spinner} />
            </div>
          ) : error ? (
            <div className={styles.error}>{error}</div>
          ) : (
            <ul className={styles.dirList}>
              {isCreatingFolder && (
                <li className={styles.dirItem} style={{ padding: '8px' }}>
                  <form 
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!newFolderName.trim()) return;
                      setIsCreatingFolder(false);
                      try {
                        const res = await fetch('/api/mkdir', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ dirPath: currentPath, folderName: newFolderName.trim() })
                        });
                        if (!res.ok) {
                          const data = await res.json();
                          throw new Error(data.error || 'Failed to create folder');
                        }
                        setNewFolderName('');
                        fetchDirectories(currentPath); // refresh list
                      } catch (err: any) {
                        alert(err.message);
                      }
                    }}
                    style={{ display: 'flex', width: '100%', gap: '8px' }}
                  >
                    <input 
                      type="text"
                      autoFocus
                      placeholder="Folder Name"
                      value={newFolderName}
                      onChange={e => setNewFolderName(e.target.value)}
                      style={{ flex: 1, padding: '4px 8px', borderRadius: '4px', border: '1px solid var(--surface-border)', background: 'rgba(0,0,0,0.5)', color: 'white', outline: 'none' }}
                    />
                    <button type="submit" className={styles.selectBtn} style={{ padding: '4px 12px' }}>Create</button>
                    <button type="button" className={styles.cancelBtnRed} style={{ padding: '4px 8px' }} onClick={() => { setIsCreatingFolder(false); setNewFolderName(''); }}>Cancel</button>
                  </form>
                </li>
              )}
              {directories.map((dir, idx) => (
                <li key={idx} className={styles.dirItem}>
                  <div 
                    className={styles.dirRow}
                    onClick={() => fetchDirectories(dir.path)}
                  >
                    {getIcon(dir.name, dir.path)}
                    <span className={styles.dirName}>{dir.name}</span>
                    <ChevronRight size={16} className={styles.chevron} />
                  </div>
                </li>
              ))}
              {directories.length === 0 && (
                <div className={styles.empty}>This folder is empty</div>
              )}
            </ul>
          )}
        </div>

        <div className={styles.footer}>
          <div style={{ flex: 1 }}>
            {currentPath && (
              <button 
                className={styles.cancelBtn} 
                style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '8px' }}
                onClick={() => setIsCreatingFolder(true)}
              >
                <FolderPlus size={16} /> New Folder
              </button>
            )}
          </div>
          <button className={styles.cancelBtnRed} onClick={onClose}>Cancel</button>
          <button 
            className={styles.selectBtn} 
            disabled={!currentPath}
            onClick={() => {
              if (currentPath) {
                onSelect(currentPath);
                onClose();
              }
            }}
          >
            Select Current Folder
          </button>
        </div>
      </div>
    </div>
  );
}
