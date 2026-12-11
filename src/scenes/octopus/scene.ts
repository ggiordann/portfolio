import type { CellBuffer } from "../../ascii/buffer";
import { blue, clamp, green, hash, mixRgb, noise2, red, rgb, smoothstep } from "../../ascii/math";
import type { CalmZone, Grid, Pointer, Scene } from "../../ascii/types";
import { Ink, INK_MAX } from "./ink";
import { Motes } from "./motes";
import { ARMS, HOME_TALL_X, HOME_TALL_Y, HOME_X, HOME_Y, Octopus, PAP_N, PAP_S, SMAX } from "./octopus";
import {
  EYE_RING, FLECK, HUE_DEEP, HUE_WARM, INK_BODY, INK_CREST, INK_DENSE, INK_HI, INK_LO, INK_VEIL, INK_WISP, IRIDESCENT,
  LV, makeTone, PV, SKIN_RAMP, WEB_RAMP, WEB_TINT,
} from "./palette";
import { ARM, EYE, HEAD, MANTLE, Raster, STROKE, strokeCode, WEB } from "./raster";

const DOT = 0xb7;
const RING = 0xb0;
const SUCKER = 111;
const TICK = 39;
const DASH = 0x2014;
const EDGE_UP = [39, 39];
const EDGE_DOWN = [46, 46];
const EDGE_SIDE = [DOT, 58];
/** The horn over an eye, when it points up the screen. */
const HORN_UP = 94;
/** Ink wisps along a contour: - / | \ drawn as softer marks. */
const WISP = [126, 47, 40, 92];
const WISP_R = 41;
/** The ink's rim is drawn where its density is 1 / INK_RIM. */
const INK_RIM = 4.5;
/** The pupil (a dark horizontal bar) and the glint on the eye, drawn over the cells. */
const PUPIL_CSS = "rgb(12,4,3)";
const GLINT_CSS = "rgb(255,246,224)";
/** What a click counts as: open water, the body itself, or (0..7) the outer part of one arm. */
const WATER = -1;
const BODY = 99;

