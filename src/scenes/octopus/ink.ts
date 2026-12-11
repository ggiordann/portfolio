import { noise2, smoothstep, TAU } from "../../ascii/math";
import type { Raster } from "./raster";

export const INK_MAX = 420;
const MAX = INK_MAX;

/**
 * Ink: puffs squirted from the siphon. Each leaves fast, brakes hard in the water, billows (its radius
 * grows like diffusion), is carried by a slow swirling curl-noise current that strengthens as it ages,
 * and thins out over 4-5 s. Splatted into a per-cell density field; the scene draws it as smoke.
 */
export class Ink {
  readonly x = new Float32Array(MAX);
  readonly y = new Float32Array(MAX);
  /** Each puff's velocity last step, squirt and current together (px/s): the scene strokes along it. */
  readonly tvx = new Float32Array(MAX);
  readonly tvy = new Float32Array(MAX);
  private vx = new Float32Array(MAX);
  private vy = new Float32Array(MAX);
  private r0 = new Float32Array(MAX);
  private grow = new Float32Array(MAX);
  private age = new Float32Array(MAX).fill(99);
  private life = new Float32Array(MAX).fill(1);
  private m = new Float32Array(MAX);
  /** Turn rate of a puff's path (rad/s): the edges of the squirt roll back like the head of a vortex ring. */
  private spin = new Float32Array(MAX);
  private head = 0;
  live = 0;
  private carry = 0;
  /** All the ink still in the water relative to a fresh full squirt (~1 just after one), and its weighted centre. */
  vig = 0;
  cx = 0;
  cy = 0;
  /** Seconds since ink last left the siphon. */
  since = 99;
  /** How much was already in the water when this squirt began. */
  private base = 0;

  /**
   * Squirt for one step: `rate` 0..1 of full flow from (px, py) along (dx, dy), U the animal's size unit.
   */
  emit(px: number, py: number, dx: number, dy: number, rate: number, dt: number, U: number) {
    // the water only holds so much: a squirt into a cloud that's still thick adds little, so clouds never stack up
    if (this.since > 0.4) this.base = this.vig;
    this.since = 0;
    this.carry += rate * dt * 900 * (1 - 0.85 * smoothstep(0.25, 0.9, this.base));
    while (this.carry >= 1) {
      this.carry -= 1;
      const i = this.head;
      this.head = (this.head + 1) % MAX;
      const a = Math.random() * TAU;
      const rr = Math.sqrt(Math.random()) * 0.08 * U;
      this.x[i] = px + Math.cos(a) * rr;
      this.y[i] = py + Math.sin(a) * rr;
      // a cone around the squirt direction, most of it slow, a few fast streamers
      const q = Math.random();
      const sp = (0.6 + 3.4 * q * q) * U;
      const sideways = (Math.random() - 0.5) * 1.1;
      const cx = dx - dy * sideways;
      const cy = dy + dx * sideways;
      const cl = Math.sqrt(cx * cx + cy * cy) || 1;
      this.vx[i] = (cx / cl) * sp + Math.cos(a) * 0.35 * U;
      this.vy[i] = (cy / cl) * sp + Math.sin(a) * 0.35 * U;
      // off-axis puffs curl outward and back, harder the further out they left; the core shoots straight
      this.spin[i] = sideways * (4.5 + 2.5 * Math.random());
      this.r0[i] = (0.05 + Math.random() * 0.08) * U;
      this.grow[i] = (0.17 + Math.random() * 0.26) * U;
      this.age[i] = 0;
      this.life[i] = 3.8 + Math.random() * 1.6;
      this.m[i] = 0.38 + Math.random() * 0.5;
      this.live++;
    }
    if (this.live > MAX) this.live = MAX;
  }

  /** The viewport changed: positions follow it; sizes and speeds follow the animal (kU). */
  rescale(kx: number, ky: number, kU: number) {
    for (let i = 0; i < MAX; i++) {
      this.x[i] *= kx;
      this.y[i] *= ky;
      this.vx[i] *= kU;
      this.vy[i] *= kU;
      this.r0[i] *= kU;
      this.grow[i] *= kU;
    }
    this.cx *= kx;
    this.cy *= ky;
  }

