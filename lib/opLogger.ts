import fs from 'fs';
import path from 'path';

const LOG_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), 'scan-logs');
const OPS_LOG_FILE = path.join(LOG_DIR, 'operations.jsonl');

export function logOperationEvent(event: {
  operation: 'scan' | 'junk-detect' | 'trash' | 'tag' | 'untag';
  status: 'start' | 'end' | 'aborted' | 'error';
  total?: number;
  processed?: number;
  durationMs?: number;
  details?: Record<string, unknown>;
}) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const entry = {
      ts: new Date().toISOString(),
      ...event,
    };
    fs.appendFileSync(OPS_LOG_FILE, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Non-fatal: logging failure should never block user actions
  }
}
