/** Body parts, as stored per cell. */
export const ARM = 1;
export const WEB = 2;
export const HEAD = 3;
export const MANTLE = 4;
export const EYE = 5;

/** Stroke glyphs for parts thinner than a cell: - / | \ */
export const STROKE = [45, 47, 124, 92];

// Key light from the upper left, high; viewer straight above.
const L0 = Math.hypot(-0.48, -0.6, 0.64);
const LX = -0.48 / L0;
const LY = -0.6 / L0;
const LZ = 0.64 / L0;
const H0 = Math.hypot(LX, LY, LZ + 1);
const HX = LX / H0;
const HY = LY / H0;
const HZ = (LZ + 1) / H0;
const AMB = 0.2;

export function strokeCode(tx: number, ty: number) {
  const ax = tx < 0 ? -tx : tx;
  const ay = ty < 0 ? -ty : ty;
  if (ay < ax * 0.45) return 0;
  if (ay > ax * 2.4) return 2;
  return tx * ty < 0 ? 1 : 3;
}

function specular(s: number) {
  if (s <= 0.86) return 0;
  s *= s;
  s *= s;
  s *= s;
  return s * s;
}

/**
 * Per-cell scratch for one frame. Body parts are stamped forward (each part visits only the
 * cells under its bounding box) into three layers:
 *   surface  the highest part covering the cell centre (z-buffered): lighting, material, body coords
 *   edge     union coverage of the cell, with the outward normal of the strongest edge
 *   stroke   the skeleton of parts thinner than a cell, drawn as - / | \
 */
export class Raster {
  cols = 0;
  rows = 0;
  n = 0;
  cw = 12;
  ch = 18;

  z = new Float32Array(0);
  lit = new Float32Array(0);
  spec = new Float32Array(0);
  part = new Uint8Array(0);
  arm = new Uint8Array(0);
  /** Body-space texture coordinates: along and across the part, px. */
  tu = new Float32Array(0);
  tv = new Float32Array(0);
  /** Distance from the head, px (skin waves travel along it). */
  rho = new Float32Array(0);
  /** 0..1 along an arm; for domes, the normalised radius. */
  sa = new Float32Array(0);
  /** Across a tube: -1..1 from one flank to the other. */
  xs = new Float32Array(0);

  cov = new Float32Array(0);
  ex = new Float32Array(0);
  ey = new Float32Array(0);
  ep = new Uint8Array(0);
  ea = new Uint8Array(0);
  eu = new Float32Array(0);
  es = new Float32Array(0);

  ln = new Float32Array(0);
  ld = new Uint8Array(0);
  la = new Uint8Array(0);
  lz = new Float32Array(0);
  ls = new Float32Array(0);
  lu = new Float32Array(0);
  /** Tube thickness relative to the cell, where the skeleton passes. */
  lt = new Float32Array(0);

  ink = new Float32Array(0);
  /** Contact shadow cast by domes (head, mantle, eyes) onto whatever lies around them. */
  ao = new Float32Array(0);

  /** Stamp context: part, arm (or eye) index, and how strongly the surface normal follows the shape. */
  sPart = 0;
  sArm = 0;
  sBump = 1;

  resize(cols: number, rows: number, cw: number, ch: number) {
    this.cw = cw;
    this.ch = ch;
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    const n = (this.n = cols * rows);
    const f = () => new Float32Array(n);
    const u = () => new Uint8Array(n);
    this.z = f();
    this.lit = f();
    this.spec = f();
    this.part = u();
    this.arm = u();
    this.tu = f();
    this.tv = f();
    this.rho = f();
    this.sa = f();
    this.xs = f();
    this.cov = f();
    this.ex = f();
    this.ey = f();
    this.ep = u();
    this.ea = u();
    this.eu = f();
    this.es = f();
    this.ln = f();
    this.ld = u();
    this.la = u();
    this.lz = f();
    this.ls = f();
    this.lu = f();
    this.lt = f();
    this.ink = f();
    this.ao = f();
  }

  clear() {
    this.z.fill(-1e9);
    this.cov.fill(0);
    this.ln.fill(0);
    this.ink.fill(0);
    this.ao.fill(0);
  }

  /** Cell index under a point, or -1. */
  index(x: number, y: number) {
    const c = Math.floor(x / this.cw);
    const r = Math.floor(y / this.ch);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }

