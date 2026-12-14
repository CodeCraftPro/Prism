'use client';

import { useEffect, useMemo, useRef, type CSSProperties } from 'react';

export interface TextAnimationCollectionProps {
  variant?: 'threeui-intro';
  text?: string;
  mode?: 'light' | 'dark';
  hue?: number;
  saturation?: number;
  brightness?: number;
  className?: string;
  style?: CSSProperties;
}

const END_TIME = 1.7;
const HOLD_TIME = 1.1;
const SCENE_DUR = 1.72;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a || 1e-6), 0, 1);
const eOut = (t: number) => 1 - Math.pow(1 - t, 3);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function TextAnimationCollection({
  variant = 'threeui-intro',
  text = 'Prism',
  mode = 'dark',
  hue = 0,
  saturation = 1,
  brightness = 1,
  className = '',
  style,
}: TextAnimationCollectionProps) {
  const charRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const glyphs = useMemo(() => {
    const r = rng(7719);
    return Array.from(text).map((ch) => ({
      ch: ch === ' ' ? '\u00a0' : ch,
      jx: r() * 2 - 1,
      jy: r() * 2 - 1,
      delay: r(),
    }));
  }, [text]);

  useEffect(() => {
    if (variant !== 'threeui-intro') return undefined;

    const reduce =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

    const applyFrame = (p: number) => {
      for (let i = 0; i < glyphs.length; i++) {
        const node = charRefs.current[i];
        if (!node) continue;
        const j = glyphs[i];
        const a = reduce ? 1 : eOut(clamp(seg(p, 0.02, 0.5) * 1.5 - j.delay * 0.5, 0, 1));
        const tx = j.jx * 62 * (1 - a);
        const ty = j.jy * 34 * (1 - a);
        const sc = lerp(1.24, 1, a);
        const op = Math.min(1, a * 1.6);
        const sep = (1 - a) * 11;

        node.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${sc.toFixed(3)})`;
        node.style.opacity = op.toFixed(3);
        node.style.textShadow =
          sep > 0.4
            ? `${(-sep).toFixed(1)}px 0 rgba(255,64,72,.85), ${sep.toFixed(1)}px 0 rgba(64,255,190,.8), 0 ${(sep * 0.55).toFixed(1)}px rgba(96,124,255,.8)`
            : 'none';
        node.style.filter = sep > 0.7 ? `blur(${(sep * 0.3).toFixed(2)}px)` : 'none';
      }
    };

    if (reduce) {
      applyFrame(1);
      return undefined;
    }

    const cycle = END_TIME + HOLD_TIME;
    const startedAt = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const cycleTime = ((now - startedAt) / 1000) % cycle;
      const t = Math.min(cycleTime, END_TIME);
      const p = clamp(t / SCENE_DUR, 0, 1);
      applyFrame(p);
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [glyphs, variant]);

  const safeHue = clamp(hue, -180, 180);
  const safeSat = clamp(saturation, 0, 2);
  const safeBri = clamp(brightness, 0.35, 1.65);
  const containerFilter =
    safeHue === 0 && safeSat === 1 && safeBri === 1
      ? undefined
      : `hue-rotate(${safeHue}deg) saturate(${safeSat}) brightness(${safeBri})`;

  return (
    <div
      data-mode={mode}
      className={`inline-flex items-center justify-center select-none overflow-visible ${className}`}
      style={{
        color: mode === 'light' ? '#17171a' : '#f5f5f7',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif',
        fontWeight: 600,
        letterSpacing: '-0.02em',
        lineHeight: 1,
        filter: containerFilter,
        ...style,
      }}
      aria-label={text}
    >
      <span className="whitespace-nowrap inline-flex items-center justify-center">
        {glyphs.map((g, idx) => (
          <span
            key={idx}
            ref={(el) => {
              charRefs.current[idx] = el;
            }}
            style={{
              display: 'inline-block',
              willChange: 'transform, opacity, filter',
            }}
          >
            {g.ch}
          </span>
        ))}
      </span>
    </div>
  );
}

export default TextAnimationCollection;
