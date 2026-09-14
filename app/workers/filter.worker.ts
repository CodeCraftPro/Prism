export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  tags?: string[];
}

self.onmessage = (e: MessageEvent) => {
  const { files, searchQuery, sortOrder } = e.data;

  let result = [...(files || [])];

  // Live Search Filter
  if (searchQuery && searchQuery.trim()) {
    const query = searchQuery.toLowerCase().trim();
    result = result.filter((f: FileInfo) => {
      const nameMatch = f.path.toLowerCase().includes(query);
      const tagMatch = f.tags && f.tags.some(t => t.toLowerCase().includes(query));
      return nameMatch || tagMatch;
    });
  }

  // Sort Order
  if (sortOrder !== 'none') {
    switch (sortOrder) {
      case 'name-asc': 
        result.sort((a, b) => a.path.localeCompare(b.path)); 
        break;
      case 'name-desc': 
        result.sort((a, b) => b.path.localeCompare(a.path)); 
        break;
      case 'newest': 
        result.sort((a, b) => b.mtimeMs - a.mtimeMs); 
        break;
      case 'oldest': 
        result.sort((a, b) => a.mtimeMs - b.mtimeMs); 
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
