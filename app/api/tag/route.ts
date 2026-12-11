import { NextRequest, NextResponse } from 'next/server';
import { exiftool } from 'exiftool-vendored';
import fs from 'fs';
import path from 'path';
import { logOperationEvent } from '@/lib/opLogger';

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
    const { paths, tags, mode = 'overwrite', source = 'user', stream: useStream = false } = await request.json();
    if (!paths || !Array.isArray(paths) || !tags || !Array.isArray(tags)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const opName = mode === 'remove' ? 'untag' : 'tag';
    const startedAt = Date.now();
    logOperationEvent({ operation: opName, status: 'start', total: paths.length, details: { tags, mode, source } });

    const processSingleFile = async (file: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        let tagsToWrite = tags;
        if (mode === 'append' || mode === 'remove') {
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
          if (mode === 'append') {
            tagsToWrite = Array.from(new Set([...existingTags, ...tags]));
          } else {
            const lowerTagsToRemove = tags.map((t: string) => t.toLowerCase());
            tagsToWrite = existingTags.filter(t => !lowerTagsToRemove.includes(t.toLowerCase()));
          }
        }

        // Write in-place to preserve filesystem creation date (birthtime) while allowing mtime to update
        try {
          await exiftool.write(file, { Keywords: tagsToWrite }, ['-overwrite_original_in_place']);
        } catch {
          await exiftool.write(file, { Keywords: tagsToWrite }, ['-overwrite_original']);
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Failed to update tags' };
      }
    };

    if (useStream) {
      const encoder = new TextEncoder();
      const readable = new ReadableStream({
        async start(controller) {
          const sendEvent = (type: string, data: Record<string, unknown> = {}) => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
            } catch {}
          };
          const tagged: string[] = [];
          const errors: Array<{ file: string; error: string }> = [];
          let processed = 0;

          try {
            sendEvent('status', { message: `${opName === 'untag' ? 'Untagging' : 'Tagging'} ${paths.length} files...` });
            for (const file of paths) {
              if (request.signal.aborted) break;
              const res = await processSingleFile(file);
              processed += 1;
              if (res.ok) {
                tagged.push(file);
              } else {
                errors.push({ file, error: res.error || 'Error' });
              }
              sendEvent('progress', {
                current: processed,
                total: paths.length,
                taggedCount: tagged.length,
                errorCount: errors.length,
                path: file,
              });
            }
            recordUserFeedback(tagged, tags, mode, source);
            const durationMs = Date.now() - startedAt;
            logOperationEvent({
              operation: opName,
              status: request.signal.aborted ? 'aborted' : 'end',
              total: paths.length,
              processed,
              durationMs,
              details: { tagged: tagged.length, errors: errors.length },
            });
            sendEvent('done', { tagged, errors, durationMs });
          } catch (err: any) {
            logOperationEvent({
              operation: opName,
              status: 'error',
              total: paths.length,
              processed,
              durationMs: Date.now() - startedAt,
              details: { error: err?.message },
            });
            sendEvent('error', { message: err?.message || 'Tagging failed' });
          } finally {
            try { controller.close(); } catch {}
          }
        },
      });
      return new NextResponse(readable, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    }

    const errors = [];
    const tagged = [];
    for (const file of paths) {
      const res = await processSingleFile(file);
      if (res.ok) {
        tagged.push(file);
      } else {
        errors.push({ file, error: res.error });
      }
    }

    recordUserFeedback(tagged, tags, mode, source);
    logOperationEvent({
      operation: opName,
      status: 'end',
      total: paths.length,
      processed: paths.length,
      durationMs: Date.now() - startedAt,
      details: { tagged: tagged.length, errors: errors.length },
    });

    return NextResponse.json({ tagged, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
