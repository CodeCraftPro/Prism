export type SortCategoryKind = 'photo' | 'video' | 'review';

export type SortCategoryKey =
  | 'selfies'
  | 'people'
  | 'pets'
  | 'food'
  | 'travel'
  | 'city'
  | 'home'
  | 'docs'
  | 'memes'
  | 'screenshots'
  | 'vtalk'
  | 'vtravel'
  | 'vscreen'
  | 'vclips'
  | 'blurry'
  | 'private_18'
  | 'dupes'
  | 'icons';

export interface SortCategoryDef {
  key: SortCategoryKey;
  kind: SortCategoryKind;
  label: string;
  folderName: string;
  emoji: string;
  rule: string;
  accent: string;
}

export const SORT_CATEGORIES: SortCategoryDef[] = [
  // Photos (matching claude-photo-sorter)
  { key: 'selfies', kind: 'photo', label: 'Selfies', folderName: 'Selfies', emoji: '🤳', rule: 'Front-camera & close-up portraits of one person', accent: '#f472b6' },
  { key: 'people', kind: 'photo', label: 'People & family', folderName: 'People and family', emoji: '👨‍👩‍👧', rule: 'Friends, family, group photos & portraits', accent: '#a78bfa' },
  { key: 'pets', kind: 'photo', label: 'Pets & animals', folderName: 'Pets and animals', emoji: '🐶', rule: 'Dogs, cats, wildlife & pets', accent: '#fb923c' },
  { key: 'food', kind: 'photo', label: 'Food & drinks', folderName: 'Food and drinks', emoji: '🍜', rule: 'Meals, cafes, snacks & drinks', accent: '#fbbf24' },
  { key: 'travel', kind: 'photo', label: 'Travel & nature', folderName: 'Travel and nature', emoji: '🏔️', rule: 'Landscapes, beaches, mountains, sky & trips', accent: '#34d399' },
  { key: 'city', kind: 'photo', label: 'City & nights out', folderName: 'City and nights out', emoji: '🌃', rule: 'Streets, buildings, cars, concerts & night city', accent: '#38bdf8' },
  { key: 'home', kind: 'photo', label: 'Home & everyday', folderName: 'Home and everyday', emoji: '🏠', rule: 'Rooms, objects, setups & everyday snapshots', accent: '#94a3b8' },
  { key: 'docs', kind: 'photo', label: 'Documents & receipts', folderName: 'Documents and receipts', emoji: '🧾', rule: 'IDs, bills, receipts, forms & notes', accent: '#60a5fa' },
  { key: 'memes', kind: 'photo', label: 'Memes & saved posts', folderName: 'Memes and saved posts', emoji: '💡', rule: 'Memes, social posts, anime & web saves', accent: '#f59e0b' },
  { key: 'screenshots', kind: 'photo', label: 'Other screenshots', folderName: 'Other screenshots', emoji: '📱', rule: 'Chats, app screens & UI captures', accent: '#818cf8' },

  // Videos (matching claude-photo-sorter)
  { key: 'vtalk', kind: 'video', label: 'Talking & selfie', folderName: 'Talking and selfie videos', emoji: '🎙️', rule: 'Vlogs & talking-to-camera clips', accent: '#f472b6' },
  { key: 'vtravel', kind: 'video', label: 'Travel clips', folderName: 'Travel clips', emoji: '🚗', rule: 'Outdoor scenery, roads & travel clips', accent: '#34d399' },
  { key: 'vscreen', kind: 'video', label: 'Screen recordings', folderName: 'Screen recordings', emoji: '🖥️', rule: 'Phone or desktop screen recordings', accent: '#818cf8' },
  { key: 'vclips', kind: 'video', label: 'Everyday clips', folderName: 'Everyday clips', emoji: '🎬', rule: 'All other clips & memories', accent: '#60a5fa' },

  // Prism Safety, Review & Duplicates buckets
  { key: 'dupes', kind: 'review', label: 'Duplicates', folderName: '_Review/Duplicates', emoji: '🔁', rule: 'Exact duplicate copies safe to review or delete', accent: '#f59e0b' },
  { key: 'blurry', kind: 'review', label: 'Blurry & corrupt', folderName: '_Review/Blurry and Low Quality', emoji: '🌫️', rule: 'Blurry, dark void, smudged or unreadable media', accent: '#ef4444' },
  { key: 'private_18', kind: 'review', label: '18+ & Private', folderName: '_Review/18+ Private', emoji: '🔞', rule: 'Sensitive 18+ content flagged privately', accent: '#f97316' },
  { key: 'icons', kind: 'review', label: 'Icons & stickers', folderName: '_Review/Icons and Stickers', emoji: '✨', rule: 'Small UI icons, sprites & stickers', accent: '#c084fc' },
];

export const SORT_CATEGORY_MAP: Record<SortCategoryKey, SortCategoryDef> = Object.fromEntries(
  SORT_CATEGORIES.map((c) => [c.key, c])
) as Record<SortCategoryKey, SortCategoryDef>;

const VIDEO_EXTS = new Set(['mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts']);

export function isVideoPath(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return VIDEO_EXTS.has(ext);
}

/**
 * Fallback mapper from existing Prism tags/category/filename when sortCategory is absent.
 */
export function inferFallbackSortCategory(
  filePath: string,
  tags?: string[],
  aiCategory?: string,
  quality?: string
): SortCategoryKey {
  if (isVideoPath(filePath)) {
    const low = filePath.toLowerCase();
    if (low.includes('screen') || low.includes('record') || low.includes('rpreplay')) return 'vscreen';
    if (low.includes('travel') || low.includes('trip') || low.includes('beach') || low.includes('mountain')) return 'vtravel';
    if (low.includes('selfie') || low.includes('vlog')) return 'vtalk';
    return 'vclips';
  }

  const tagSet = new Set((tags || []).map((t) => t.toLowerCase()));
  const cat = (aiCategory || '').toUpperCase();

  if (cat === 'NUDITY' || tagSet.has('18+') || tagSet.has('nudity')) return 'private_18';
  if (cat === 'BLURRY_HAZY' || cat === 'CORRUPT_FILE' || tagSet.has('blurry') || tagSet.has('corrupted') || quality === 'Very Poor') return 'blurry';
  if (cat === 'UI_ICON' || cat === 'WHATSAPP_STICKER' || tagSet.has('icon') || tagSet.has('whatsappsticker')) return 'icons';
  if (cat === 'GOV_ID' || cat === 'RECEIPT_PAPER' || tagSet.has('receiptpaper')) return 'docs';
  if (cat === 'CHAT_SCREEN' || tagSet.has('chatscreen')) return 'screenshots';
  if (cat === 'MEME' || cat === 'MEME_TEMPLATE' || cat === 'SOCIAL_MEDIA_NEWS' || cat === 'INFOGRAPHIC' || cat === 'ANIME_SHOW' || cat === 'WEB_IMAGE' || tagSet.has('meme') || tagSet.has('socialmedia') || tagSet.has('infographic') || tagSet.has('animeshow') || tagSet.has('webimage')) return 'memes';
  if (cat === 'OBJECT_CLUTTER' || tagSet.has('object') || tagSet.has('junk')) return 'home';

  return 'home';
}
