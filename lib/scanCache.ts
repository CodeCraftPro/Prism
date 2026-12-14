import fs from 'fs';
import path from 'path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import type { ImageQuality } from './imageMeta';

export interface CachedFileMeta {
  path: string;
  size: number;
  mtimeMs: number;
  createdMs: number | null;
  width: number;
  height: number;
  quality: ImageQuality;
  tags: string[];
  enriched: boolean;
}

const CACHE_DIR = path.join(process.cwd(), '.prism-cache');
const CACHE_DB_PATH = path.join(CACHE_DIR, 'scan_meta.sqlite');

let dbInstance: DatabaseSync | null = null;
let stmtGet: StatementSync | null = null;
let stmtRange: StatementSync | null = null;
let stmtUpsert: StatementSync | null = null;

function ensureDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const db = new DatabaseSync(CACHE_DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16384;
    CREATE TABLE IF NOT EXISTS file_meta (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      created_ms REAL,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      quality TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      enriched INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
  `);
  stmtGet = db.prepare(
    `SELECT path, size, mtime_ms, created_ms, width, height, quality, tags_json, enriched
     FROM file_meta WHERE path = ?`
  );
  stmtRange = db.prepare(
    `SELECT path, size, mtime_ms, created_ms, width, height, quality, tags_json, enriched
     FROM file_meta WHERE path >= ? AND path < ?`
  );
  stmtUpsert = db.prepare(
    `INSERT INTO file_meta (path, size, mtime_ms, created_ms, width, height, quality, tags_json, enriched, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       size = excluded.size,
       mtime_ms = excluded.mtime_ms,
       created_ms = excluded.created_ms,
       width = excluded.width,
       height = excluded.height,
       quality = excluded.quality,
       tags_json = excluded.tags_json,
       enriched = excluded.enriched,
       updated_at = excluded.updated_at`
  );
  dbInstance = db;
  return db;
}

type RawRow = {
  path: string;
  size: number;
  mtime_ms: number;
  created_ms: number | null;
  width: number;
  height: number;
  quality: string;
  tags_json: string;
  enriched: number;
};

function rowToMeta(row: RawRow): CachedFileMeta {
  let tags: string[] = [];
  if (row.tags_json && row.tags_json !== '[]') {
    try {
      const parsed = JSON.parse(row.tags_json);
      if (Array.isArray(parsed)) tags = parsed;
    } catch {}
  }
  return {
    path: row.path,
    size: row.size,
    mtimeMs: row.mtime_ms,
    createdMs: row.created_ms ?? null,
    width: row.width || 0,
    height: row.height || 0,
    quality: row.quality as ImageQuality,
    tags,
    enriched: Boolean(row.enriched),
  };
}

export function loadPrefixCache(folder: string): Map<string, CachedFileMeta> {
  const map = new Map<string, CachedFileMeta>();
  try {
    ensureDb();
    const clean = folder.endsWith('/') ? folder : `${folder}/`;
    const upper = `${folder.replace(/\/+$/, '')}0`; // ASCII '/' is 47, '0' is 48
    const rows = stmtRange!.all(clean, upper) as RawRow[];
    for (const r of rows) {
      map.set(r.path, rowToMeta(r));
    }
  } catch {
    // Cache read failure is non-fatal
  }
  return map;
}

export function getCachedMetaIfFresh(filePath: string, size: number, mtimeMs: number): CachedFileMeta | null {
  try {
    ensureDb();
    const row = stmtGet!.get(filePath) as RawRow | undefined;
    if (!row) return null;
    if (row.size !== size || Math.abs(row.mtime_ms - mtimeMs) > 1) return null;
    return rowToMeta(row);
  } catch {
    return null;
  }
}

export function upsertCachedMetaBatch(items: CachedFileMeta[]): void {
  if (items.length === 0) return;
  try {
    const db = ensureDb();
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        stmtUpsert!.run(
          item.path,
          item.size,
          item.mtimeMs,
          item.createdMs,
          item.width,
          item.height,
          item.quality,
          JSON.stringify(item.tags || []),
          item.enriched ? 1 : 0,
          now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  } catch {
    // Cache writes must never fail a scan
  }
}
