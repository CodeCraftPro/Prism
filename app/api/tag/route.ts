import { NextRequest, NextResponse } from 'next/server';
import { exiftool } from 'exiftool-vendored';
import fs from 'fs';
import path from 'path';

export const runtime = 'nodejs';

const JUNK_TAG_SET = new Set(['junk', 'meme', 'socialmedia', 'infographic', 'icon', 'webimage']);

function recordUserFeedback(taggedPaths: string[], tags: string[], mode: string, source?: string) {
  if (taggedPaths.length === 0 || source === 'auto' || source === 'batch' || taggedPaths.length > 20) return;
  const lowerTags = tags.map((t) => t.toLowerCase());
  const touchesJunk = lowerTags.some((t) => JUNK_TAG_SET.has(t));
  if (!touchesJunk) return;

  let label: 0 | 1 | null = null;
  if (mode === 'remove' && lowerTags.includes('junk')) {
    label = 0; // User explicitly unmarked Junk -> KEEP
  } else if (mode !== 'remove' && lowerTags.some((t) => t === 'junk' || t === 'meme')) {
    label = 1; // User explicitly marked Junk/Meme -> JUNK
  }
  if (label === null) return;

  try {
    const cacheDir = path.join(process.cwd(), '.prism-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const fbPath = path.join(cacheDir, 'user_feedback.jsonl');
    const ts = new Date().toISOString();
    const lines = taggedPaths.map((p) => JSON.stringify({ ts, path: p, label, tags, mode })).join('\n') + '\n';
    fs.appendFileSync(fbPath, lines, 'utf8');
  } catch {
    // Non-fatal feedback log
  }
}

export async function POST(request: NextRequest) {
  try {
    const { paths, tags, mode = 'overwrite', source = 'user' } = await request.json();
    if (!paths || !Array.isArray(paths) || !tags || !Array.isArray(tags)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const errors = [];
    const tagged = [];

    for (const file of paths) {
      try {
        let tagsToWrite = tags;
        
        if (mode === 'append') {
          const tagsObj = await exiftool.read(file).catch(() => null);
          let existingTags: string[] = [];
          if (tagsObj) {
            const rawTags = tagsObj.Keywords || tagsObj.Subject || tagsObj.TagsList || tagsObj.XPKeywords;
            if (rawTags) {
              if (typeof rawTags === 'string') {
                existingTags = rawTags.split(',').map(s => s.trim()).filter(Boolean);
              } else if (Array.isArray(rawTags)) {
                existingTags = rawTags.map(String);
              }
            }
          }
          tagsToWrite = Array.from(new Set([...existingTags, ...tags]));
        } else if (mode === 'remove') {
          const tagsObj = await exiftool.read(file).catch(() => null);
          let existingTags: string[] = [];
          if (tagsObj) {
            const rawTags = tagsObj.Keywords || tagsObj.Subject || tagsObj.TagsList || tagsObj.XPKeywords;
            if (rawTags) {
              if (typeof rawTags === 'string') {
                existingTags = rawTags.split(',').map(s => s.trim()).filter(Boolean);
              } else if (Array.isArray(rawTags)) {
                existingTags = rawTags.map(String);
              }
            }
          }
          // Remove the specified tags (case-insensitive check is safer)
          const lowerTagsToRemove = tags.map((t: string) => t.toLowerCase());
          tagsToWrite = existingTags.filter(t => !lowerTagsToRemove.includes(t.toLowerCase()));
        }

        // Write standard EXIF/IPTC Keywords
        // This makes it universally searchable (Mac Spotlight, Windows Search, Lightroom, etc.)
        await exiftool.write(file, { Keywords: tagsToWrite }, ['-overwrite_original', '-P']);
        tagged.push(file);
      } catch (err: any) {
        errors.push({ file, error: err.message });
      }
    }

    recordUserFeedback(tagged, tags, mode, source);

    return NextResponse.json({ tagged, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
