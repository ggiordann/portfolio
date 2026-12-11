import type { CellBuffer } from "./buffer";

/** Grid metrics, in CSS pixels. */
export interface Grid {
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** Cell width and height. */
  cw: number;
  ch: number;
  dpr: number;
}

/** The cursor (or a finger while pressed), in canvas-local CSS pixels. */
export interface Pointer {
  x: number;
  y: number;
  /** Smoothed velocity, px/s. */
  vx: number;
  vy: number;
  /** True while a mouse/pen hovers the canvas, or a finger is down on it. */
  active: boolean;
}

/** An ellipse (CSS px) kept quiet for the headline. Scenes steer their big bodies out of it. */
export interface CalmZone {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface Scene {
  /** Fresh grid metrics: once at start and on every resize. Seed on the first call. */
  resize(grid: Grid): void;
  /** Fixed-timestep simulation update (dt is 1/60 s). */
  step(dt: number, time: number, pointer: Pointer, calm: CalmZone | null): void;
  /** Rasterise the current state into the buffer (already cleared). */
  render(buf: CellBuffer, time: number): void;
  /** A click or tap at (x, y), canvas-local CSS px. */
  poke?(x: number, y: number): void;
  /**
   * The page scrolled by dy CSS px since the last frame (positive: the reader moved down the page).
   * Only called when the stage is created with { scroll: true } (a fixed, full-viewport canvas).
   * Shift the world for parallax: nearer things move more.
   */
  scroll?(dy: number): void;
  /** Optional free drawing after the cells, in CSS px space. Keep it cheap. */
  overlay?(ctx: CanvasRenderingContext2D, time: number): void;
}
