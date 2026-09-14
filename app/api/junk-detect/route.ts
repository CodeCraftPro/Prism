import { NextRequest, NextResponse } from 'next/server';
import { pipeline, env } from '@xenova/transformers';

export const runtime = 'nodejs';

// Disable local models fallback to force fetching from HF Hub for the first time
env.allowLocalModels = false;
env.allowRemoteModels = true;

// Singleton for the Vision model
let visionClassifier: any = null;
let isModelLoading = false;

async function getVisionClassifier() {
  if (visionClassifier) return visionClassifier;
  if (isModelLoading) {
    // Wait until it's loaded if concurrent requests come in
    while (isModelLoading) await new Promise(r => setTimeout(r, 500));
    return visionClassifier;
  }
  
  isModelLoading = true;
  try {
    // We use a zero-shot image classification model
    visionClassifier = await pipeline('zero-shot-image-classification', 'Xenova/clip-vit-base-patch32');
  } catch (error) {
    console.error('Failed to load vision classifier:', error);
  } finally {
    isModelLoading = false;
  }
  
  return visionClassifier;
}

export async function POST(request: NextRequest) {
  try {
    const { paths } = await request.json();
    
    if (!paths || !Array.isArray(paths)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendEvent = (type: string, data: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
        };

        sendEvent('status', { message: 'Loading AI Models...', total: paths.length });
        
        // Ensure model is loaded before processing
        const classifier = await getVisionClassifier();
        if (!classifier) {
          sendEvent('error', { message: 'Failed to load Vision Model.' });
          controller.close();
          return;
        }

        sendEvent('status', { message: 'Analyzing images...', total: paths.length });

        for (let i = 0; i < paths.length; i++) {
          const path = paths[i];
          if (request.signal.aborted) break;

          try {
            sendEvent('progress', { current: i + 1, path });
            
            // Vision Classification
            // Ask the AI to classify the image
            const labels = ['internet meme', 'webcomic', 'social media screenshot', 'camera photograph', 'landscape', 'portrait', 'document'];
            const output = await classifier(path, labels);
            
            // Output is sorted by score descending
            const topLabel = output[0].label;
            const topScore = output[0].score;
            
            let isJunk = false;
            let reason = '';

            if ((topLabel === 'internet meme' || topLabel === 'webcomic' || topLabel === 'social media screenshot' || topLabel === 'document') && topScore > 0.4) {
              isJunk = true;
              reason = `AI identified as ${topLabel} (${(topScore * 100).toFixed(1)}%)`;
            }

            sendEvent('result', { path, isJunk, reason });
            
          } catch (err: any) {
            console.error(`Failed to analyze ${path}:`, err);
            // Skip errors on individual files
          }
        }

        sendEvent('done', {});
        controller.close();
      }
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
