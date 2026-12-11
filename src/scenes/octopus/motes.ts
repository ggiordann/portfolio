import type { CellBuffer } from "../../ascii/buffer";
import { hash, noise2, smoothstep } from "../../ascii/math";
import type { Octopus } from "./octopus";
import { NEAR, SAND, SNOW } from "./palette";
import type { Raster } from "./raster";

const DOT = 0xb7;
const RIPPLES = 4;
/** How fast a ripple's ring spreads, in views (the short side of the screen) per second. */
const RIPPLE_SPEED = 0.5;

/**
 * Depth particles. z 0..1: grains on the sea floor (still, dim), marine snow in the water (drifting
 * with a slow current), and a few motes near the glass (faster, brighter, drawn as dots).
 * Anything the octopus disturbs is dragged along in its wake; a tap in open water sends a soft ring
 * out through them. Scrolling slides them past at their depth (near ones faster).
 */
export class Motes {
  n = 0;
  x = new Float32Array(0);
  y = new Float32Array(0);
  private z = new Float32Array(0);
  private vx = new Float32Array(0);
  private vy = new Float32Array(0);
  /** Brief brightening when a ripple passes. */
  private glow = new Float32Array(0);
  private H = 1;
  private rx = new Float32Array(RIPPLES);
  private ry = new Float32Array(RIPPLES);
  private rt = new Float32Array(RIPPLES).fill(99);
  private rHead = 0;
  private view = 900;

  /** How many motes a screen this size holds. */
  static count(W: number, H: number) {
    return Math.max(40, Math.min(420, Math.round((W * H) / 5600)));
  }

