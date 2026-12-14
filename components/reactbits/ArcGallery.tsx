"use client";

import { useEffect, useRef, type ReactNode } from "react";

export type ArcItem = {
  /** The picture. */
  image: string;
  /** The name above the picture. */
  title: string;
  /** A line or two under the picture. */
  caption?: string;
  /** Where the panel links to, if anywhere. */
  href?: string;
};

type Props = {
  items: ArcItem[];
  /** How far the strip curves when you scroll fast. 0 keeps it flat. */
  curve?: number;
  /** How far the pictures split into colour at speed. 0 for none. */
  split?: number;
  /** The picture's width as a multiple of its height. */
  ratio?: number;
  /** How far the pictures drift inside their frames as they cross the screen. 0 for none. */
  parallax?: number;
  /** Colour of the names. */
  accent?: string;
  /** Colour of the captions. */
  ink?: string;
  /** Font weight of the names. */
  titleWeight?: number;
  /** Font weight of the captions. */
  captionWeight?: number;
  /** Whether titles and captions are drawn onto the carousel cards. */
  showCaptions?: boolean;
  /** Called when a card is clicked. */
  onItemClick?: (item: ArcItem, index: number, event: MouseEvent) => void;
  /** Called when a card is right-clicked. */
  onItemContextMenu?: (item: ArcItem, index: number, event: MouseEvent) => void;
  /** Called whenever the center-focused item index changes. */
  onActiveChange?: (index: number) => void;
  /** The round button that follows the pointer over a panel. Leave it out for none. */
  cursor?: ReactNode;
  /** Layers inside the screen, under the strip: a background, a heading. */
  children?: ReactNode;
  className?: string;
};

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const MAX_CACHED_SLOTS = 48;

const VERT = `#version 300 es
in vec2 aPos;
uniform vec2 uView;
uniform vec2 uCenter;
uniform vec2 uSize;
uniform float uBend;
uniform float uDist;
uniform float uReveal;
out vec2 vUv;
out float vBack;
void main() {
  vec2 p = uCenter + aPos * uSize + vec2(0.0, (1.0 - uReveal) * uSize.y * 0.22);
  float nx = p.x / (uView.x * 0.5);
  float g = exp(-pow(nx / 0.5, 2.0));
  float z = uBend * uDist * (0.2 * g - 0.1);
  float s = uDist / (uDist - z);
  gl_Position = vec4(p.x * s / (uView.x * 0.5), -p.y * s / (uView.y * 0.5), 0.0, 1.0);
  vUv = aPos + 0.5;
  vBack = clamp(-z / (uDist * 0.2), 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uText;
uniform sampler2D uPhoto;
uniform vec2 uSize;
uniform vec4 uImg;
uniform float uRadius;
uniform float uPhotoAspect;
uniform float uPhotoReady;
uniform float uPar;
uniform float uSplit;
uniform float uReveal;
in vec2 vUv;
in float vBack;
out vec4 o;

vec2 photoUv(vec2 local) {
  float rect = uImg.z / uImg.w;
  vec2 fit = rect > uPhotoAspect ? vec2(1.0, uPhotoAspect / rect) : vec2(rect / uPhotoAspect, 1.0);
  fit /= 1.18;
  return (local - 0.5) * fit + 0.5 + vec2(uPar * (1.0 - fit.x) * 0.5, 0.0);
}

void main() {
  float edge = 1.0 - uReveal * 1.12;
  float shown = smoothstep(edge - 0.06, edge + 0.06, vUv.y);
  if (shown <= 0.0) discard;
  vec2 split = vec2(uSplit, 0.0);

  vec4 tc = texture(uText, vUv);
  vec4 text = vec4(texture(uText, vUv + split).r, tc.g, texture(uText, vUv - split).b, tc.a);
  text.a = max(text.a, max(text.r, text.b));

  vec2 px = vUv * uSize;
  vec2 hs = uImg.zw * 0.5;
  vec2 q = abs(px - (uImg.xy + hs)) - hs + uRadius;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;
  float inside = 1.0 - smoothstep(-0.75, 0.75, d);
  vec2 local = (px - uImg.xy) / uImg.zw;
  vec2 puv = photoUv(local);
  vec3 rawPhoto = vec3(texture(uPhoto, puv + split * 1.4).r, texture(uPhoto, puv).g, texture(uPhoto, puv - split * 1.4).b);
  vec3 photo = mix(vec3(0.08, 0.085, 0.105), rawPhoto, uPhotoReady);

  vec4 col = vec4(photo, 1.0) * inside + text * (1.0 - inside);
  col.rgb *= 1.0 - vBack * 0.22;
  o = col * shown;
}`;

