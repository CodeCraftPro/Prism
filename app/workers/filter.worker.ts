export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  createdMs?: number;
  width?: number;
  height?: number;
  quality?: 'Very Poor' | 'Poor' | 'Fair' | 'Good' | 'Excellent';
  tags?: string[];
  enriched?: boolean;
  sortCategory?: string;
  aiReason?: string;
}

const QUALITY_RANK: Record<string, number> = {
  'Very Poor': 1,
  'Poor': 2,
  'Fair': 3,
  'Good': 4,
  'Excellent': 5,
};

const VIDEO_EXTS = new Set([
  'mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts',
]);

self.onmessage = (e: MessageEvent) => {
  const {
    files,
    searchQuery,
    sortOrder,
    untaggedOnly,
    qualityFilter,
    types,
    extensions,
    minSizeBytes,
    maxSizeBytes,
  } = e.data;

  let result = [...(files || [])];

  if (types === 'images') {
    result = result.filter((f: FileInfo) => {
      const ext = f.path.split('.').pop()?.toLowerCase() || '';
      return !VIDEO_EXTS.has(ext);
    });
  } else if (types === 'videos') {
    result = result.filter((f: FileInfo) => {
      const ext = f.path.split('.').pop()?.toLowerCase() || '';
      return VIDEO_EXTS.has(ext);
    });
  }

  if (Array.isArray(extensions) && extensions.length > 0) {
    const extSet = new Set(extensions.map((x: string) => x.toLowerCase()));
    result = result.filter((f: FileInfo) => {
      const ext = f.path.split('.').pop()?.toLowerCase() || '';
      return extSet.has(ext);
    });
  }

  if (typeof minSizeBytes === 'number' && minSizeBytes > 0) {
    result = result.filter((f: FileInfo) => (f.size || 0) >= minSizeBytes);
  }
  if (typeof maxSizeBytes === 'number' && maxSizeBytes > 0) {
    result = result.filter((f: FileInfo) => (f.size || 0) <= maxSizeBytes);
  }

  if (untaggedOnly) {
    result = result.filter((f: FileInfo) => !f.tags || f.tags.length === 0);
  }

  if (qualityFilter && qualityFilter !== 'all') {
    result = result.filter((f: FileInfo) => f.quality === qualityFilter);
  }

  // Live Search Filter
  if (searchQuery && searchQuery.trim()) {
    const query = searchQuery.toLowerCase().trim();
    const qualityExactNames = new Set(['very poor', 'poor', 'fair', 'good', 'excellent']);
    if (query === 'untagged' || query === 'is:untagged' || query === 'tag:untagged') {
      result = result.filter((f: FileInfo) => !f.tags || f.tags.length === 0);
    } else if (query.startsWith('quality:')) {
      const qTarget = query.slice('quality:'.length).trim();
      result = result.filter((f: FileInfo) => (f.quality || '').toLowerCase() === qTarget);
    } else if (qualityExactNames.has(query)) {
      result = result.filter((f: FileInfo) => (f.quality || '').toLowerCase() === query);
    } else if (query === '18+' || query === 'nudity') {
      result = result.filter((f: FileInfo) => {
        const nameMatch = f.path.toLowerCase().includes(query);
        const tagMatch = f.tags && f.tags.some(t => {
          const lt = t.toLowerCase();
          return lt === '18+' || lt === 'nudity';
        });
        return nameMatch || tagMatch;
      });
    } else {
      result = result.filter((f: FileInfo) => {
        const nameMatch = f.path.toLowerCase().includes(query);
        const tagMatch = f.tags && f.tags.some(t => t.toLowerCase().includes(query));
        const qualityMatch = f.quality && f.quality.toLowerCase().includes(query);
        return nameMatch || tagMatch || qualityMatch;
      });
    }
  }

  // Sort Order (newest/oldest sort by creation date createdMs with mtimeMs fallback)
  if (sortOrder !== 'none') {
    switch (sortOrder) {
      case 'name-asc':
        result.sort((a, b) => a.path.localeCompare(b.path));
        break;
      case 'name-desc':
        result.sort((a, b) => b.path.localeCompare(a.path));
        break;
      case 'newest':
        result.sort((a, b) => (b.createdMs ?? b.mtimeMs) - (a.createdMs ?? a.mtimeMs));
        break;
      case 'oldest':
        result.sort((a, b) => (a.createdMs ?? a.mtimeMs) - (b.createdMs ?? b.mtimeMs));
        break;
      case 'modified-newest':
        result.sort((a, b) => b.mtimeMs - a.mtimeMs);
        break;
      case 'modified-oldest':
        result.sort((a, b) => a.mtimeMs - b.mtimeMs);
        break;
      case 'quality-high':
        result.sort((a, b) => (QUALITY_RANK[b.quality || ''] || 0) - (QUALITY_RANK[a.quality || ''] || 0));
        break;
      case 'quality-low':
        result.sort((a, b) => (QUALITY_RANK[a.quality || ''] || 0) - (QUALITY_RANK[b.quality || ''] || 0));
        break;
      case 'largest':
        result.sort((a, b) => b.size - a.size);
        break;
      case 'smallest':
        result.sort((a, b) => a.size - b.size);
        break;
    }
  }

  self.postMessage({ sortedFiles: result });
};
