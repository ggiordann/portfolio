import { clamp } from "./math";

/**
 * Pack 0xRRGGBB + alpha into a 22-bit key: 15 alpha steps, 6 bits a channel.
 * Quantising keeps the number of distinct fill styles per frame small. 0 means "nothing".
 */
export function pack(color: number, alpha: number) {
  const a = Math.round(clamp(alpha, 0, 1) * 15);
  if (a === 0) return 0;
  return ((a << 18) | (((color >>> 18) & 63) << 12) | (((color >>> 10) & 63) << 6) | ((color >>> 2) & 63)) >>> 0;
}

/**
 * One frame of ASCII cells. Scenes write into it every frame (it is cleared first);
 * the stage paints it in three passes: blocks, then specks, then glyphs.
 *
 *   block  a filled cell, inset 1px so the grid still reads between blocks
 *   speck  a small square dot sitting low in the cell (particles, plankton, dust)
 *   glyph  one character, centred in the cell
 *
 * Later writes to the same layer of the same cell win.
 */
export class CellBuffer {
  cols = 0;
  rows = 0;
  n = 0;
  code = new Uint16Array(0);
  fg = new Uint32Array(0);
  bg = new Uint32Array(0);
  dot = new Uint32Array(0);

  resize(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.n = cols * rows;
    this.code = new Uint16Array(this.n);
    this.fg = new Uint32Array(this.n);
    this.bg = new Uint32Array(this.n);
    this.dot = new Uint32Array(this.n);
  }

  clear() {
    this.code.fill(0);
    this.fg.fill(0);
    this.bg.fill(0);
    this.dot.fill(0);
  }

  /** Cell index for a column and row, or -1 when off the grid. */
  at(col: number, row: number) {
    col |= 0;
    row |= 0;
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return -1;
    return row * this.cols + col;
  }

  /** A character in the cell. `ch` is a one-character string or a char code. */
  glyph(i: number, ch: number | string, color: number, alpha = 1) {
    if (i < 0 || i >= this.n) return;
    const p = pack(color, alpha);
    if (!p) return;
    this.code[i] = typeof ch === "number" ? ch : ch.charCodeAt(0);
    this.fg[i] = p;
  }

  /** Fill the cell. */
  block(i: number, color: number, alpha = 1) {
    if (i < 0 || i >= this.n) return;
    this.bg[i] = pack(color, alpha);
  }

  /** A small dot low in the cell. */
  speck(i: number, color: number, alpha = 1) {
    if (i < 0 || i >= this.n) return;
    this.dot[i] = pack(color, alpha);
  }

  /** Remove everything from one cell. */
  erase(i: number) {
    if (i < 0 || i >= this.n) return;
    this.code[i] = 0;
    this.fg[i] = 0;
    this.bg[i] = 0;
    this.dot[i] = 0;
  }
}