  /**
   * A tapered capsule (an arm segment), or a disc when both ends coincide.
   * u: arc length in px (texture), s: 0..1 along the arm, rho: px from the head (skin waves).
   */
  capsule(
    x0: number, y0: number, x1: number, y1: number, r0: number, r1: number, zb: number,
    u0: number, u1: number, s0: number, s1: number, rho0: number, rho1: number,
  ) {
    const { cw, ch, cols, rows } = this;
    const hx = cw * 0.5;
    const hy = ch * 0.5;
    const rm = r0 > r1 ? r0 : r1;
    let c0 = Math.floor(((x0 < x1 ? x0 : x1) - rm - hx) / cw);
    let c1 = Math.floor(((x0 > x1 ? x0 : x1) + rm + hx) / cw);
    let w0 = Math.floor(((y0 < y1 ? y0 : y1) - rm - hy) / ch);
    let w1 = Math.floor(((y0 > y1 ? y0 : y1) + rm + hy) / ch);
    if (c0 < 0) c0 = 0;
    if (w0 < 0) w0 = 0;
    if (c1 > cols - 1) c1 = cols - 1;
    if (w1 > rows - 1) w1 = rows - 1;
    if (c0 > c1 || w0 > w1) return;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const l2 = dx * dx + dy * dy;
    const inv = l2 > 1e-9 ? 1 / l2 : 0;
    const len = Math.sqrt(l2);
    const tx = len > 1e-6 ? dx / len : 1;
    const ty = len > 1e-6 ? dy / len : 0;
    const code = strokeCode(tx, ty);
    // Strokes stay one cell thick: one cell per column when shallow, one per row when steep.
    const atx = tx < 0 ? -tx : tx;
    const aty = ty < 0 ? -ty : ty;
    const hs = atx * ch >= aty * cw ? atx * hy : aty * hx;
    const bump = this.sBump;
    const P = this.part;
    const A = this.arm;
    const sPart = this.sPart;
    const sArm = this.sArm;

    for (let r = w0; r <= w1; r++) {
      const wy = (r + 0.5) * ch - y0;
      let i = r * cols + c0;
      for (let c = c0; c <= c1; c++, i++) {
        const wx = (c + 0.5) * cw - x0;
        let t = (wx * dx + wy * dy) * inv;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const qx = wx - t * dx;
        const qy = wy - t * dy;
        const a = Math.sqrt(qx * qx + qy * qy);
        const rad = r0 + (r1 - r0) * t;
        let nx: number;
        let ny: number;
        if (a > 1e-4) {
          nx = qx / a;
          ny = qy / a;
        } else {
          nx = -ty;
          ny = tx;
        }
        const h = (nx < 0 ? -nx : nx) * hx + (ny < 0 ? -ny : ny) * hy;
        if (a >= rad + h) continue;
        const side = tx * qy - ty * qx;

        if (rad >= 0.45 * h) {
          const lo = a - h > -rad ? a - h : -rad;
          const hi = a + h < rad ? a + h : rad;
          const cv = (hi - lo) / (2 * h);
          if (cv > this.cov[i]) {
            this.cov[i] = cv;
            this.ex[i] = nx;
            this.ey[i] = ny;
            this.ep[i] = sPart;
            this.ea[i] = sArm;
            this.eu[i] = u0 + (u1 - u0) * t;
            this.es[i] = s0 + (s1 - s0) * t;
          }
          if (a < rad) {
            const qn = a / rad;
            const nz0 = Math.sqrt(1 - qn * qn);
            const z = zb + rad * nz0;
            if (z > this.z[i]) {
              this.z[i] = z;
              let sx = nx * qn * bump;
              let sy = ny * qn * bump;
              let sz = nz0;
              if (bump !== 1) {
                const m = 1 / Math.sqrt(sx * sx + sy * sy + sz * sz);
                sx *= m;
                sy *= m;
                sz *= m;
              }
              const d = sx * LX + sy * LY + sz * LZ;
              this.lit[i] = AMB + (1 - AMB) * (d > 0 ? d : 0);
              this.spec[i] = specular(sx * HX + sy * HY + sz * HZ);
              P[i] = sPart;
              A[i] = sArm;
              this.tu[i] = u0 + (u1 - u0) * t;
              this.tv[i] = side >= 0 ? a : -a;
              this.rho[i] = rho0 + (rho1 - rho0) * t;
              this.sa[i] = s0 + (s1 - s0) * t;
              this.xs[i] = side >= 0 ? qn : -qn;
            }
          }
        }
        if (a < hs && rad < h) {
          const st = 1 - a / hs;
          if (st > this.ln[i]) {
            this.ln[i] = st;
            this.ld[i] = code;
            this.la[i] = sArm;
            this.lz[i] = zb + rad;
            this.ls[i] = s0 + (s1 - s0) * t;
            this.lu[i] = u0 + (u1 - u0) * t;
            this.lt[i] = rad / h;
          }
        }
      }
    }
  }