/** One common octopus seen from above, big and close. Watches the cursor, reaches, startles, inks. */
export function createScene(): Scene {
  const R = new Raster();
  const ink = new Ink();
  const motes = new Motes();
  const oct = new Octopus(11);
  const tone = makeTone();
  oct.touch = typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
  let grid: Grid | null = null;
  let calm: CalmZone | null = null;
  let dimOf = new Float32Array(0);
  const dimKey = new Float64Array(5).fill(NaN);
  // this frame, per cell, before it goes to the buffer
  let bc = new Uint32Array(0);
  let ba = new Float32Array(0);
  let gch = new Uint16Array(0);
  let gc = new Uint32Array(0);
  let ga = new Float32Array(0);
  let lvOf = new Uint8Array(0);
  /** Shadow cast onto a cell by a taller neighbouring part (light from the upper left), and the neck groove. */
  let cast = new Float32Array(0);
  /** The ink's contour field, this frame. */
  let inkF = new Float32Array(0);
  /** Cells the eyes drew this frame (ink only dims them a little: it never greys the gold). */
  let eyeAt = new Uint8Array(0);
  let age = 0;
  let clock = 0;
  /** Which mote the eyes are following (for a glance), and for which glance. */
  let moteI = -1;
  let moteN = -1;
  /** Per arm, this frame: the row of the tone tables (how pale it is), so a touched arm can blanch on its own. */
  const armPi = new Int32Array(ARMS);
  // ── the eyes' pupils and glints, worked out in render() and drawn over the cells in overlay()
  /** Where each pupil sits, in half-cell steps from the middle of the eye (held, so it doesn't flicker). */
  const pupSX = new Int8Array(2);
  const pupSY = new Int8Array(2);
  /** Pupil rect and glint rect per eye (x, y, w, h), and how opaque. */
  const pupR = new Float32Array(8);
  const glR = new Float32Array(8);
  const pupA = new Float32Array(2);
  const glA = new Float32Array(2);

  /**
   * Arm span: a presence, not a wall. On wide screens half the short side (449px at 1440x900), cut less the shorter the
   * screen, where its cells are coarse and a smaller octopus would read as a blob (150-200px on a phone on its side);
   * on tall phones 0.6 of the width, a little less on tall tablets.
   */
  const spanOf = (g: Grid) => {
    const W = g.width;
    const H = g.height;
    if (H > W * 1.15) return W * (0.6 - 0.12 * smoothstep(480, 800, W));
    // the room it has: most of the short side, less on short screens, where the text leaves it a strip
    const room = Math.min(0.78 * Math.min(W, H), (0.58 + 0.12 * smoothstep(400, 560, H) + 0.08 * smoothstep(640, 800, H)) * H);
    return room * (0.8 - 0.16 * smoothstep(400, 900, H));
  };
  const viewOf = (g: Grid) => Math.min(g.width, g.height);
  /** The eye: a 4x3-cell dome on bigger cells, 3x2 on a phone's small ones (the octopus sizes it, and spaces the eyes by it). */
  const eyeW = () => oct.eyeW;
  const eyeH = () => oct.eyeH;

  function alloc(n: number) {
    if (bc.length === n) return;
    bc = new Uint32Array(n);
    ba = new Float32Array(n);
    gch = new Uint16Array(n);
    gc = new Uint32Array(n);
    ga = new Float32Array(n);
    lvOf = new Uint8Array(n);
    cast = new Float32Array(n);
    inkF = new Float32Array(n);
    eyeAt = new Uint8Array(n);
  }

  /**
   * Where one part lies over another, the lower one is shaded along the edge, down and to the right of the taller
   * one (the key light is upper left). Head and mantle meet in a groove. Separates overlapping arms at the crown.
   */
  function castShadows() {
    const { z, part, arm, cov, cols, rows } = R;
    const U = oct.U;
    const lo = 0.06 * U;
    const hi = 0.45 * U;
    cast.fill(0);
    for (let r = 1; r < rows; r++) {
      let i = r * cols + 1;
      for (let c = 1; c < cols; c++, i++) {
        const zi = z[i];
        if (zi < -1e8 || cov[i] < 0.5) continue;
        const p = part[i];
        const a = arm[i];
        let s = 0;
        // one cell up, left and up-left; then two cells up-left at half weight
        for (let k = 0; k < 4; k++) {
          const j = k === 0 ? i - cols : k === 1 ? i - 1 : k === 2 ? i - cols - 1 : r > 1 && c > 1 ? i - 2 * cols - 2 : -1;
          if (j < 0) continue;
          const zj = z[j];
          if (zj < -1e8 || (part[j] === p && arm[j] === a)) continue;
          const v = smoothstep(lo, hi, zj - zi) * (k === 3 ? 0.5 : 1);
          if (v > s) s = v;
        }
        // the neck: where head and mantle meet, both sides darken a little (part[] is only current where z was written)
        if (p === HEAD || p === MANTLE) {
          const o = p === HEAD ? MANTLE : HEAD;
          const d = i + cols;
          if (
            (z[i - 1] > -1e8 && part[i - 1] === o) ||
            (c < cols - 1 && z[i + 1] > -1e8 && part[i + 1] === o) ||
            (z[i - cols] > -1e8 && part[i - cols] === o) ||
            (d < R.n && z[d] > -1e8 && part[d] === o)
          ) {
            if (s < 0.55) s = 0.55;
          }
        }
        cast[i] = s;
      }
    }
  }

  function seed(g: Grid) {
    const W = g.width;
    const H = g.height;
    oct.setSize(spanOf(g), g.cw, g.ch);
    const tall = H > W * 1.15;
    oct.place(tall ? HOME_TALL_X * W : HOME_X * W, tall ? HOME_TALL_Y * H : HOME_Y * H, tall ? -1.45 : -0.75);
    motes.seed(W, H);
  }

  /** Creature cells fade a little inside the headline's calm zone. */
  function calmDim() {
    const c = calm;
    const k0 = c ? c.cx : -1;
    const k1 = c ? c.cy : -1;
    const k2 = c ? c.rx : -1;
    const k3 = c ? c.ry : -1;
    if (dimOf.length === R.n && dimKey[0] === k0 && dimKey[1] === k1 && dimKey[2] === k2 && dimKey[3] === k3 && dimKey[4] === R.cols) return;
    dimKey[0] = k0;
    dimKey[1] = k1;
    dimKey[2] = k2;
    dimKey[3] = k3;
    dimKey[4] = R.cols;
    if (dimOf.length !== R.n) dimOf = new Float32Array(R.n);
    for (let i = 0; i < R.n; i++) {
      if (!c) {
        dimOf[i] = 1;
        continue;
      }
      const qx = (((i % R.cols) + 0.5) * R.cw - c.cx) / c.rx;
      const qy = ((Math.floor(i / R.cols) + 0.5) * R.ch - c.cy) / c.ry;
      dimOf[i] = 1 - 0.5 * (1 - smoothstep(0.75, 1.05, Math.sqrt(qx * qx + qy * qy)));
    }
  }

  const level = (L: number) => (L <= 0 ? 0 : L >= 1 ? LV - 1 : (L * (LV - 1) + 0.5) | 0);

  /** Is this cell the creature's skin (a full tile)? */
  const solid = (i: number) => R.cov[i] >= 0.5 && R.z[i] > -1e8;

  /** Per-frame: one wet highlight mark per dome at most. */
  let peakMantle = false;
  let peakHead = false;

  /**
   * Skin: a tile coloured by light, soft mottling veined by a paler network (the reticulate pattern of a common
   * octopus), and passing clouds; then a texture mark. Every field is in body space, so marks move with the skin.
   */
  function skin(i: number, time: number, pi0: number) {
    const part = R.part[i];
    const pi = part === ARM || part === WEB ? armPi[R.arm[i]] : pi0;
    const cv = R.cov[i];
    const L = R.lit[i];
    const tu = R.tu[i];
    const tv = R.tv[i];
    const salt = part * 7 + R.arm[i] * 131;
    const M = oct.mottle;
    const U = oct.U;
    const mot = noise2(tu / M, tv / M, salt + 5) + 0.45 * noise2(tu / (0.4 * M), tv / (0.4 * M), salt + 9);
    // the network: paler lines where a finer field crosses zero
    const nn = noise2(tu / (0.62 * M), tv / (0.62 * M), salt + 13);
    const vein = smoothstep(0.8, 0.96, 1 - (nn < 0 ? -nn : nn));
    const cl = oct.cloud(R.rho[i]) * 0.18;
    let Lm = L * (0.86 + 0.15 * mot) + 0.06 * vein - cl - 0.3 * cast[i];
    if (part === WEB) Lm = Lm * 0.6 + 0.05;
    else if (part === ARM) {
      // arms: calmer mottling so the lit ridge of each tube reads (calmest near the crown, where the ridges run out
      // from under the head unbroken), faint bands across, a deep shadow where they disappear under the head
      const near = smoothstep(oct.crownR + 0.2 * U, oct.crownR + 1.1 * U, R.rho[i]);
      Lm =
        L * (0.93 + 0.07 * mot * near) + 0.04 * vein * near - cl - 0.3 * cast[i] +
        0.035 * Math.sin(tu / (0.26 * U) + R.arm[i] * 1.7) - 0.78 * R.ao[i];
    } else if (part === HEAD) {
      // the head: a smooth wet dome, a touch brighter than the arm roots round it
      Lm = L * (0.95 + 0.05 * mot) + 0.02 * vein - cl - 0.3 * cast[i] + 0.08 - 0.42 * R.ao[i];
    } else Lm += 0.04 - 0.3 * R.ao[i];
    const lv = level(Lm);
    lvOf[i] = lv;
    bc[i] = tone.block[pi + lv];
    // broad patches drift warmer (ochre) or deeper (wine), as the skin of a common octopus does; less when pale
    const hue = noise2(tu / (2.2 * M), tv / (2.2 * M), salt + 17);
    const hk = (hue < 0 ? -hue : hue) * 0.2 * (1 - oct.pale) * (part === HEAD ? 0.5 : 1);
    if (hk > 0.02) bc[i] = mixRgb(bc[i], hue > 0 ? HUE_WARM : HUE_DEEP, hk);
    ba[i] = cv >= 0.85 ? 1 : 0.35 + 0.65 * ((cv - 0.5) / 0.35);
    // texture: a smooth field, so marks come in patches that move with the skin, not per-cell static
    const tn = noise2(tu / oct.texel, tv / oct.texel, salt + 11);
    if (part === WEB) {
      // a thin membrane: dimmer and cooler than the arms, with a fine grain running out from the mouth
      bc[i] = mixRgb(tone.block[pi + lv], WEB_TINT, 0.32);
      ba[i] *= 0.78;
      gch[i] = tn > 0.05 ? WEB_RAMP[((tn * 9) | 0) % WEB_RAMP.length] : 0;
      gc[i] = tone.lift[pi + Math.min(LV - 1, lv + 8)];
      ga[i] = 0.4;
      return;
    }
    const shade = 1 - Lm;
    gch[i] = 0;
    gc[i] = tone.engrave[pi + lv];
    ga[i] = 0.7;
    // grain in the shadows: clustered, never on lit skin, never on the smooth head
    const grain = smoothstep(0.42, 0.85, shade) + 0.55 * tn - oct.pale * 1.5 - (part === ARM ? 0.25 : 0);
    if (grain > 0.35 && part !== HEAD) gch[i] = SKIN_RAMP[grain > 0.95 ? 3 : grain > 0.7 ? 2 : grain > 0.5 ? 1 : 0];
    if (part !== ARM && R.spec[i] > 0.2) {
      // the wet highlight on the domes: brighter tiles, no marks, and one bright glint at its peak
      const sp = R.spec[i];
      bc[i] = tone.block[pi + Math.min(LV - 1, lv + 2 + Math.round(4 * sp))];
      gch[i] = 0;
      const first = part === MANTLE ? !peakMantle : !peakHead;
      if (sp > 0.82 && first) {
        if (part === MANTLE) peakMantle = true;
        else peakHead = true;
        gch[i] = DOT;
        gc[i] = tone.cream[Math.round(oct.pale * (PV - 1))];
        ga[i] = 0.85;
      }
    } else if (part === MANTLE || part === HEAD) {
      // rare iridescent flecks: a texel brightens and fades on a slow staggered clock
      const ku = Math.floor(tu / oct.texel);
      const kv = Math.floor(tv / oct.texel);
      const ph = time * 0.3 + hash(ku, kv, salt + 3) * 9;
      const ep = Math.floor(ph);
      const h2 = hash(ku, kv, salt + ep * 31 + 17);
      if (h2 < 0.018) {
        const env = Math.sin((ph - ep) * Math.PI);
        if (env > 0.2) {
          gch[i] = DOT;
          gc[i] = mixRgb(tone.lift[pi + lv], h2 < 0.006 ? IRIDESCENT[(h2 * 997) % 3 | 0] : FLECK, env);
          ga[i] = 0.9;
        }
      }
    }
  }

  /**
   * The eye: a raised dome of gold lit from the upper left (4x3 cells with its corners in shadow, or 3x2 on a phone),
   * set in a ring of dark amber skin: the lid above catches the light, the dome's shadow falls below and to the right.
   * The lid closes from the top. Its pupil, a dark horizontal bar about half the eye's width, and a fixed glint are
   * worked out here and drawn over the cells by overlay(), so the bar is one solid piece that steps by half cells.
   */
  function eye(e: number, pi: number) {
    const { cw, ch, cols, rows } = R;
    const SW = eyeW();
    const SH = eyeH();
    const c0 = Math.round(oct.eyeX[e] / cw - SW / 2);
    const r0 = Math.round(oct.eyeY[e] / ch - SH / 2);
    const lid = oct.lid;
    const shut = SH === 3 ? (lid > 0.85 ? 3 : lid > 0.55 ? 2 : lid > 0.2 ? 1 : 0) : lid > 0.75 ? 2 : lid > 0.25 ? 1 : 0;
    let veil = 0;
    let dim = 0;
    let seen = 0;
    for (let dr = -1; dr <= SH; dr++) {
      const r = r0 + dr;
      if (r < 0 || r >= rows) continue;
      for (let dc = -1; dc <= SW; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= cols) continue;
        const i = r * cols + c;
        const inside = dr >= 0 && dr < SH && dc >= 0 && dc < SW;
        if (!inside) {
          if ((dr === -1 || dr === SH) && (dc === -1 || dc === SW)) continue;
          if (R.z[i] < -1e8 || R.cov[i] < 0.5) continue;
          const p = R.part[i];
          if (p !== HEAD && p !== EYE && p !== MANTLE && p !== ARM) continue;
          const base = lvOf[i];
          const lv = dr === -1 ? base + 4 : dc === -1 ? base - 1 : dr === SH ? base - 9 : base - 6;
          const l = clamp(lv, 1, LV - 1);
          bc[i] = mixRgb(tone.block[pi + l], EYE_RING, dr === -1 ? 0.35 : 0.55);
          ba[i] = 1;
          gch[i] = 0;
          continue;
        }
        veil += R.ink[i];
        dim += dimOf[i];
        seen++;
        eyeAt[i] = 1;
        if (dr < shut) {
          // the lid, closing from the top: skin, its edge drawn along the lowest row it covers
          const lv = clamp(20 - (dc === SW - 1 ? 3 : 0) - 2 * dr, 0, LV - 1);
          bc[i] = tone.block[pi + lv];
          ba[i] = 1;
          gch[i] = dr === shut - 1 ? DASH : 0;
          gc[i] = tone.engrave[pi + lv];
          ga[i] = 0.9;
          continue;
        }
        // gold iris, a dome lit from the upper left: brightest at the top left, deep amber to the lower right, its
        // corners turning away into shadow
        const corner = SW === 4 && (dr === 0 || dr === SH - 1) && (dc === 0 || dc === SW - 1);
        const L = clamp(0.93 - (0.3 / SW) * dc - (0.36 / SH) * dr - (corner ? 0.2 : 0), 0.22, 1);
        bc[i] = tone.iris[level(L)];
        ba[i] = 1;
        gch[i] = 0;
      }
    }
    // ── the pupil: a bar, half the eye wide, that slides toward the gaze in half-cell steps across and down
    const open = SH - shut;
    const k = e * 4;
    if (open <= 0 || seen === 0) {
      pupA[e] = 0;
      glA[e] = 0;
      return;
    }
    const x0 = c0 * cw;
    const y0 = (r0 + shut) * ch;
    const pw = 2 * cw;
    const fr = oct.fright;
    const ph = fr > 0.5 ? 2 : Math.max(2, Math.round(ch * (0.3 + 0.42 * oct.dilate) * (open === 1 ? 0.8 : 1)));
    // how many half-cell steps it may go each way from the middle, and where the gaze wants it
    const nx = SW === 4 ? 2 : 1;
    const ny = open - 1;
    const wantX = clamp(oct.pupX[e] * (nx + 0.45), -nx, nx);
    const wantY = clamp(oct.pupY[e] * (ny + 0.45), -ny, ny);
    if (Math.abs(wantX - pupSX[e]) > 0.62) pupSX[e] = Math.round(wantX);
    if (Math.abs(wantY - pupSY[e]) > 0.62) pupSY[e] = Math.round(wantY);
    const sx = clamp(pupSX[e], -nx, nx);
    let sy = clamp(pupSY[e], -ny, ny);
    // the dome's corners turn away: in the far corners the bar keeps a little in from the edge
    if (SW === 4 && Math.abs(sx) === 2 && Math.abs(sy) === 2) sy = Math.sign(sy);
    const cx = x0 + (SW * cw) / 2 + (sx * cw) / 2;
    const cy = y0 + (open * ch) / 2 + (sy * ch) / 2;
    pupR[k] = Math.round(cx - pw / 2) + 1;
    pupR[k + 1] = Math.round(cy - ph / 2) + 1;
    pupR[k + 2] = pw - 1;
    pupR[k + 3] = ph;
    const shade = clamp(1 - (0.75 * veil) / seen, 0.2, 1);
    pupA[e] = (dim / seen) * shade * smoothstep(0, 1.1, age);
    // the glint: fixed at the upper left of the open eye, a reflection, so it stays put as the pupil moves
    const gs = cw >= 10 ? 3 : 2;
    glR[k] = x0 + (SW === 4 ? Math.round(cw * 0.55) : 3);
    glR[k + 1] = y0 + (SW === 4 && shut === 0 ? 4 : 3);
    glR[k + 2] = gs;
    glR[k + 3] = gs;
    glA[e] = shut >= SH - 1 && SH === 3 ? 0 : pupA[e] * 0.95;
  }

  /** What a click lands on: the body (head, mantle, crown and the arms' roots), an arm further out, or water. */
  function probe(x: number, y: number) {
    if (oct.hits(x, y)) return BODY;
    const c0 = Math.floor(x / R.cw);
    const r0 = Math.floor(y / R.ch);
    // the cell itself first, then its neighbours (a fingertip is forgiven by a cell)
    for (let k = 0; k < 9; k++) {
      const c = c0 + (k === 0 ? 0 : ((k - 1) % 3) - 1);
      const r = r0 + (k === 0 ? 0 : Math.floor((k - 1) / 3) - 1);
      if (c < 0 || r < 0 || c >= R.cols || r >= R.rows) continue;
      const i = r * R.cols + c;
      if (solid(i)) {
        const p = R.part[i];
        return p === ARM || p === WEB ? R.arm[i] : BODY;
      }
      if (R.ln[i] > 0) return R.la[i];
    }
    return WATER;
  }

  const scene: Scene & { __oct?: Octopus; __R?: Raster; __ink?: Ink } = {
    resize(g: Grid) {
      R.resize(g.cols, g.rows, g.cw, g.ch);
      alloc(R.n);
      if (!grid) {
        grid = g;
        seed(g);
        return;
      }
      const kx = g.width / grid.width;
      const ky = g.height / grid.height;
      grid = g;
      const U0 = oct.U;
      oct.setSize(spanOf(g), g.cw, g.ch);
      const kU = oct.U / U0;
      oct.rescale(kx, ky, kU);
      ink.rescale(kx, ky, kU);
      motes.rescale(kx, ky, g.width, g.height);
      moteI = -1;
      moteN = -1;
    },

    step(dt: number, time: number, pointer: Pointer, zone: CalmZone | null) {
      if (!grid) return;
      calm = zone;
      clock = time;
      age += dt;
      // what it knows of its ink, and the mote it may be watching
      oct.inkX = ink.cx;
      oct.inkY = ink.cy;
      oct.inkV = ink.vig;
      if (oct.glMote) {
        if (moteN !== oct.glN) {
          moteN = oct.glN;
          moteI = motes.pick(oct.x, oct.y, 1.2 * oct.U, 5 * oct.U);
        }
        if (moteI >= 0 && moteI < motes.n) {
          oct.glX = motes.x[moteI];
          oct.glY = motes.y[moteI];
        }
      }
      oct.step(dt, time, pointer, zone, grid.width, grid.height);
      if (oct.inkRate > 0) ink.emit(oct.sipX, oct.sipY, -oct.jetX, -oct.jetY, oct.inkRate, dt, oct.U);
      ink.step(dt, time, oct.U);
      motes.step(dt, time, grid.width, grid.height, oct, viewOf(grid));
    },

    poke(x: number, y: number) {
      if (!grid) return;
      const hit = probe(x, y);
      if (hit === BODY) oct.startle(x, y, clock, grid.width, grid.height, calm);
      else if (hit !== WATER) oct.touchArm(hit, x, y, clock);
      else {
        oct.lookAt(x, y, clock);
        motes.ripple(x, y);
      }
    },

    scroll(dy: number) {
      if (!grid) return;
      // the octopus and its ink sit deep: they slide past at under a third of the page's speed (the animal itself
      // only so far: see Octopus.shift)
      const s = clamp(-dy * 0.3, -grid.height, grid.height);
      oct.shift(s);
      ink.shift(s);
      motes.shift(clamp(dy, -grid.height * 2, grid.height * 2));
    },

    render(buf: CellBuffer, time: number) {
      if (!grid) return;
      R.clear();
      oct.rasterize(R);
      ink.splat(R);
      calmDim();
      oct.prepare(time);
      const fade = smoothstep(0, 1.1, age);
      const { cov, z, ln, cols, n } = R;
      const inkD = R.ink;
      const pale = Math.round(oct.pale * (PV - 1));
      const pi = pale * LV;
      for (let a = 0; a < ARMS; a++) armPi[a] = Math.round(Math.max(oct.pale, 0.85 * oct.armPale[a]) * (PV - 1)) * LV;
      peakMantle = false;
      peakHead = false;
      ba.fill(0);
      gch.fill(0);
      eyeAt.fill(0);
      castShadows();

      // ── base: skin tiles, thin arm strokes, soft silhouette edges
      for (let i = 0; i < n; i++) {
        const cv = cov[i];
        if (cv >= 0.5 && z[i] > -1e8) {
          skin(i, time, pi);
        } else if (ln[i] > 0) {
          // thinner arm: a chain of fading tiles along the skeleton, ending in strokes
          const la = R.la[i];
          const pa = armPi[la];
          const u = R.lu[i];
          const salt = ARM * 7 + la * 131;
          const th = smoothstep(0.12, 0.45, R.lt[i]);
          const cl = oct.cloud(oct.crownR + u) * 0.18;
          const Lm = 0.62 * (0.86 + 0.24 * noise2(u / oct.mottle, 0.5, salt + 5)) - cl;
          const lv = level(Lm);
          lvOf[i] = lv;
          if (th > 0.04) {
            bc[i] = tone.block[pa + lv];
            ba[i] = th * (0.5 + 0.5 * ln[i]);
          }
          if (th > 0.6) {
            gch[i] = SKIN_RAMP[Math.min(SKIN_RAMP.length - 1, 2 + Math.round(2 * noise2(u / oct.texel, 0.5, salt)))];
            gc[i] = tone.engrave[pa + lv];
            ga[i] = 0.9;
          } else {
            // a stroke only where it carries on from a neighbour along the arm; a lone one ends the tip as a sucker
            const c = i % cols;
            let joined = false;
            for (let k = 0; k < 8 && !joined; k++) {
              const dc = k < 3 ? k - 1 : k < 5 ? (k === 3 ? -1 : 1) : k - 6;
              const dr = k < 3 ? -1 : k < 5 ? 0 : 1;
              const cc = c + dc;
              if (cc < 0 || cc >= cols) continue;
              const j = i + dr * cols + dc;
              if (j < 0 || j >= n) continue;
              if ((ln[j] > 0 && R.la[j] === la) || (cov[j] >= 0.5 && z[j] > -1e8 && R.part[j] === ARM && R.arm[j] === la)) joined = true;
            }
            if (joined) {
              gch[i] = STROKE[R.ld[i]];
              gc[i] = tone.lift[pa + Math.min(LV - 1, lv + 9)];
              ga[i] = 0.6 + 0.35 * ln[i];
            } else {
              bc[i] = tone.block[pa + lv];
              ba[i] = Math.max(ba[i], 0.35);
              gch[i] = SUCKER;
              gc[i] = tone.cream[Math.round(Math.max(oct.pale, oct.armPale[la]) * (PV - 1))];
              ga[i] = 0.55;
            }
          }
        } else if (cv > 0.12) {
          // silhouette edge: a faint tile where it's nearly covered, and a light glyph sitting toward the body
          const pe = R.ep[i] === ARM || R.ep[i] === WEB ? armPi[R.ea[i]] : pi;
          if (cv > 0.3 && R.ep[i] !== WEB) {
            const lt = 0.5 - 0.35 * (R.ex[i] * 0.6 + R.ey[i] * 0.75);
            bc[i] = tone.block[pe + level(lt * 0.7)];
            ba[i] = (cv - 0.3) * 1.6;
          }
          const ny = R.ey[i];
          const strong = cv > 0.27 ? 1 : 0;
          gch[i] = ny > 0.55 ? EDGE_UP[strong] : ny < -0.55 ? EDGE_DOWN[strong] : EDGE_SIDE[strong];
          gc[i] = tone.lift[pe + 16];
          ga[i] = Math.min(0.6, 1.4 * cv - 0.05) * (R.ep[i] === WEB ? 0.6 : 1);
        }
      }

      // ── papillae: small raised bumps on the mantle, a few, softly lit (not to be mistaken for suckers)
      for (let p = 0; p < PAP_N; p++) {
        if (PAP_S[p] < 0.45) continue;
        const i = R.index(oct.papX[p], oct.papY[p]);
        if (i < 0 || R.part[i] !== MANTLE || cov[i] < 0.5 || z[i] < -1e8) continue;
        if (R.spec[i] > 0.15 || gch[i]) continue;
        const lv = lvOf[i];
        gch[i] = PAP_S[p] > 0.78 ? TICK : DOT;
        gc[i] = tone.lift[pi + Math.min(LV - 1, lv + 7)];
        ga[i] = 0.5;
      }

      // ── suckers: a dim row of rims along each arm's inner edge, cream rings where it curls and shows them
      for (let a = 0; a < ARMS; a++) {
        const nS = oct.suckN[a];
        const pa = armPi[a];
        const cream = tone.cream[(pa / LV) | 0];
        for (let j = 0; j < nS; j++) {
          const q = a * SMAX + j;
          const v = oct.suckV[q];
          const i = R.index(oct.suckX[q], oct.suckY[q]);
          if (i < 0) continue;
          const sol = cov[i] >= 0.5 && z[i] > -1e8 && R.part[i] === ARM && R.arm[i] === a;
          const thin = !sol && ln[i] > 0 && R.la[i] === a;
          if (!sol && !(thin && v > 0.3)) continue;
          const r = oct.suckR[q];
          const big = r > 0.42 * R.cw && v > 0.45;
          const lv = lvOf[i];
          gch[i] = big ? SUCKER : RING;
          gc[i] = v > 0.3 ? cream : tone.lift[pa + Math.min(LV - 1, lv + 12)];
          ga[i] = 0.42 + 0.56 * smoothstep(0.1, 0.7, v);
          if (sol && v > 0.3) bc[i] = tone.block[pa + Math.min(LV - 1, lv + 3)];
        }
      }

      // ── the eyes, each with its horn: a raised spike just outside the dome, toward the mantle
      {
        const SW = eyeW();
        const SH = eyeH();
        for (let e = 0; e < 2; e++) {
          eye(e, pi);
          const hx = oct.hornX[e];
          const hy = oct.hornY[e];
          const i = R.index(oct.eyeX[e] + hx * (SW * 0.5 + 0.6) * R.cw, oct.eyeY[e] + hy * (SH * 0.5 + 0.6) * R.ch);
          if (i < 0 || z[i] < -1e8 || cov[i] < 0.5) continue;
          // a lit bump with its point engraved into it
          const lv = Math.min(LV - 1, lvOf[i] + 8);
          bc[i] = tone.block[pi + lv];
          ba[i] = 1;
          // a spike when it stands up the screen, else the round tip of a raised papilla
          const ax = hx < 0 ? -hx : hx;
          const up = hy < 0 && -hy > ax;
          gch[i] = up ? HORN_UP : RING;
          gc[i] = up ? tone.engrave[pi + lv] : tone.lift[pi + Math.min(LV - 1, lv + 9)];
          ga[i] = 0.9;
        }
      }

      // ── ink: a dusky violet plume of tiles whose opacity follows the density with a soft falloff and a slow billow,
      // fine specks at its thin edge, and while it's young a few long lavender strokes along its rim. Over the
      // animal it never draws marks: it only darkens and greys the skin (strongly only while it's being squirted).
      if (ink.live) {
        const rowsN = R.rows;
        const fs = 1 / (0.5 * oct.U);
        const tw = time * 0.11;
        const young = 1 - smoothstep(0.5, 1.5, ink.since);
        const squirting = oct.jetT >= 0 && oct.jetT - oct.jetLag < 1.2;
        const veilK = squirting ? 0.6 : 0.2;
        if (young > 0) {
          for (let i = 0; i < n; i++) {
            const d = inkD[i];
            if (d < 0.02) {
              inkF[i] = -9;
              continue;
            }
            const x = ((i % cols) + 0.5) * R.cw * fs;
            const y = (((i / cols) | 0) + 0.5) * R.ch * fs;
            // contour value: log density (one step per doubling), warped a little so the outline curls
            inkF[i] = Math.log2(d * INK_RIM) + 0.4 * noise2(x - tw, y + tw * 0.7, 61);
          }
        }
        for (let i = 0; i < n; i++) {
          const d = inkD[i];
          if (d < 0.02) continue;
          const col = i % cols;
          const row = (i / cols) | 0;
          const x = (col + 0.5) * R.cw * fs;
          const y = (row + 0.5) * R.ch * fs;
          // billows: two scales of a slowly turning field, so the plume has lobes and curls, not a flat fill
          const billow = clamp(0.5 + 0.38 * noise2(x * 0.75 + tw, y * 0.75 - tw * 0.6, 83) + 0.24 * noise2(x * 1.9 - tw * 1.7, y * 1.9 + tw, 89), 0, 1);
          if (eyeAt[i]) {
            bc[i] = mixRgb(bc[i], INK_VEIL, 0.5 * veilK * smoothstep(0.05, 1.4, d));
            continue;
          }
          if (ba[i] > 0) {
            // over the animal: darker, greyer, cooler, never marked
            const v = veilK * smoothstep(0.05, 1.4, d) * (0.75 + 0.25 * billow);
            const c = bc[i];
            const lum = 0.3 * red(c) + 0.55 * green(c) + 0.15 * blue(c);
            const grey = rgb(lum * 0.55 + 6, lum * 0.5 + 4, lum * 0.62 + 10);
            bc[i] = mixRgb(mixRgb(c, grey, Math.min(1, v * 1.4)), INK_VEIL, v * 0.6);
            if (gch[i]) ga[i] *= 1 - 0.7 * v;
            continue;
          }
          // the plume: tiles from barely there at its edge to a dusky violet in the thick of it, lit on the crests of
          // its billows and thin in their troughs; specks where it's too thin for a tile
          const body = smoothstep(0.04, 1.4, d);
          const a = 0.52 * body * (0.22 + 0.78 * billow);
          if (a > 0.07) {
            const crest = smoothstep(0.52, 0.9, billow);
            bc[i] = mixRgb(mixRgb(INK_LO, INK_HI, smoothstep(0.1, 1.1, d)), INK_CREST, 0.85 * crest * smoothstep(0.15, 0.8, body));
            ba[i] = a;
          } else if (d < 0.12 && hash(i, 17, 5) < 0.06 + 1.6 * d * billow) {
            // a sparse fringe of specks where it's too thin for a tile
            buf.speck(i, INK_WISP, (0.25 + 2 * d) * dimOf[i] * fade);
          }
          gch[i] = 0;
          if (young <= 0) continue;
          // the rim, while it's young: long strokes along the outline, broken into wisps by a slow field
          const f = inkF[i];
          const fr = col < cols - 1 ? inkF[i + 1] : -9;
          const fd = row < rowsN - 1 ? inkF[i + cols] : -9;
          const fl = col > 0 ? inkF[i - 1] : -9;
          const fu = row > 0 ? inkF[i - cols] : -9;
          const band = Math.floor(f);
          const hi = Math.max(band, Math.floor(fr), Math.floor(fd));
          const onLine = (Math.floor(fr) !== band || Math.floor(fd) !== band) && hi === 0;
          if (!onLine) continue;
          const wisp = smoothstep(-0.1, 0.35, noise2(x * 1.4 + tw * 1.3, y * 1.4 - tw, 67) + 0.2 * d - 0.1);
          if (wisp < 0.45) continue;
          const sc = strokeCode(-(fd - fu) / R.ch, (fr - fl) / R.cw);
          const bright = 0.85 * wisp * young;
          const h = hash(i, 7, 3);
          gch[i] = bright > 0.55 ? INK_BODY[sc * 2 + (h > 0.5 ? 1 : 0)] : sc === 2 ? (fr - fl > 0 ? WISP[2] : WISP_R) : WISP[sc];
          gc[i] = mixRgb(INK_WISP, INK_DENSE, bright);
          ga[i] = 0.15 + 0.6 * bright;
        }

        // the squirt: while puffs are still flying from the siphon, each streaks along its path with a fainter cell
        // trailing it, so the burst has a direction; once the water has braked them they're just smoke
        const U = oct.U;
        for (let p = 0; p < INK_MAX; p++) {
          const w = ink.weight(p);
          if (w < 0.04) continue;
          const px = ink.x[p];
          const py = ink.y[p];
          const i = R.index(px, py);
          if (i < 0) continue;
          const vx = ink.tvx[p];
          const vy = ink.tvy[p];
          const sp = Math.sqrt(vx * vx + vy * vy);
          const fast = smoothstep(0.9 * U, 1.8 * U, sp);
          if (fast <= 0) continue;
          const b0 = Math.min(1, w * 1.1) * fast * (1 - 0.5 * smoothstep(0.8, 2.2, inkD[i]));
          for (let k = 0; k < 2; k++) {
            const b = k === 0 ? b0 : b0 * 0.5;
            const j = k === 0 ? i : sp > 1e-3 ? R.index(px - (vx / sp) * R.cw, py - (vy / sp) * R.ch) : -1;
            if (j < 0 || b < 0.1 || solid(j) || ln[j] > 0) continue;
            if (gch[j] && ga[j] >= 0.12 + 0.66 * b) continue;
            const sc = strokeCode(vx, vy);
            gch[j] = sc === 2 ? 124 : STROKE[sc];
            gc[j] = mixRgb(INK_WISP, INK_DENSE, b);
            ga[j] = 0.12 + 0.66 * b;
          }
        }
      }

      for (let i = 0; i < n; i++) {
        const dim = dimOf[i] * fade;
        if (ba[i] > 0) buf.block(i, bc[i], ba[i] * dim);
        if (gch[i]) buf.glyph(i, gch[i], gc[i], ga[i] * dim);
      }

      motes.render(buf, R, fade);
    },

    /** The pupils and glints: solid bars and specks over the eye cells, in CSS px. */
    overlay(ctx: CanvasRenderingContext2D) {
      if (!grid) return;
      const a0 = ctx.globalAlpha;
      for (let e = 0; e < 2; e++) {
        const k = e * 4;
        if (pupA[e] > 0.02) {
          ctx.globalAlpha = pupA[e];
          ctx.fillStyle = PUPIL_CSS;
          ctx.fillRect(pupR[k], pupR[k + 1], pupR[k + 2], pupR[k + 3]);
        }
        if (glA[e] > 0.02) {
          ctx.globalAlpha = glA[e];
          ctx.fillStyle = GLINT_CSS;
          ctx.fillRect(glR[k], glR[k + 1], glR[k + 2], glR[k + 3]);
        }
      }
      ctx.globalAlpha = a0;
    },
  };
  // Handles for the dev test scripts; stripped from production builds.
  if (import.meta.env.DEV) {
    scene.__oct = oct;
    scene.__R = R;
    scene.__ink = ink;
  }
  return scene;
}
