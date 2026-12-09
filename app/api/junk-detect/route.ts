import { NextRequest, NextResponse } from 'next/server';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

export const runtime = 'nodejs';

let activeWorkerChild: ChildProcessWithoutNullStreams | null = null;

export async function POST(request: NextRequest) {
  try {
    const { paths } = await request.json();

    if (!paths || !Array.isArray(paths)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const venvPython = path.join(/*turbopackIgnore: true*/ process.cwd(), '.venv', 'bin', 'python3');
    const pythonBin = fs.existsSync(/*turbopackIgnore: true*/ venvPython) ? venvPython : 'python3';
    const workerScript = path.join(/*turbopackIgnore: true*/ process.cwd(), 'scripts', 'meme_detect_worker.py');

    if (!fs.existsSync(/*turbopackIgnore: true*/ workerScript)) {
      return NextResponse.json(
        { error: 'Junk detection worker script is missing.' },
        { status: 500 }
      );
    }

    const encoder = new TextEncoder();
    const scanStartedAt = Date.now();
    const logsDir = path.join(process.cwd(), 'scan-logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = path.join(logsDir, `junk-scan-${stamp}.jsonl`);
    const logStream = fs.createWriteStream(logPath, { flags: 'a', encoding: 'utf8' });

    const writeLog = (entry: Record<string, unknown>) => {
      try {
        logStream.write(JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
      } catch {
        // Ignore log write errors so scanning is never interrupted
      }
    };

    const categoryCounts: Record<string, number> = {};
    let junkCount = 0;
    let scannedCount = 0;

    writeLog({ type: 'scan_start', totalFiles: paths.length, logFile: logPath });

    let workerAbortHandler: (() => void) | null = null;

    const stream = new ReadableStream({
      start(controller) {
        const sendEvent = (data: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            // Controller may already be closed
          }
        };

        let finalized = false;
        const finalizeLog = (aborted: boolean) => {
          if (finalized) return;
          finalized = true;
          writeLog({
            type: 'scan_end',
            aborted,
            durationMs: Date.now() - scanStartedAt,
            scannedCount,
            junkCount,
            categoryCounts,
          });
          logStream.end();
        };

        // Ensure no stale background worker holds the cache DB lock or leaves child Vision orphans
        if (activeWorkerChild && activeWorkerChild.pid && !activeWorkerChild.killed) {
          try {
            process.kill(-activeWorkerChild.pid, 'SIGKILL');
          } catch {
            try { activeWorkerChild.kill('SIGKILL'); } catch { /* ignore */ }
          }
          activeWorkerChild = null;
        }

        const child = spawn(pythonBin, [workerScript], {
          cwd: process.cwd(),
          detached: true,
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
          },
        });
        activeWorkerChild = child;

        let stdoutBuffer = '';
        let stderrBuffer = '';
        let sentDone = false;

        const killWorkerGroup = () => {
          try {
            if (child.pid) process.kill(-child.pid, 'SIGKILL');
          } catch {
            try {
              if (!child.killed) child.kill('SIGKILL');
            } catch {
              // Ignore cleanup failure
            }
          }
          if (activeWorkerChild === child) activeWorkerChild = null;
        };

        const onAbort = () => {
          killWorkerGroup();
          finalizeLog(true);
        };
        workerAbortHandler = onAbort;
        request.signal.addEventListener('abort', onAbort);

        const handleWorkerEvent = (parsed: Record<string, unknown>) => {
          const eventType = String(parsed.type || '');
          if (eventType === 'done') sentDone = true;
          if (eventType === 'result') {
            scannedCount += 1;
            const cat = String(parsed.category || 'UNKNOWN');
            categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
            if (parsed.isJunk) junkCount += 1;
            writeLog(parsed);
          } else if (eventType === 'status' || eventType === 'error') {
            writeLog(parsed);
          }
          sendEvent(parsed);
        };

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutBuffer += chunk.toString('utf8');
          const lines = stdoutBuffer.split('\n');
          stdoutBuffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            try {
              handleWorkerEvent(JSON.parse(line));
            } catch {
              // Ignore non-JSON log lines from native libraries
            }
          }
        });

        child.stderr.on('data', (chunk: Buffer) => {
          stderrBuffer += chunk.toString('utf8');
        });

        child.on('error', (err) => {
          request.signal.removeEventListener('abort', onAbort);
          if (activeWorkerChild === child) activeWorkerChild = null;
          const errEvent = { type: 'error', message: `Failed to start worker: ${err.message}` };
          writeLog(errEvent);
          sendEvent(errEvent);
          if (!sentDone) sendEvent({ type: 'done' });
          finalizeLog(false);
          controller.close();
        });

        child.on('close', (code) => {
          request.signal.removeEventListener('abort', onAbort);
          if (activeWorkerChild === child) activeWorkerChild = null;
          if (stdoutBuffer.trim()) {
            try {
              handleWorkerEvent(JSON.parse(stdoutBuffer.trim()));
            } catch {
              // Ignore trailing partial log
            }
          }

          if (code !== 0 && !request.signal.aborted && !sentDone) {
            const errEvent = {
              type: 'error',
              message: stderrBuffer.trim() || `Worker exited with code ${code}`,
            };
            writeLog(errEvent);
            sendEvent(errEvent);
          }
          if (!sentDone) {
            sendEvent({ type: 'done' });
          }
          if (!request.signal.aborted) {
            finalizeLog(false);
          }
          controller.close();
        });

        child.stdin.write(JSON.stringify({ paths }));
        child.stdin.end();
      },
      cancel() {
        if (workerAbortHandler) {
          workerAbortHandler();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