  seed(W: number, H: number) {
    this.H = H;
    const n = (this.n = Motes.count(W, H));
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.z = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.glow = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.x[i] = Math.random() * W;
      this.y[i] = Math.random() * H;
      this.z[i] = Math.pow(Math.random(), 1.4);
    }
  }

  /** The viewport changed: stretch with it, or start afresh if it now wants a very different number of motes. */
  rescale(kx: number, ky: number, W: number, H: number) {
    const want = Motes.count(W, H);
    if (want > this.n * 2 || want * 2 < this.n) {
      this.seed(W, H);
      return;
    }
    this.H = H;
    for (let i = 0; i < this.n; i++) {
      this.x[i] *= kx;
      this.y[i] *= ky;
    }
  }

  /** A drifting mote between r0 and r1 px from (x, y), to watch; -1 if there's none. */
  pick(x: number, y: number, r0: number, r1: number) {
    if (!this.n) return -1;
    const start = (Math.random() * this.n) | 0;
    for (let k = 0; k < this.n; k++) {
      const i = (start + k) % this.n;
      if (this.z[i] < 0.35) continue;
      const d = Math.hypot(this.x[i] - x, this.y[i] - y);
      if (d > r0 && d < r1) return i;
    }
    return -1;
  }

  /** A soft ring spreading from (x, y). */
  ripple(x: number, y: number) {
    const k = this.rHead;
    this.rHead = (this.rHead + 1) % RIPPLES;
    this.rx[k] = x;
    this.ry[k] = y;
    this.rt[k] = 0;
  }

  /** The page scrolled by dy px: nearer motes slide further (depth 0.1..0.9 of the scroll). */
  shift(dy: number) {
    const H = this.H;
    for (let i = 0; i < this.n; i++) {
      let y = this.y[i] - dy * (0.1 + 0.8 * this.z[i]);
      if (y < -8) y += H + 16;
      else if (y > H + 8) y -= H + 16;
      this.y[i] = y;
    }
    for (let k = 0; k < RIPPLES; k++) this.ry[k] -= dy * 0.5;
  }

  step(dt: number, t: number, W: number, H: number, o: Octopus, view: number) {
    this.H = H;
    this.view = view;
    const ca = 0.5 + 0.6 * Math.sin(t * 0.021);
    const cx = Math.cos(ca);
    const cy = Math.sin(ca);
    const k = 1 - Math.exp(-dt * 0.8);
    const gk = Math.exp(-dt * 2.2);
    const ov2 = o.vx * o.vx + o.vy * o.vy;
    const wake = ov2 > o.U * o.U * 0.36;
    const wakeR = o.U * 2.6;
    // ripples: a ring front moving out at half a view a second, pushing what it passes
    const speed = RIPPLE_SPEED * view;
    const band = 0.07 * view;
    let anyRipple = false;
    for (let r = 0; r < RIPPLES; r++) {
      if (this.rt[r] < 1.3) {
        this.rt[r] += dt;
        anyRipple = true;
      }
    }
    for (let i = 0; i < this.n; i++) {
      const z = this.z[i];
      let tvx = 0;
      let tvy = 0;
      if (z > 0.3) {
        const d = (z - 0.3) / 0.7;
        const sp = 3 + 18 * d * d;
        const w = noise2(this.x[i] * 0.004, this.y[i] * 0.004 + t * 0.04, 3) * 1.2;
        const c = Math.cos(w);
        const s = Math.sin(w);
        tvx = (cx * c - cy * s) * sp;
        tvy = (cx * s + cy * c) * sp;
      }
      if (wake) {
        const dx = this.x[i] - o.x;
        const dy = this.y[i] - o.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < wakeR * wakeR) {
          const f = (1 - Math.sqrt(d2) / wakeR) * (0.5 + z);
          tvx += o.vx * f;
          tvy += o.vy * f;
        }
      }
      this.vx[i] += (tvx - this.vx[i]) * k;
      this.vy[i] += (tvy - this.vy[i]) * k;
      this.glow[i] *= gk;
      if (anyRipple) {
        for (let r = 0; r < RIPPLES; r++) {
          const age = this.rt[r];
          if (age >= 1.3) continue;
          const dx = this.x[i] - this.rx[r];
          const dy = this.y[i] - this.ry[r];
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const front = 12 + speed * age;
          const q = Math.abs(d - front) / band;
          if (q >= 1) continue;
          const fall = (1 - age / 1.3) * (1 - q) * (1 - q);
          const push = fall * view * 2.2 * (0.4 + z) * dt;
          this.vx[i] += (dx / d) * push;
          this.vy[i] += (dy / d) * push;
          if (fall > this.glow[i]) this.glow[i] = fall;
        }
      }
      let x = this.x[i] + this.vx[i] * dt;
      let y = this.y[i] + this.vy[i] * dt;
      if (x < -8) x += W + 16;
      else if (x > W + 8) x -= W + 16;
      if (y < -8) y += H + 16;
      else if (y > H + 8) y -= H + 16;
      this.x[i] = x;
      this.y[i] = y;
    }
  }

  render(buf: CellBuffer, R: Raster, fade: number) {
    const { cw, ch, cols, rows } = R;
    // the ripple itself: a ring of dots with a fainter one following it, fading as they spread
    for (let r = 0; r < RIPPLES; r++) {
      const age = this.rt[r];
      if (age >= 1.1) continue;
      const k1 = 1 - age / 1.1;
      for (let ring = 0; ring < 2; ring++) {
        const front = 12 + RIPPLE_SPEED * this.view * age - ring * 0.07 * this.view;
        if (front < 8) continue;
        // the first ring flashes bright and dense as it leaves, so a click in open water clearly lands
        const flash = ring === 0 ? 1 - smoothstep(0.12, 0.3, age) : 0;
        const a = Math.min(1, (ring === 0 ? 0.8 : 0.35) * k1 * k1 + 0.45 * flash) * fade;
        const skip = 0.7 + 0.15 * flash;
        const steps = Math.min(260, Math.ceil((front * 6.283) / cw));
        for (let k = 0; k < steps; k++) {
          const th = (k / steps) * 6.283;
          const x = this.rx[r] + Math.cos(th) * front;
          const y = this.ry[r] + Math.sin(th) * front * 0.92;
          const c = Math.floor(x / cw);
          const rr = Math.floor(y / ch);
          if (c < 0 || rr < 0 || c >= cols || rr >= rows) continue;
          const i = rr * cols + c;
          if (hash(i, r + ring * 7, 41) > skip || R.cov[i] > 0.25 || R.ln[i] > 0) continue;
          buf.glyph(i, DOT, NEAR, a);
        }
      }
    }
    for (let i = 0; i < this.n; i++) {
      const z = this.z[i];
      const g = this.glow[i];
      const near = z > 0.88;
      const a = Math.min(1, 0.1 + 0.5 * z * z + 0.8 * g) * fade;
      const col = near ? NEAR : z < 0.3 ? SAND : SNOW;
      const fx = this.x[i] / cw - 0.5;
      const fy = this.y[i] / ch - 0.5;
      // Moving motes cross-fade between the two cells they straddle, so they glide instead of hop.
      const alongX = Math.abs(this.vx[i]) >= Math.abs(this.vy[i]);
      const still = z <= 0.3 && this.vx[i] * this.vx[i] + this.vy[i] * this.vy[i] < 1;
      let c = Math.round(fx);
      let r = Math.round(fy);
      let t = 0;
      if (!still) {
        if (alongX) {
          c = Math.floor(fx);
          t = fx - c;
        } else {
          r = Math.floor(fy);
          t = fy - r;
        }
      }
      for (let tap = 0; tap < 2; tap++) {
        const w = tap === 0 ? 1 - t : t;
        if (w < 0.08) continue;
        const cc = tap === 1 && alongX ? c + 1 : c;
        const rr = tap === 1 && !alongX ? r + 1 : r;
        if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
        const k = rr * cols + cc;
        if (R.cov[k] > 0.25 || R.ln[k] > 0 || R.ink[k] > 0.15) continue;
        if (near || g > 0.35) buf.glyph(k, DOT, col, a * w);
        else buf.speck(k, col, a * w);
      }
    }
  }
}