interface CachedPanelMedia {
  img: HTMLImageElement;
  photoTex: WebGLTexture | null;
  textTex: WebGLTexture | null;
  ready: number;
  aspect: number;
}

export function ArcGallery({
  items,
  curve = 1,
  split = 1,
  parallax = 1,
  ratio = 1.48,
  accent = "#9db4ff",
  ink = "rgba(255,255,255,0.7)",
  titleWeight = 500,
  captionWeight = 400,
  showCaptions = false,
  onItemClick,
  onItemContextMenu,
  onActiveChange,
  cursor,
  children,
  className = "",
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const settings = useRef({ curve, split, parallax, showCaptions, onItemClick, onItemContextMenu, onActiveChange });
  useEffect(() => {
    settings.current = { curve, split, parallax, showCaptions, onItemClick, onItemContextMenu, onActiveChange };
  });

  useEffect(() => {
    const pane = panel.current;
    const el = canvas.current;
    if (!pane || !el || items.length === 0) return undefined;
    const dot = pane.querySelector<HTMLDivElement>("[data-cursor]");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const gl = el.getContext("webgl2", { premultipliedAlpha: true, antialias: true });
    if (!gl) return undefined;
    const n = items.length;

    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn("ArcGallery shader:", gl.getShaderInfoLog(s));
      return s;
    };
    const vs = shader(gl.VERTEX_SHADER, VERT);
    const fs = shader(gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    const SX = 48;
    const SY = 6;
    const verts: number[] = [];
    for (let j = 0; j <= SY; j++) for (let i = 0; i <= SX; i++) verts.push(i / SX - 0.5, j / SY - 0.5);
    const idx: number[] = [];
    for (let j = 0; j < SY; j++)
      for (let i = 0; i < SX; i++) {
        const a = j * (SX + 1) + i;
        idx.push(a, a + 1, a + SX + 1, a + 1, a + SX + 2, a + SX + 1);
      }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    const u = (name: string) => gl.getUniformLocation(prog, name);
    const U = {
      view: u("uView"),
      center: u("uCenter"),
      size: u("uSize"),
      bend: u("uBend"),
      dist: u("uDist"),
      split: u("uSplit"),
      reveal: u("uReveal"),
      text: u("uText"),
      photo: u("uPhoto"),
      img: u("uImg"),
      radius: u("uRadius"),
      aspect: u("uPhotoAspect"),
      ready: u("uPhotoReady"),
      par: u("uPar"),
    };

    // Shared 1x1 transparent textures for empty text or loading images
    const emptyTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, emptyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));

    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    const maxAniso = anisotropy ? Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;

    let disposed = false;
    const cache = new Map<number, CachedPanelMedia>();

    const family = getComputedStyle(pane).fontFamily;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let size = { w: 0, h: 0, img: 0, top: 0, name: 0, cap: 0, wrap: 0 };
    let gap = 0;

    const paintText = (i: number, entry: CachedPanelMedia) => {
      if (disposed || !settings.current.showCaptions) return;
      const it = items[i];
      const cw = Math.round(size.w * dpr);
      const ch = Math.round(size.h * dpr);
      if (!cw || !ch) return;
      const c = document.createElement("canvas");
      c.width = cw;
      c.height = ch;
      const g = c.getContext("2d");
      if (g) {
        if (it.title) {
          const name = size.name * dpr;
          g.font = `${titleWeight} ${name}px ${family}`;
          g.fillStyle = accent;
          g.textBaseline = "top";
          g.fillText(it.title, 0, 0);
        }
        const top = size.top * dpr;
        const ih = size.img * dpr;
        if (it.caption) {
          const fsz = size.cap * dpr;
          g.font = `${captionWeight} ${fsz}px ${family}`;
          g.fillStyle = ink;
          let line = "";
          let y = top + ih + fsz * 1.1;
          for (const word of it.caption.split(" ")) {
            const test = line ? `${line} ${word}` : word;
            if (g.measureText(test).width > size.wrap * dpr && line) {
              g.fillText(line, 0, y);
              line = word;
              y += fsz * 1.35;
            } else line = test;
          }
          if (line) g.fillText(line, 0, y);
        }
      }
      if (!entry.textTex) entry.textTex = gl.createTexture();
      if (!entry.textTex) return;
      gl.bindTexture(gl.TEXTURE_2D, entry.textTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };

    const getPanelMedia = (i: number): CachedPanelMedia => {
      const existing = cache.get(i);
      if (existing) {
        // Refresh LRU order
        cache.delete(i);
        cache.set(i, existing);
        return existing;
      }

      if (cache.size >= MAX_CACHED_SLOTS) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldest = cache.get(oldestKey);
          if (oldest) {
            oldest.img.onload = null;
            oldest.img.src = "";
            if (oldest.photoTex) gl.deleteTexture(oldest.photoTex);
            if (oldest.textTex) gl.deleteTexture(oldest.textTex);
          }
          cache.delete(oldestKey);
        }
      }

      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";

      const entry: CachedPanelMedia = {
        img,
        photoTex: null,
        textTex: null,
        ready: 0,
        aspect: ratio,
      };
      cache.set(i, entry);

      img.onload = () => {
        if (disposed || cache.get(i) !== entry || !img.naturalWidth) return;
        const tex = gl.createTexture();
        if (!tex) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (anisotropy && maxAniso > 0) {
          gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
        }
        entry.photoTex = tex;
        entry.aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        entry.ready = 1;
        wake();
      };
      img.src = items[i].image;
      if (settings.current.showCaptions) paintText(i, entry);
      return entry;
    };

    const layout = () => {
      W = pane.clientWidth;
      H = pane.clientHeight;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.round(W * dpr);
      el.height = Math.round(H * dpr);
      const phone = W < 640;
      const upright = !phone && W < 1024 && H > W;
      const hasCap = settings.current.showCaptions;
      const w = phone
        ? Math.min(W * 0.82, 420)
        : upright
        ? Math.min(W * 0.68, 580)
        : Math.min(W * 0.42, 660, (H * 0.74) / (hasCap ? 0.044 * 1.6 + 1 / ratio + 0.033 * 5.15 : 1 / ratio));
      const name = hasCap ? Math.max(w * 0.044, 15) : 0;
      const cap = hasCap ? Math.max(w * 0.033, 13) : 0;
      const wrap = phone ? w * 0.92 : w * 0.66;
      const top = hasCap ? name * 1.6 : 0;
      const img = w / ratio;
      size = {
        w,
        h: hasCap ? top + img + cap * (1.1 + 1.35 * 3) : img,
        img,
        top,
        name,
        cap,
        wrap,
      };
      gap = phone ? 14 : upright ? 18 : 22;
      if (hasCap) cache.forEach((entry, idxKey) => paintText(idxKey, entry));
    };

    let raf = 0;
    let then = performance.now();
    let started = false;
    const pos = { x: 0, v: 0 };
    const bend = { x: 0, v: 0 };
    const drag = { off: 0, vel: 0, down: false, x: 0, t: 0, v: 0, moved: 0, id: -1 };
    const born = performance.now();
    const ptr = { x: 0, y: 0, tx: 0, ty: 0, on: 0, inside: false };
    let hovered = -1;
    let activeReported = -1;
    const hits: { x: number; i: number }[] = [];

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - then) / 1000);
      then = now;
      const { curve, split, parallax } = settings.current;

      const stepPx = size.w + gap;
      if (!drag.down) {
        drag.off += drag.vel * dt;
        drag.vel *= Math.exp(-dt * 2.2);
      }
      const goal = drag.off;
      if (!started) {
        pos.x = goal;
        started = true;
      }
      const sub = Math.ceil(dt / 0.008);
      for (let q = 0; q < sub; q++) {
        const h = dt / sub;
        pos.v += (34 * (goal - pos.x) - 2 * Math.sqrt(34) * 0.95 * pos.v) * h;
        pos.x += pos.v * h;
        const target = reduced ? 0 : Math.min(1.4, Math.abs(pos.v) * 0.55) * curve;
        bend.v += (28 * (target - bend.x) - 2 * Math.sqrt(28) * 0.8 * bend.v) * h;
        bend.x += bend.v * h;
      }
      const spl = reduced ? 0 : clamp(pos.v * 0.0022, -0.008, 0.008) * split;

      const centerSlot = Math.round(pos.x);
      const centerIdx = ((centerSlot % n) + n) % n;
      if (centerIdx !== activeReported) {
        activeReported = centerIdx;
        settings.current.onActiveChange?.(centerIdx);
      }

      gl.viewport(0, 0, el.width, el.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.uniform2f(U.view, W, H);
      gl.uniform2f(U.size, size.w, size.h);
      gl.uniform1f(U.bend, bend.x);
      gl.uniform1f(U.dist, Math.max(900, W * 1.1));
      gl.uniform1f(U.split, spl);
      gl.uniform1i(U.text, 0);
      gl.uniform1i(U.photo, 1);
      gl.uniform4f(U.img, 0, size.top, size.w, size.img);
      gl.uniform1f(U.radius, 12);

      const cy = settings.current.showCaptions ? H * 0.06 : 0;
      hovered = -1;
      hits.length = 0;
      let cursorMoving = false;

      const since = reduced ? 99 : (performance.now() - born) / 1000;
      const base = Math.floor(pos.x);
      const reach = Math.ceil((W / 2 + size.w) / Math.max(1, stepPx)) + 1;
      for (let k = base - reach; k <= base + reach; k++) {
        const i = ((k % n) + n) % n;
        const x = (k - pos.x) * stepPx;
        if (Math.abs(x) > W / 2 + size.w) continue;
        const t = clamp((since - 0.08 - ((x + W / 2) / Math.max(1, W)) * 0.35) / 0.85);
        const rv = 1 - (1 - t) ** 3;
        if (rv <= 0) continue;

        const media = getPanelMedia(i);
        gl.uniform1f(U.reveal, rv);
        gl.uniform1f(U.par, reduced ? 0 : clamp(x / Math.max(1, W * 0.5), -1.4, 1.4) * parallax);
        gl.uniform1f(U.aspect, media.aspect || ratio);
        gl.uniform1f(U.ready, media.ready);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, media.photoTex || emptyTex);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, media.textTex || emptyTex);
        gl.uniform2f(U.center, x, cy);
        hits.push({ x, i });
        gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);

        const top = cy - size.h / 2 + size.top;
        if (ptr.inside && !drag.down && Math.abs(ptr.tx - x) < size.w / 2 && ptr.ty > top && ptr.ty < top + size.img) {
          hovered = i;
        }
      }

      if (dot) {
        const k = 1 - Math.exp(-dt * 10);
        ptr.x += (ptr.tx - ptr.x) * k;
        ptr.y += (ptr.ty - ptr.y) * k;
        const onGoal = hovered >= 0 && !reduced ? 1 : 0;
        if (Math.abs(ptr.tx - ptr.x) + Math.abs(ptr.ty - ptr.y) > 0.3 || Math.abs(onGoal - ptr.on) > 1e-3) cursorMoving = true;
        ptr.on += (onGoal - ptr.on) * (1 - Math.exp(-dt * 9));
        dot.style.transform = `translate3d(${(W / 2 + ptr.x).toFixed(1)}px, ${(H / 2 + ptr.y).toFixed(1)}px, 0) translate(-50%, -50%) scale(${ptr.on.toFixed(3)})`;
      }
      el.style.cursor = hovered >= 0 ? "pointer" : "grab";

      const moving =
        (Number.isFinite(since) && since < 1.5) ||
        Math.abs(goal - pos.x) > 1e-4 ||
        Math.abs(pos.v) > 1e-3 ||
        bend.x > 1e-3 ||
        Math.abs(bend.v) > 1e-3 ||
        drag.down ||
        Math.abs(drag.vel) > 1e-3 ||
        cursorMoving;
      if (visible && moving) raf = requestAnimationFrame(frame);
      else running = false;
    };

    let running = false;
    let visible = true;
    const wake = () => {
      if (running || !visible || disposed) return;
      running = true;
      then = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        wake();
      },
      { rootMargin: "100px" }
    );
    io.observe(pane);

    layout();
    let timer = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        layout();
        wake();
      }, 60);
    });
    ro.observe(pane);
    wake();

    const hitAtPointer = (clientX: number, clientY: number) => {
      const b = pane.getBoundingClientRect();
      const tx = clientX - b.left - b.width / 2;
      const ty = clientY - b.top - b.height / 2;
      const cy = settings.current.showCaptions ? H * 0.06 : 0;
      const top = cy - size.h / 2 + size.top;
      const found = hits.find((h) => Math.abs(tx - h.x) < size.w / 2 && ty > top && ty < top + size.img);
      return found ? found.i : -1;
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const b = pane.getBoundingClientRect();
      ptr.tx = e.clientX - b.left - b.width / 2;
      ptr.ty = e.clientY - b.top - b.height / 2;
      if (!ptr.inside) {
        ptr.x = ptr.tx;
        ptr.y = ptr.ty;
      }
      ptr.inside = true;
      wake();
    };
    const onLeave = () => {
      ptr.inside = false;
      wake();
    };
    const onDown = (e: PointerEvent) => {
      if (reduced || e.button !== 0) return;
      drag.down = true;
      drag.id = e.pointerId;
      drag.x = e.clientX;
      drag.t = performance.now();
      drag.v = 0;
      drag.vel = 0;
      drag.moved = 0;
      wake();
    };
    const onDrag = (e: PointerEvent) => {
      if (!drag.down || e.pointerId !== drag.id) return;
      const now = performance.now();
      const dx = e.clientX - drag.x;
      drag.moved += Math.abs(dx);
      if (drag.moved > 6 && !pane.hasPointerCapture(e.pointerId)) pane.setPointerCapture(e.pointerId);
      const step = Math.max(1, size.w + gap);
      drag.off -= dx / step;
      const v = -dx / step / Math.max(0.008, (now - drag.t) / 1000);
      drag.v += (v - drag.v) * 0.35;
      drag.x = e.clientX;
      drag.t = now;
    };
    const onUp = (e: PointerEvent) => {
      if (!drag.down || e.pointerId !== drag.id) return;
      drag.down = false;
      drag.vel = clamp(drag.v, -6, 6);
      wake();
    };
    const onClick = (e: MouseEvent) => {
      if (drag.moved > 6) return;
      let at = hovered;
      if (at < 0) at = hitAtPointer(e.clientX, e.clientY);
      if (at < 0) return;
      const item = items[at];
      settings.current.onItemClick?.(item, at, e);
      if (!settings.current.onItemClick && item.href) window.location.assign(item.href);
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!settings.current.onItemContextMenu) return;
      let at = hovered;
      if (at < 0) at = hitAtPointer(e.clientX, e.clientY);
      if (at < 0) at = ((Math.round(pos.x) % n) + n) % n;
      const item = items[at];
      if (!item) return;
      e.preventDefault();
      settings.current.onItemContextMenu(item, at, e);
    };
    const onWheel = (e: WheelEvent) => {
      if (reduced) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1;
      const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
      drag.vel = 0;
      drag.off += (d / Math.max(1, size.w + gap)) * 0.9;
      wake();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") {
        drag.vel = 0;
        drag.off = Math.round(drag.off) + 1;
        wake();
      } else if (e.key === "ArrowLeft") {
        drag.vel = 0;
        drag.off = Math.round(drag.off) - 1;
        wake();
      }
    };

    pane.addEventListener("wheel", onWheel, { passive: false });
    pane.addEventListener("pointermove", onMove);
    pane.addEventListener("pointerleave", onLeave);
    pane.addEventListener("pointerdown", onDown);
    pane.addEventListener("pointermove", onDrag);
    pane.addEventListener("pointerup", onUp);
    pane.addEventListener("pointercancel", onUp);
    el.addEventListener("click", onClick);
    el.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      clearTimeout(timer);
      ro.disconnect();
      pane.removeEventListener("pointermove", onMove);
      pane.removeEventListener("pointerleave", onLeave);
      pane.removeEventListener("wheel", onWheel);
      pane.removeEventListener("pointerdown", onDown);
      pane.removeEventListener("pointermove", onDrag);
      pane.removeEventListener("pointerup", onUp);
      pane.removeEventListener("pointercancel", onUp);
      el.removeEventListener("click", onClick);
      el.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
      cache.forEach((entry) => {
        entry.img.onload = null;
        entry.img.src = "";
        if (entry.photoTex) gl.deleteTexture(entry.photoTex);
        if (entry.textTex) gl.deleteTexture(entry.textTex);
      });
      cache.clear();
      gl.deleteTexture(emptyTex);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [items, accent, ink, titleWeight, captionWeight, ratio]);

  return (
    <section className={`relative ${className}`}>
      <div ref={panel} className="relative h-[calc(100dvh-104px)] min-h-[520px] touch-pan-y overflow-hidden select-none">
        {children}
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        {cursor && (
          <div
            data-cursor
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 z-10 will-change-transform"
            style={{ transform: "scale(0)" }}
          >
            {cursor}
          </div>
        )}
        <ul className="sr-only">
          {items.slice(0, 60).map((it, i) => (
            <li key={i}>{it.href ? <a href={it.href}>{`${it.title}. ${it.caption ?? ""}`}</a> : `${it.title}. ${it.caption ?? ""}`}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export default ArcGallery;