  /** The page scrolled: the water moved by dy. */
  shift(dy: number) {
    if (!this.live) return;
    for (let i = 0; i < MAX; i++) this.y[i] += dy;
  }

  step(dt: number, t: number, U: number) {
    this.since += dt;
    if (!this.live) {
      this.vig = 0;
      return;
    }
    const f = 1 / (0.9 * U);
    const e = 0.3;
    const drag = Math.exp(-dt * 2.6);
    const tt = t * 0.09;
    let live = 0;
    let sw = 0;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < MAX; i++) {
      if (this.age[i] >= this.life[i]) continue;
      live++;
      const wi = this.weight(i);
      sw += wi;
      sx += wi * this.x[i];
      sy += wi * this.y[i];
      const age = (this.age[i] += dt);
      const nx = this.x[i] * f;
      const ny = this.y[i] * f + tt;
      // curl of a noise potential: divergence-free swirls, so the cloud curls instead of smearing
      const dpx = noise2(nx + e, ny, 71) - noise2(nx - e, ny, 71);
      const dpy = noise2(nx, ny + e, 71) - noise2(nx, ny - e, 71);
      const swirl = (0.3 + 0.55 * smoothstep(0.15, 2, age)) * U;
      // the roll of the vortex: turn the puff's own (squirt) velocity while it still has some
      const a = this.spin[i] * dt;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const vx = this.vx[i];
      const vy = this.vy[i];
      this.vx[i] = (vx * ca - vy * sa) * drag;
      this.vy[i] = (vx * sa + vy * ca) * drag;
      const tvx = this.vx[i] + (dpy / (2 * e)) * swirl;
      const tvy = this.vy[i] - (dpx / (2 * e)) * swirl;
      this.tvx[i] = tvx;
      this.tvy[i] = tvy;
      this.x[i] += tvx * dt;
      this.y[i] += tvy * dt;
    }
    this.live = live;
    this.vig = sw / 60;
    if (sw > 1e-6) {
      this.cx = sx / sw;
      this.cy = sy / sw;
    }
  }

  /** How much ink a puff still carries (0 when spent): fades in as it leaves, thins as it spreads and ages. */
  weight(i: number) {
    const age = this.age[i];
    const life = this.life[i];
    if (age >= life) return 0;
    const r = this.r0[i] + this.grow[i] * Math.sqrt(age);
    return this.m[i] * smoothstep(0, 0.1, age) * (1 - smoothstep(life * 0.35, life, age)) * Math.pow(this.r0[i] / r, 0.55) * 1.5;
  }

  /** All the ink still in the water, relative to a fresh full squirt (about 1 just after one, falling to 0). */
  vigor() {
    return this.vig;
  }

  splat(R: Raster) {
    if (!this.live) return;
    const { cw, ch, cols, rows, ink } = R;
    for (let i = 0; i < MAX; i++) {
      const age = this.age[i];
      const life = this.life[i];
      if (age >= life) continue;
      const r = this.r0[i] + this.grow[i] * Math.sqrt(age);
      const m =
        this.m[i] * smoothstep(0, 0.1, age) * (1 - smoothstep(life * 0.35, life, age)) * Math.pow(this.r0[i] / r, 0.55) * 1.5;
      if (m < 0.01) continue;
      const x = this.x[i];
      const y = this.y[i];
      let c0 = Math.floor((x - r) / cw);
      let c1 = Math.floor((x + r) / cw);
      let w0 = Math.floor((y - r) / ch);
      let w1 = Math.floor((y + r) / ch);
      if (c0 < 0) c0 = 0;
      if (w0 < 0) w0 = 0;
      if (c1 > cols - 1) c1 = cols - 1;
      if (w1 > rows - 1) w1 = rows - 1;
      const inv = 1 / (r * r);
      for (let row = w0; row <= w1; row++) {
        const dy = (row + 0.5) * ch - y;
        const dy2 = dy * dy;
        let k = row * cols + c0;
        for (let c = c0; c <= c1; c++, k++) {
          const dx = (c + 0.5) * cw - x;
          const q = (dx * dx + dy2) * inv;
          if (q < 1) {
            const w = 1 - q;
            ink[k] += m * w * w;
          }
        }
      }
    }
  }
}
