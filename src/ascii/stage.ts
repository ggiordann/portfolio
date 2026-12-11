/*!
 * The stage follows the engine of ascii-sharks (https://github.com/stackedlol/ascii-sharks).
 * Copyright (c) 2026 drewdi. MIT License: see THIRD_PARTY_NOTICES.md.
 */
import { CellBuffer } from "./buffer";
import { clamp } from "./math";
import type { CalmZone, Grid, Pointer, Scene } from "./types";

const STEP = 1 / 60;
const MAX_STEPS = 4;
/** Sort keys carry the cell index in their low 21 bits. */
const SHIFT = 2097152;
const INTERACTIVE = "a, button, input, textarea, select, label, summary, [role=button]";

const GLYPHS: string[] = [];
const glyphString = (code: number) => (GLYPHS[code] ??= String.fromCharCode(code));
const isInteractive = (target: EventTarget | null) => target instanceof Element && target.closest(INTERACTIVE) !== null;

export interface StageOptions {
  /** Settle, draw one frame, stop. prefers-reduced-motion gets this regardless. */
  still?: boolean;
  /** Faint cell grid behind everything. Default true. */
  grid?: boolean;
  /** Glyph font weight. Default 500. */
  weight?: number;
  /** Hover and click input. Default true. */
  pointer?: boolean;
  /** Report page scroll to the scene (for a fixed canvas behind a scrolling page). Default false. */
  scroll?: boolean;
  /** The calm zone to start with, so a reduced-motion still is settled around the headline from the first frame. */
  calm?: CalmZone | null;
}

/** A finger counts as a tap, not a scroll, if it lifts this soon and this close to where it landed. */
const TAP_MS = 350;
const TAP_PX = 10;
/** After a tap the scene keeps "seeing" that point for this long. */
const TAP_HOLD_MS = 1500;
/** A finger landing this soon after the page last scrolled is stopping a fling, not tapping. */
const FLING_MS = 150;
/** Reduced motion: how long the page must sit still before a still frame is settled again around moved text. */
const RESETTLE_MS = 200;

export interface StageStats {
  /** Smoothed milliseconds per frame. */
  stepMs: number;
  renderMs: number;
  paintMs: number;
  /** Blocks + specks + glyphs painted last frame. */
  drawn: number;
}

/**
 * Hosts a Scene on a canvas: sizes the cell grid, runs a fixed-timestep loop,
 * feeds it the pointer, pauses off-screen, honours reduced motion, and paints
 * the scene's CellBuffer in batches of one fill style each.
 */
export class AsciiStage {
  readonly buf = new CellBuffer();
  readonly pointer: Pointer = { x: -1e4, y: -1e4, vx: 0, vy: 0, active: false };
  calm: CalmZone | null = null;
  grid: Grid = { width: 0, height: 0, cols: 0, rows: 0, cw: 12, ch: 18, dpr: 1 };
  stats: StageStats = { stepMs: 0, renderMs: 0, paintMs: 0, drawn: 0 };
  time = 0;

