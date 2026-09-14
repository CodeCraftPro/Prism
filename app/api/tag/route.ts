import { NextRequest, NextResponse } from 'next/server';
import { exiftool } from 'exiftool-vendored';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { paths, tags, mode = 'overwrite' } = await request.json();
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

    return NextResponse.json({ tagged, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