  /**
   * A domed ellipse (head, mantle, eye). Axis (ux, uy) runs along `a`; `egg` widens the back half.
   * Texture coords are body-space (along, across) + `tuOff`; rho measures from a point `rhoOff`
   * ahead of the centre. `ao` grows a contact shadow ring around the dome.
   */
  ellipse(
    cx: number, cy: number, ux: number, uy: number, a: number, b: number, egg: number,
    height: number, zb: number, tuOff: number, rhoOff: number, ao = 0,
  ) {
    const { cw, ch, cols, rows } = this;
    const hx = cw * 0.5;
    const hy = ch * 0.5;
    const grow = 1 + ao;
    const bm = b * (1 + (egg < 0 ? -egg : egg)) * grow;
    const ag = a * grow;
    const ex = Math.sqrt(ag * ag * ux * ux + bm * bm * uy * uy) + hx;
    const ey = Math.sqrt(ag * ag * uy * uy + bm * bm * ux * ux) + hy;
    let c0 = Math.floor((cx - ex) / cw);
    let c1 = Math.floor((cx + ex) / cw);
    let w0 = Math.floor((cy - ey) / ch);
    let w1 = Math.floor((cy + ey) / ch);
    if (c0 < 0) c0 = 0;
    if (w0 < 0) w0 = 0;
    if (c1 > cols - 1) c1 = cols - 1;
    if (w1 > rows - 1) w1 = rows - 1;
    if (c0 > c1 || w0 > w1) return;
    const sPart = this.sPart;
    const sArm = this.sArm;

    for (let r = w0; r <= w1; r++) {
      const wy = (r + 0.5) * ch - cy;
      let i = r * cols + c0;
      for (let c = c0; c <= c1; c++, i++) {
        const wx = (c + 0.5) * cw - cx;
        const lx = wx * ux + wy * uy;
        const ly = -wx * uy + wy * ux;
        let xn = lx / a;
        const bb = b * (1 + egg * (xn < -1 ? -1 : xn > 1 ? 1 : xn));
        const yn = ly / bb;
        const q2 = xn * xn + yn * yn;
        const q = Math.sqrt(q2);
        const gx = xn / a;
        const gy = yn / bb;
        const gl = Math.sqrt(gx * gx + gy * gy) || 1e-6;
        const d = q > 1e-6 ? ((q - 1) * q) / gl : -(a < b ? a : b);
        const nlx = gx / gl;
        const nly = gy / gl;
        const nx = nlx * ux - nly * uy;
        const ny = nlx * uy + nly * ux;
        if (q > 1 && q < grow) {
          const v = 1 - (q - 1) / ao;
          if (v > this.ao[i]) this.ao[i] = v;
        }
        const h = (nx < 0 ? -nx : nx) * hx + (ny < 0 ? -ny : ny) * hy;
        if (d >= h) continue;
        let cv = 0.5 - d / (2 * h);
        if (cv > 1) cv = 1;
        if (cv > this.cov[i]) {
          this.cov[i] = cv;
          this.ex[i] = nx;
          this.ey[i] = ny;
          this.ep[i] = sPart;
          this.ea[i] = sArm;
          this.eu[i] = lx;
          this.es[i] = 0;
        }
        if (q2 < 1) {
          const sq = Math.sqrt(1 - q2);
          const z = zb + height * sq;
          if (z > this.z[i]) {
            this.z[i] = z;
            const sc = sq < 0.1 ? 0.1 : sq;
            xn = (height * lx) / (a * a * sc);
            const mly = (height * ly) / (bb * bb * sc);
            const m = 1 / Math.sqrt(xn * xn + mly * mly + 1);
            const sx = (xn * ux - mly * uy) * m;
            const sy = (xn * uy + mly * ux) * m;
            const dd = sx * LX + sy * LY + m * LZ;
            this.lit[i] = AMB + (1 - AMB) * (dd > 0 ? dd : 0);
            this.spec[i] = specular(sx * HX + sy * HY + m * HZ);
            this.part[i] = sPart;
            this.arm[i] = sArm;
            this.tu[i] = lx + tuOff;
            this.tv[i] = ly;
            this.rho[i] = Math.sqrt((lx + rhoOff) * (lx + rhoOff) + ly * ly);
            this.sa[i] = q;
            this.xs[i] = yn;
          }
        }
      }
    }
  }
}
