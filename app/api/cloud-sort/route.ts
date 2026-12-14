import { NextRequest, NextResponse } from 'next/server';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export const runtime = 'nodejs';

let activeCloudWorker: ChildProcessWithoutNullStreams | null = null;

function hasClaudeCli(): boolean {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];
  if (candidates.some((p) => fs.existsSync(p))) return true;
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return pathDirs.some((dir) => fs.existsSync(path.join(dir, 'claude')));
}

export async function GET() {
  const claudeAvailable = hasClaudeCli();
  const geminiConfigured = Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim());
  return NextResponse.json({ claudeAvailable, geminiConfigured });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { paths, provider = 'claude', geminiApiKey = '', force = false, model } = body || {};

    if (!paths || !Array.isArray(paths) || paths.length === 0) {
      return NextResponse.json({ error: 'Invalid or empty paths payload' }, { status: 400 });
    }

    const venvPython = path.join(/*turbopackIgnore: true*/ process.cwd(), '.venv', 'bin', 'python3');
    const pythonBin = fs.existsSync(/*turbopackIgnore: true*/ venvPython) ? venvPython : 'python3';
    const workerScript = path.join(/*turbopackIgnore: true*/ process.cwd(), 'scripts', 'cloud_sort_worker.py');

    if (!fs.existsSync(/*turbopackIgnore: true*/ workerScript)) {
      return NextResponse.json(
        { error: 'Cloud sort worker script is missing.' },
        { status: 500 }
      );
    }

    const encoder = new TextEncoder();
    let workerAbortHandler: (() => void) | null = null;

    const stream = new ReadableStream({
      start(controller) {
        const sendEvent = (data: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            // Stream closed
          }
        };

        if (activeCloudWorker && activeCloudWorker.pid && !activeCloudWorker.killed) {
          try {
            process.kill(-activeCloudWorker.pid, 'SIGKILL');
          } catch {
            try {
              activeCloudWorker.kill('SIGKILL');
            } catch {
              // Ignore cleanup failures
            }
          }
          activeCloudWorker = null;
        }

        const child = spawn(pythonBin, [workerScript], {
          cwd: process.cwd(),
          detached: true,
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
          },
        });
        activeCloudWorker = child;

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
              // Ignore
            }
          }
          if (activeCloudWorker === child) activeCloudWorker = null;
        };

        const onAbort = () => {
          killWorkerGroup();
        };
        workerAbortHandler = onAbort;
        request.signal.addEventListener('abort', onAbort);

        const handleWorkerEvent = (parsed: Record<string, unknown>) => {
          if (String(parsed.type || '') === 'done') sentDone = true;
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
              // Ignore non-JSON output
            }
          }
        });

        child.stderr.on('data', (chunk: Buffer) => {
          stderrBuffer += chunk.toString('utf8');
        });

        child.on('error', (err) => {
          request.signal.removeEventListener('abort', onAbort);
          if (activeCloudWorker === child) activeCloudWorker = null;
          sendEvent({ type: 'error', message: `Failed to start cloud sort worker: ${err.message}` });
          if (!sentDone) sendEvent({ type: 'done' });
          controller.close();
        });

        child.on('close', (code) => {
          request.signal.removeEventListener('abort', onAbort);
          if (activeCloudWorker === child) activeCloudWorker = null;
          if (stdoutBuffer.trim()) {
            try {
              handleWorkerEvent(JSON.parse(stdoutBuffer.trim()));
            } catch {
              // Ignore trailing partial text
            }
          }
          if (code !== 0 && !request.signal.aborted && !sentDone) {
            sendEvent({
              type: 'error',
              message: stderrBuffer.trim() || `Cloud sort worker exited with code ${code}`,
            });
          }
          if (!sentDone) {
            sendEvent({ type: 'done' });
          }
          controller.close();
        });

        child.stdin.write(
          JSON.stringify({
            paths,
            provider,
            geminiApiKey: typeof geminiApiKey === 'string' ? geminiApiKey : '',
            force: Boolean(force),
            model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
          })
        );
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
        Connection: 'keep-alive',
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Cloud sort request failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