  private ctx: CanvasRenderingContext2D;
  private bg = document.createElement("canvas");
  private raf = 0;
  private last = 0;
  private acc = 0;
  private visible = true;
  private disposed = false;
  private seeded = false;
  private still: boolean;
  private showGrid: boolean;
  private weight: number;
  private fontFamily = "ui-monospace, Menlo, monospace";
  private fontPx = 13;
  private order = new Float64Array(0);
  private styles = new Map<number, string>();
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private resizeObserver: ResizeObserver;
  private intersectionObserver: IntersectionObserver;
  private lastMove = 0;
  private trackScroll: boolean;
  private lastScroll = 0;
  /** A finger that may turn out to be a tap: where and when it landed, the page's scroll then, and whether it was flung. */
  private tap: { sx: number; sy: number; t: number; y: number; fling: boolean } | null = null;
  /** When a tap's point stops counting as the pointer. */
  private holdUntil = 0;
  private lastScrollAt = -1e9;
  /** Watches for the screen's pixel density changing under an unchanged CSS size (a window moved to another display). */
  private dprQuery: MediaQueryList | null = null;
  /** Reduced motion: whether a still has been settled, around which calm zone, and the pending re-settle. */
  private settled = false;
  private stillCalm: CalmZone | null = null;
  private stillTimer = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    readonly scene: Scene,
    options: StageOptions = {},
  ) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas unavailable");
    this.ctx = ctx;
    this.still = options.still ?? false;
    this.showGrid = options.grid ?? true;
    this.weight = options.weight ?? 500;
    this.trackScroll = options.scroll ?? false;
    this.lastScroll = window.scrollY;
    this.calm = options.calm ?? null;
    const family = getComputedStyle(canvas).fontFamily;
    if (family) this.fontFamily = family;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.intersectionObserver = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.schedule();
    });
    this.intersectionObserver.observe(canvas);
    this.reducedMotion.addEventListener("change", this.onMotionPreference);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.watchDpr();

    if (options.pointer ?? true) {
      window.addEventListener("scroll", this.onScroll, { passive: true });
      window.addEventListener("pointermove", this.onPointerMove, { passive: true });
      window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
      window.addEventListener("pointerup", this.onPointerUp, { passive: true });
      window.addEventListener("pointercancel", this.onPointerCancel, { passive: true });
      document.documentElement.addEventListener("pointerleave", this.onPointerLeave);
      window.addEventListener("blur", this.onPointerLeave);
    }

    this.resize();
    // Canvas text can't trigger a webfont load by itself; once the face is in, a still frame needs redrawing.
    document.fonts?.load(`${this.weight} 16px ${this.fontFamily}`).then(() => {
      if (!this.disposed && this.frozen) this.drawStill();
    });
    this.schedule();
  }

  destroy() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.stillTimer);
    this.dprQuery?.removeEventListener("change", this.onDpr);
    window.removeEventListener("scroll", this.onScroll);
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    this.reducedMotion.removeEventListener("change", this.onMotionPreference);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    document.documentElement.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("blur", this.onPointerLeave);
  }

  /** Keep an ellipse (canvas-local CSS px) quiet for a headline; null to release it. */
  setCalm(zone: CalmZone | null) {
    this.calm = zone;
    if (!this.frozen || !this.settled) return;
    // a still can't swim clear of text that moved a long way (scrolled to another section): once the page stops,
    // settle again around the new zone and swap in that frame
    const a = this.stillCalm;
    const moved = a && zone ? Math.hypot(a.cx - zone.cx, a.cy - zone.cy) > 0.2 * this.grid.height : a !== zone;
    if (!moved) return;
    clearTimeout(this.stillTimer);
    this.stillTimer = window.setTimeout(() => {
      if (!this.disposed && this.frozen) this.drawStill(true);
    }, RESETTLE_MS);
  }

  /** One frame instead of a loop: asked for, or the user's motion preference. */
  get frozen() {
    return this.still || this.reducedMotion.matches;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = rect.width;
    const height = rect.height;
    // cells sized to the screen's area, so any screen holds about the same number of them (8400: 144x60 at 1440x900)
    const cw = clamp(Math.round(Math.sqrt((width * height) / (1.5 * 8400))), 7, 13);
    const ch = Math.round(cw * 1.5);
    const cols = Math.ceil(width / cw);
    const rows = Math.ceil(height / ch);

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.bg.width = this.canvas.width;
    this.bg.height = this.canvas.height;
    if (cols !== this.buf.cols || rows !== this.buf.rows) {
      this.buf.resize(cols, rows);
      this.order = new Float64Array(this.buf.n);
    }
    this.fontPx = Math.round(ch * 0.72);
    this.grid = { width, height, cols, rows, cw, ch, dpr };
    this.paintBackground();
    this.scene.resize(this.grid);
    this.seeded = true;
    // setting the canvas size cleared it, and this runs just before the browser paints: draw now, or that paint is blank
    if (this.frozen) this.drawStill(true);
    else this.draw();
  }

  /** The canvas's CSS size can stay the same while its pixel density changes: resize for that too. */
  private watchDpr() {
    this.dprQuery?.removeEventListener("change", this.onDpr);
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.dprQuery.addEventListener("change", this.onDpr);
  }

  private onDpr = () => {
    if (this.disposed) return;
    this.watchDpr();
    this.resize();
  };

  private paintBackground() {
    const g = this.bg.getContext("2d");
    if (!g) return;
    const { width, height, cw, ch, dpr } = this.grid;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#000";
    g.fillRect(0, 0, this.bg.width, this.bg.height);
    if (!this.showGrid) return;
    // Hairlines snapped to device pixels so they stay crisp at any zoom.
    g.strokeStyle = "rgba(255,255,255,0.05)";
    g.lineWidth = 1;
    g.beginPath();
    for (let c = 0; c <= Math.ceil(width / cw); c++) {
      const x = Math.round(c * cw * dpr) + 0.5;
      g.moveTo(x, 0);
      g.lineTo(x, height * dpr);
    }
    for (let r = 0; r <= Math.ceil(height / ch); r++) {
      const y = Math.round(r * ch * dpr) + 0.5;
      g.moveTo(0, y);
      g.lineTo(width * dpr, y);
    }
    g.stroke();
  }

  private schedule() {
    cancelAnimationFrame(this.raf);
    if (this.disposed || !this.visible || document.hidden || this.frozen || !this.seeded) return;
    this.last = performance.now();
    // Scrolling while paused shouldn't arrive as one giant jump.
    this.lastScroll = window.scrollY;
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.acc += dt;
    const t0 = performance.now();
    let scrolled = false;
    if (this.trackScroll) {
      const sy = window.scrollY;
      const dy = sy - this.lastScroll;
      this.lastScroll = sy;
      if (dy !== 0) {
        this.scene.scroll?.(dy);
        scrolled = true;
      }
    }
    if (this.holdUntil && t0 > this.holdUntil) {
      this.holdUntil = 0;
      this.pointer.active = false;
    }
    let steps = 0;
    while (this.acc >= STEP && steps < MAX_STEPS) {
      this.scene.step(STEP, this.time, this.pointer, this.calm);
      this.time += STEP;
      this.acc -= STEP;
      steps++;
    }
    if (steps === MAX_STEPS) this.acc = 0;
    // Velocity fades when the pointer stops sending moves.
    if (now - this.lastMove > 50) {
      const k = Math.exp(-dt * 10);
      this.pointer.vx *= k;
      this.pointer.vy *= k;
    }
    const t1 = performance.now();
    // on a 120 Hz screen every other frame has no step to show: the canvas already holds that picture
    if (steps > 0 || scrolled) this.draw();
    const ema = (prev: number, v: number) => prev + (v - prev) * 0.1;
    this.stats.stepMs = ema(this.stats.stepMs, t1 - t0);
    this.raf = requestAnimationFrame(this.frame);
  };

  private draw() {
    const t0 = performance.now();
    this.buf.clear();
    this.scene.render(this.buf, this.time);
    const t1 = performance.now();
    this.paint();
    const t2 = performance.now();
    const ema = (prev: number, v: number) => prev + (v - prev) * 0.1;
    this.stats.renderMs = ema(this.stats.renderMs, t1 - t0);
    this.stats.paintMs = ema(this.stats.paintMs, t2 - t1);
  }

  /** Show one frame. The first time, and whenever asked (a resize, the text it avoids moving), let the scene settle first. */
  private drawStill(settle = false) {
    if (settle || !this.settled) {
      clearTimeout(this.stillTimer);
      for (let i = 0; i < 240; i++) {
        this.scene.step(STEP, this.time, this.pointer, this.calm);
        this.time += STEP;
      }
      this.settled = true;
      this.stillCalm = this.calm;
    }
    this.draw();
  }

  private paint() {
    const { ctx, buf } = this;
    const { dpr } = this.grid;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let drawn = this.layer(buf.bg, 0) + this.layer(buf.dot, 1);
    ctx.font = `${this.weight} ${this.fontPx}px ${this.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    drawn += this.layer(buf.fg, 2);
    this.stats.drawn = drawn;
    this.scene.overlay?.(ctx, this.time);
  }

  /** Paint one layer, sorted by fill style so each style is set once. 0 blocks, 1 specks, 2 glyphs. */
  private layer(src: Uint32Array, kind: 0 | 1 | 2) {
    const { ctx, buf, order } = this;
    const { cw, ch, cols } = this.grid;
    const code = buf.code;
    let count = 0;
    for (let i = 0; i < buf.n; i++) {
      const k = src[i];
      if (k !== 0 && (kind !== 2 || code[i] !== 0)) order[count++] = k * SHIFT + i;
    }
    if (count === 0) return 0;
    const view = order.subarray(0, count);
    view.sort();
    const dot = Math.max(2, Math.round(cw * 0.2));
    let current = -1;
    for (let j = 0; j < count; j++) {
      const v = view[j];
      const key = Math.floor(v / SHIFT);
      const i = v - key * SHIFT;
      if (key !== current) {
        ctx.fillStyle = this.style(key);
        current = key;
      }
      const x = (i % cols) * cw;
      const y = ((i / cols) | 0) * ch;
      if (kind === 0) ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      else if (kind === 1) ctx.fillRect(Math.round(x + cw * 0.62 - dot / 2), Math.round(y + ch * 0.62 - dot / 2), dot, dot);
      else ctx.fillText(glyphString(code[i]), x + cw / 2, y + ch / 2 + 1);
    }
    return count;
  }

  private style(key: number) {
    let s = this.styles.get(key);
    if (s === undefined) {
      const a = (key >>> 18) & 15;
      const r = Math.round((((key >>> 12) & 63) * 255) / 63);
      const g = Math.round((((key >>> 6) & 63) * 255) / 63);
      const b = Math.round(((key & 63) * 255) / 63);
      s = a === 15 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 15).toFixed(3)})`;
      if (this.styles.size > 8192) this.styles.clear();
      this.styles.set(key, s);
    }
    return s;
  }

  // ── input ────────────────────────────────────────────────────────────

  private local(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return { x, y, inside: x >= 0 && y >= 0 && x <= rect.width && y <= rect.height };
  }

  /** Mouse and pen hover; fingers only ever count as taps (a dragging finger is scrolling the page). */
  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const { x, y, inside } = this.local(e);
    const p = this.pointer;
    const dt = Math.max(1, e.timeStamp - this.lastMove) / 1000;
    if (p.active && dt < 0.2) {
      p.vx += ((x - p.x) / dt - p.vx) * 0.35;
      p.vy += ((y - p.y) / dt - p.vy) * 0.35;
    } else {
      p.vx = 0;
      p.vy = 0;
    }
    this.lastMove = e.timeStamp;
    p.x = x;
    p.y = y;
    p.active = inside;
    this.holdUntil = 0;
  };

  private onPointerDown = (e: PointerEvent) => {
    // only a plain primary click or touch: not a right/middle click, nor a Mac's control-click for the context menu
    if (e.button !== 0 || e.ctrlKey) return;
    const { x, y, inside } = this.local(e);
    if (!inside) return;
    if (e.pointerType === "touch") {
      const fling = performance.now() - this.lastScrollAt < FLING_MS;
      this.tap = { sx: e.clientX, sy: e.clientY, t: e.timeStamp, y: window.scrollY, fling };
      return;
    }
    if (isInteractive(e.target) || this.frozen) return;
    this.scene.poke?.(x, y);
  };

  private onPointerUp = (e: PointerEvent) => {
    const tap = this.tap;
    this.tap = null;
    if (e.pointerType !== "touch" || !tap) return;
    if (e.timeStamp - tap.t > TAP_MS || Math.hypot(e.clientX - tap.sx, e.clientY - tap.sy) > TAP_PX) return;
    // a finger that stopped a fling, or that the page scrolled under, wasn't a tap on the water
    if (tap.fling || window.scrollY !== tap.y) return;
    if (isInteractive(e.target) || this.frozen) return;
    const { x, y, inside } = this.local(e);
    if (!inside) return;
    const p = this.pointer;
    p.x = x;
    p.y = y;
    p.vx = 0;
    p.vy = 0;
    p.active = true;
    this.holdUntil = performance.now() + TAP_HOLD_MS;
    this.scene.poke?.(x, y);
  };

  /** The browser took the finger over (it's scrolling): not a tap. */
  private onPointerCancel = () => {
    this.tap = null;
  };

  private onScroll = () => {
    this.lastScrollAt = performance.now();
  };

  /** A mouse leaving the page (or the window losing focus). A lifting finger also fires pointerleave: ignore it, the tap hold owns that. */
  private onPointerLeave = (e: Event) => {
    if (e instanceof PointerEvent && e.pointerType === "touch") return;
    this.pointer.active = false;
  };

  private onMotionPreference = () => {
    if (this.frozen) {
      cancelAnimationFrame(this.raf);
      this.drawStill(true);
    } else {
      this.schedule();
    }
  };

  private onVisibility = () => this.schedule();
}
