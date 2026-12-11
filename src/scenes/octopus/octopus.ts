import { clamp, hash, noise2, smoothstep, TAU, wrapAngle } from "../../ascii/math";
import type { CalmZone, Pointer } from "../../ascii/types";
import { ARM, EYE, HEAD, MANTLE, type Raster, WEB } from "./raster";

export const SEG = 28;
export const J = SEG + 1;
export const ARMS = 8;
/** Arm roots around the mouth, radians from straight ahead: L1..L4, R1..R4. */
const ROOT = [-0.42, -1.1, -1.8, -2.42, 0.42, 1.1, 1.8, 2.42];
const LENGTH = [0.92, 1, 1.04, 0.95, 0.9, 1.02, 1.05, 0.96];
/** Two alternating sets for the crawl: one reaches while the other pulls. */
const SET = [0, 1, 0, 1, 1, 0, 1, 0];
/** Neighbouring arms joined by the web; the back gap hides under the mantle. */
const WEB_PAIRS = [0, 4, 0, 1, 1, 2, 2, 3, 4, 5, 5, 6, 6, 7];
const WEB_K = 12;
/** Joints along an arm (0..1), closer together toward the tip so coils stay round. */
export const SJ = new Float32Array(J);
for (let k = 0; k < J; k++) SJ[k] = 1 - Math.pow(1 - k / SEG, 1.35);
const MID = new Float32Array(SEG);
for (let k = 0; k < SEG; k++) MID[k] = (SJ[k] + SJ[k + 1]) * 0.5;
/** Arm thickness along its length (0..1 of the root radius): a muscular base, a fine tip. */
const thick = (s: number) => Math.pow(1 - s, 1.05) * 0.92 + 0.08;
/** Where the tip coil lives along the arm, 0..1. */
const COIL = new Float32Array(SEG);
for (let k = 0; k < SEG; k++) COIL[k] = MID[k] > 0.38 ? Math.pow((MID[k] - 0.38) / 0.62, 1.1) : 0;
/** Where along the arm the minimum curvature applies: the middle, not the root or the tip. */
const MIDW = new Float32Array(SEG);
for (let k = 0; k < SEG; k++) MIDW[k] = smoothstep(0.06, 0.2, MID[k]) * (1 - smoothstep(0.78, 0.94, MID[k]));
/** Each arm's place in the ring round the mouth (L4 L3 L2 L1 R1 R2 R3 R4), so neighbours can be told apart. */
const RING = [3, 2, 1, 0, 4, 5, 6, 7];
/** Within this angle of where it's facing, only the eyes follow what it watches; beyond it, the body turns. */
const DEAD = 0.87;
/** Dash lengths to consider, in mantle lengths, longest first; and the short ones for a hop. */
const DASH_D = [2.2, 1.9, 1.6, 1.35, 1.1, 0.85];
const HOP_D = [0.5, 0.36, 0.22];

/** Where it likes to rest, as fractions of the screen: upper right on wide screens, upper middle on tall ones. */
export const HOME_X = 0.76;
export const HOME_Y = 0.44;
export const HOME_TALL_X = 0.5;
export const HOME_TALL_Y = 0.45;

/** The corner links (top right): a band its body never lands in and its arms curl away from. */
export function navBand(W: number, H: number) {
  return { x: W - Math.max(0.44 * W, 240), y: Math.max(0.09 * H, 64) };
}

/** Suckers per arm, at most. */
export const SMAX = 44;

/** Mantle papillae: u along (-1 neck .. 1 tip), v across (-1..1), size 0..1. Evenly scattered. */
export const PAP_U = new Float32Array(48);
export const PAP_V = new Float32Array(48);
export const PAP_S = new Float32Array(48);
export const PAP_N = (() => {
  let n = 0;
  for (let k = 0; k < 4000 && n < PAP_U.length; k++) {
    const u = hash(k, 1, 404) * 2 - 1;
    const v = hash(k, 2, 404) * 2 - 1;
    const vv = v / (1 + 0.16 * u);
    if (u * u + vv * vv > 0.78) continue;
    let ok = true;
    for (let j = 0; j < n && ok; j++) {
      const du = u - PAP_U[j];
      const dv = (v - PAP_V[j]) * 0.8;
      if (du * du + dv * dv < 0.075) ok = false;
    }
    if (!ok) continue;
    PAP_U[n] = u;
    PAP_V[n] = v;
    PAP_S[n] = hash(k, 3, 404);
    n++;
  }
  return n;
})();

/**
 * Distance from a calm zone grown by `pad`, in zone radii: below 1 is inside. A superellipse (p = 4), so the
 * corners of the text block the zone stands for are covered too.
 */
export function calmNorm(x: number, y: number, c: CalmZone, pad: number) {
  const qx = (x - c.cx) / (c.rx + pad);
  const qy = (y - c.cy) / (c.ry + pad);
  const q2 = qx * qx + qy * qy;
  return Math.sqrt(Math.sqrt(qx * qx * qx * qx + qy * qy * qy * qy + 0.15 * q2 * q2));
}

/**
 * A common octopus seen from above. The body is a point (the mouth, where the arms meet) with a
 * heading; `ang` points from the mouth to the mantle tip. Each arm is a chain of joints whose absolute
 * angles ease toward targets built from a travelling curl wave, per-arm noise and a tip coil, blended
 * with reach (cursor), streaming (swimming) and gait (gliding), and bent away from the headline, the screen's
 * edges and the corner links. A poke on the body plans a dash first (plan()) and then flies it; the body only
 * ever turns its mantle where it stays on screen and off the text.
 */
export class Octopus {
  // ── size (U: one seventh of the arm span)
  U = 100;
  armLen = 360;
  crownR = 30;
  rRoot = 21;
  headA = 40;
  headB = 48;
  mantleA = 88;
  mantleB = 64;
  eyeR = 17;
  /** The eye's sprite, in cells (scene.ts draws it): a 4x3 dome, or 3x2 on a phone's small cells. */
  eyeW = 4;
  eyeH = 3;
  texel = 12;
  mottle = 45;
  cw = 12;
  ch = 18;

  // ── body
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  ang = 0;
  angV = 0;
  sway = 0;
  swayV = 0;
  gait = 0;
  breath = 1;
  swim = 0;
  mx = 0;
  my = 0;

  // ── mood
  pale = 0;
  flinch = 0;
  /** Seconds into a dash (or a hop), -1 when not jetting. */
  jetT = -1;
  /** A big turn is made first, on the spot, for this long; then the thrust. */
  jetLag = 0;
  jetX = 1;
  jetY = 0;
  /** The heading to jet along, unwrapped (so a big turn goes round the side that keeps the mantle on screen). */
  jetAng = 0;
  /** Where the dash lands (the mouth), screen px. */
  jetTx = 0;
  jetTy = 0;
  jetV = 0;
  /** This jet squirts ink. A hop is a small jet: arms barely gather, no ink. */
  jetInk = true;
  jetHop = false;
  private landed = false;
  lastStartle = -99;
  private lastInk = -99;
  /** Recent pokes, decaying: pokes in a row send it toward home rather than toward the walls. */
  pokes = 0;
  /** Ink to release this step (0..1), from the siphon at (sipX, sipY). */
  inkRate = 0;
  sipX = 0;
  sipY = 0;
  /** The ink in the water (the scene keeps these current): its weighted centre and how much is left (~1 fresh). */
  inkX = 0;
  inkY = 0;
  inkV = 0;
  bundle = 1;
  bundleV = 0;
  cloudT0 = -99;
  nextCloud = 16;
  cloudEnv = 0;
  cloudFront = 0;

  // ── attention
  watch = 0;
  attX = 0;
  attY = 0;
  cuX = 0;
  cuY = 0;
  curiousUntil = -1;
  gazeX = 0;
  gazeY = 0;
  lookBack = 1;
  /** The heading it has settled on while watching (turns are decisive, not a continuous track). */
  faceAng = 0;
  /** No hover (a phone): never drowsy, and taps are held in view longer. Set by the scene. */
  touch = false;
  private ptrEver = false;
  /** With nothing to watch it glances about: at the headline, open water, a drifting mote, the way the page moves. */
  glX = 0;
  glY = 0;
  /** The current glance follows a mote (the scene feeds its position into glX, glY while this is set). */
  glMote = false;
  /** Counts glances at motes, so the scene knows when to pick a new one. */
  glN = 0;
  private nextGlance = 1.5;
  /** The way round a big turn is going (+1/-1), 0 when not in one. */
  private sweep = 0;
  /** What it watches: its bearing last step, how fast that's swinging round, how long it's been outside the dead zone. */
  private lookPrev = 0;
  private lookW = 0;
  private outFor = 0;
  /** Since the last decisive turn, and how long what it watches has kept still. */
  private holdFor = 9;
  private stillFor = 0;
  private scrollDir = 0;
  private scrollT = -9;

  // ── where it likes to be
  homeX = 0;
  homeY = 0;
  private homeKey = NaN;
  restX = 0;
  restY = 0;
  restUntil = -1;
  private scrollAcc = 0;
  scrollV = 0;
  /** The headline's calm zone as of the last step (a scroll never carries the body into it). */
  private calm: CalmZone | null = null;
  W = 1;
  H = 1;
  /** The corner links' band (see navBand), kept for the current screen size. */
  private navX = 0;
  private navY = 0;
  private navKey = -1;

  // ── arms
  readonly th = new Float32Array(ARMS * SEG);
  readonly px = new Float32Array(ARMS * J);
  readonly py = new Float32Array(ARMS * J);
  readonly rad = new Float32Array(J);
  /** The tightest a segment may coil (radians per unit of arm length): no tighter than its own thickness allows. */
  private readonly kMax = new Float32Array(SEG);
  readonly reachW = new Float32Array(ARMS);
  private readonly reachV = new Float32Array(ARMS);
  /** 0: not reaching, 1: the arm that leads, 2: a second that follows it, at half weight, a beat later. */
  private readonly sel = new Uint8Array(ARMS);
  private readonly want = new Uint8Array(ARMS);
  private readonly selAge = new Float32Array(ARMS);
  /** A touched arm snatches back into a tight curl and blanches (0..1, fading). */
  readonly recoil = new Float32Array(ARMS);
  readonly armPale = new Float32Array(ARMS);
  private readonly wrapSign = new Float32Array(ARMS);
  private readonly curlSign = new Float32Array(ARMS);
  private readonly phase = new Float32Array(ARMS);
  private readonly rest = new Float32Array(ARMS);
  readonly lenMul = new Float32Array(ARMS);
  private readonly alpha = new Float32Array(SEG);
  private alphaDt = 0;
  private readonly cost = new Float32Array(ARMS);
  private nReach = 0;
  reachX = 0;
  reachY = 0;
  private ptrWas = false;

  // ── suckers: layout (s along the arm, segment, fraction) and this frame's position and visibility
  readonly suckN = new Uint8Array(ARMS);
  private readonly suckK = new Uint8Array(ARMS * SMAX);
  private readonly suckF = new Float32Array(ARMS * SMAX);
  readonly suckS = new Float32Array(ARMS * SMAX);
  readonly suckX = new Float32Array(ARMS * SMAX);
  readonly suckY = new Float32Array(ARMS * SMAX);
  readonly suckV = new Float32Array(ARMS * SMAX);
  readonly suckR = new Float32Array(ARMS * SMAX);

  // ── eyes
  readonly eyeX = new Float32Array(2);
  readonly eyeY = new Float32Array(2);
  readonly pupX = new Float32Array(2);
  readonly pupY = new Float32Array(2);
  /** Which way each eye's horn points (unit vector, screen space). */
  readonly hornX = new Float32Array(2);
  readonly hornY = new Float32Array(2);
  lid = 0;
  /** Heavy lids after a while with nothing to watch; gone the moment something moves. */
  drowse = 0;
  private bored = 0;
  /** Pupil width: wide when something is close and interesting, a slit when startled. */
  dilate = 0.5;
  private blinkT0 = -9;
  private nextBlink = 2.5;
  /** Papillae this frame, screen px. */
  readonly papX = new Float32Array(PAP_N);
  readonly papY = new Float32Array(PAP_N);

  private rs = 0;
  private t = 0;
  /** Phase of the curl wave running down the arms: quicker while the arms stream behind. */
  private wavePh = 0;

  constructor(readonly seed: number) {
    this.rs = (seed * 2654435761) | 0;
    // Left and right arms mirror each other's habits, so the resting pose reads as one animal.
    for (let a = 0; a < ARMS; a++) {
      const m = a & 3;
      const side = a < 4 ? 1 : -1;
      this.curlSign[a] = side * (hash(m, seed, 1) < 0.5 ? -1 : 1);
      this.phase[a] = hash(a, seed, 2) * TAU;
      this.rest[a] = side * (hash(m, seed, 3) < 0.5 ? -1 : 1) * (0.5 + 0.6 * hash(a, seed, 5));
      this.lenMul[a] = LENGTH[a] * (0.95 + hash(a, seed, 4) * 0.1);
    }
  }

  /** span: the arm span to aim for, px. cw/ch: the cell size (eyes and arm roots never get thinner than a few cells). */
  setSize(span: number, cw: number, ch: number) {
    const U = (this.U = span / 6.3);
    this.cw = cw;
    this.ch = ch;
    this.armLen = 3.5 * U;
    this.crownR = 0.34 * U;
    this.rRoot = Math.max(0.28 * U, 1.5 * cw);
    this.headA = 0.42 * U;
    this.headB = 0.52 * U;
    this.mantleA = 0.95 * U;
    this.mantleB = 0.7 * U;
    // the eye's dome: the size of its sprite (4x3 cells, or 3x2 on a phone's small cells)
    this.eyeW = cw >= 10 ? 4 : 3;
    this.eyeH = cw >= 10 ? 3 : 2;
    this.eyeR = Math.max(0.15 * U, (this.eyeW / 2) * cw);
    this.texel = Math.max(cw, 0.12 * U);
    this.mottle = 0.5 * U;
    for (let k = 0; k < J; k++) this.rad[k] = this.rRoot * thick(SJ[k]);
    const L = this.armLen;
    for (let k = 0; k < SEG; k++) this.kMax[k] = L / (2.5 * this.rRoot * thick(MID[k]) + 0.9 * cw);
    // suckers: a row from near the root to the tip, spaced by their size but never closer than a cell
    for (let a = 0; a < ARMS; a++) {
      const L = this.armLen * this.lenMul[a];
      let u = 0.07 * L;
      let n = 0;
      let k = 0;
      while (u < 0.975 * L && n < SMAX) {
        const s = u / L;
        while (k < SEG - 1 && SJ[k + 1] < s) k++;
        const o = a * SMAX + n;
        this.suckS[o] = s;
        this.suckK[o] = k;
        this.suckF[o] = (s - SJ[k]) / (SJ[k + 1] - SJ[k]);
        this.suckR[o] = this.rRoot * thick(s);
        n++;
        u += Math.max(this.suckR[o] < 0.45 * cw ? 1.7 * cw : 1.05 * cw, 1.35 * this.suckR[o]);
      }
      this.suckN[a] = n;
    }
  }

  place(x: number, y: number, ang: number) {
    this.x = x;
    this.y = y;
    this.vx = this.vy = 0;
    this.ang = ang;
    this.angV = 0;
    this.faceAng = ang;
    this.gazeX = this.attX = this.glX = x - Math.cos(ang) * 3 * this.U;
    this.gazeY = this.attY = this.glY = y - Math.sin(ang) * 3 * this.U;
    this.reachX = x;
    this.reachY = y;
    this.updateArms(1 / 60, 0, true, null, 0, 0);
    this.mantleCentre();
  }

  /**
   * The viewport changed size: keep everything where it was, proportionally. kU is how much the animal itself grew.
   * A dash in progress ends where it is (its plan was for the old screen); it glides to a stop and goes home.
   */
  rescale(kx: number, ky: number, kU: number) {
    this.x *= kx;
    this.y *= ky;
    this.vx *= kU;
    this.vy *= kU;
    this.jetV *= kU;
    this.jetTx *= kx;
    this.jetTy *= ky;
    this.restX *= kx;
    this.restY *= ky;
    this.attX *= kx;
    this.attY *= ky;
    this.gazeX *= kx;
    this.gazeY *= ky;
    this.glX *= kx;
    this.glY *= ky;
    this.cuX *= kx;
    this.cuY *= ky;
    this.reachX *= kx;
    this.reachY *= ky;
    this.inkX *= kx;
    this.inkY *= ky;
    if (this.jetT >= 0 && !this.landed) {
      this.jetT = this.jetLag + this.landAt();
      this.landed = true;
      this.restUntil = -1;
      this.vx = this.vy = 0;
    }
    // whatever the new shape of the screen, the body starts inside it
    {
      const W = this.W * kx;
      const H = this.H * ky;
      const m = this.crownR + 0.8 * this.U;
      if (W > 2 * m && H > 2 * m) {
        this.x = clamp(this.x, m, W - m);
        this.y = clamp(this.y, m, H - m);
      }
    }
    this.homeKey = NaN;
    // the arms keep their pose, only scaled with the animal (they ease around the new screen's text from here),
    // and the eyes go back on the head where it now is
    this.relayArms();
    this.updateEyes(0);
    this.mantleCentre();
  }

  /** Lay each arm out again along the angles it already has, from where the body now is. */
  private relayArms() {
    const fwd = this.ang + Math.PI;
    const spread = this.bundle;
    for (let a = 0; a < ARMS; a++) {
      const L = this.armLen * this.lenMul[a];
      const ring = fwd + ROOT[a] * (0.62 + 0.38 * spread);
      let x = this.x + Math.cos(ring) * this.crownR;
      let y = this.y + Math.sin(ring) * this.crownR;
      const o = a * J;
      const ot = a * SEG;
      this.px[o] = x;
      this.py[o] = y;
      for (let k = 0; k < SEG; k++) {
        const th = this.th[ot + k];
        const ds = SJ[k + 1] - SJ[k];
        x += Math.cos(th) * L * ds;
        y += Math.sin(th) * L * ds;
        this.px[o + k + 1] = x;
        this.py[o + k + 1] = y;
      }
    }
    this.placeSiphon();
  }

  /** The siphon opens on the left of the head/mantle junction. */
  private placeSiphon() {
    const U = this.U;
    const ux = Math.cos(this.ang);
    const uy = Math.sin(this.ang);
    this.sipX = this.x + ux * 0.42 * U + uy * 0.5 * U;
    this.sipY = this.y + uy * 0.42 * U - ux * 0.5 * U;
  }

  /**
   * The page scrolled: the water moved by dy. The animal slides with it, but never further than a soft limit that
   * keeps it in view (a hard fling lurches it toward the edge, then it swims back). Returns the shift applied.
   */
  shift(dy: number) {
    const H = this.H;
    const U = this.U;
    // the body's reach up and down the screen (mouth and mantle): the limit applies to whichever end leads
    const ma = this.ang + this.sway;
    const A = this.mantleA * this.breath;
    const B = 1.1 * this.mantleB * this.breath;
    const ey = Math.sqrt(A * A * Math.sin(ma) ** 2 + B * B * Math.cos(ma) ** 2);
    const top = Math.min(this.y - this.crownR - 0.3 * U, this.my - ey);
    const bot = Math.max(this.y + this.crownR + 0.3 * U, this.my + ey);
    let ny = this.y;
    if (dy < 0) {
      const m = Math.min(this.y - 0.14 * H, top - 0.02 * H);
      if (m > 0) ny = this.y - m * (1 - Math.exp(dy / m));
    } else if (dy > 0) {
      const m = Math.min(0.86 * H - this.y, 0.98 * H - bot);
      if (m > 0) ny = this.y + m * (1 - Math.exp(-dy / m));
    }
    if (dy !== 0) {
      this.scrollDir = dy < 0 ? 1 : -1;
      this.scrollT = this.t;
      // the water rushing past is felt (arms stream, it hurries) even when the body can't be carried further
      this.scrollAcc += dy;
    }
    dy = ny - this.y;
    // ...and never onto the headline: a scroll that would carry the body into it stops short of it
    const c = this.calm;
    if (c && dy !== 0 && calmNorm(this.x, this.y, c, 1.1 * this.U) >= 1) {
      for (let k = 0; k < 8 && calmNorm(this.x, this.y + dy, c, 1.1 * this.U) < 1; k++) dy *= 0.6;
      if (calmNorm(this.x, this.y + dy, c, 1.1 * this.U) < 1) dy = 0;
    }
    if (dy === 0) return 0;
    this.y += dy;
    this.my += dy;
    this.restY += dy;
    this.jetTy += dy;
    this.cuY += dy;
    this.glY += dy;
    this.reachY += dy;
    this.sipY += dy;
    for (let i = 0; i < this.py.length; i++) this.py[i] += dy;
    for (let e = 0; e < 2; e++) this.eyeY[e] += dy;
    return dy;
  }

  /** A click away from the body: turn and look at it (a tap on a phone is held a little longer). */
  lookAt(px: number, py: number, t: number) {
    this.cuX = px;
    this.cuY = py;
    this.curiousUntil = t + (this.touch ? 3.6 : 2.4);
    if (t - this.blinkT0 > 1) this.nextBlink = Math.min(this.nextBlink, t + 0.05);
  }

  /** A touch on the outer part of an arm: that arm snatches back and blanches; the animal looks round at it. */
  touchArm(a: number, px: number, py: number, t: number) {
    this.recoil[a] = 1;
    this.armPale[a] = 1;
    this.flinch = Math.max(this.flinch, 0.35);
    this.pale = Math.max(this.pale, 0.08);
    this.cuX = px;
    this.cuY = py;
    this.curiousUntil = t + (this.touch ? 3 : 2);
    // a reaching arm that's touched lets go for a moment
    if (this.sel[a]) {
      this.sel[a] = 0;
      this.selAge[a] = -0.6;
    }
    if (t - this.blinkT0 > 0.6) this.nextBlink = Math.min(this.nextBlink, t + 0.03);
  }

  /** Is (px, py) on or near the body: the head, the arm crown out to 40% of the arms, or the mantle? */
  hits(px: number, py: number) {
    const r = this.crownR + 0.4 * this.armLen;
    if ((px - this.x) ** 2 + (py - this.y) ** 2 < r * r) return true;
    const ma = this.ang + this.sway;
    const ux = Math.cos(ma);
    const uy = Math.sin(ma);
    const dx = px - this.mx;
    const dy = py - this.my;
    const a = ((dx * ux + dy * uy) / (this.mantleA * 1.25)) ** 2;
    const b = ((-dx * uy + dy * ux) / (this.mantleB * 1.35)) ** 2;
    return a + b < 1;
  }

  /** Seconds after the thrust starts that a dash (or a hop) has carried it to its landing. */
  private landAt() {
    return this.jetHop ? 0.8 : 1.15;
  }

  /** How much the startle flash still narrows the pupil to a line (only the first instant of a fright). */
  get fright() {
    return 1 - smoothstep(0.18, 0.34, this.t - this.lastStartle);
  }

  step(dt: number, t: number, ptr: Pointer, calm: CalmZone | null, W: number, H: number) {
    const U = this.U;
    this.t = t;
    this.W = W;
    this.H = H;
    this.calm = calm;
    this.navFor(W, H);
    this.pale *= Math.exp(-dt / 0.9);
    this.flinch *= Math.exp(-dt / 0.45);
    this.pokes *= Math.exp(-dt / 6);
    {
      const kr = Math.exp(-dt / 0.55);
      const kp = Math.exp(-dt / 0.6);
      for (let a = 0; a < ARMS; a++) {
        this.recoil[a] *= kr;
        this.armPale[a] *= kp;
      }
    }
    if (ptr.active) this.ptrEver = true;

    // ── scrolling: how fast the water is moving past
    {
      const sv = this.scrollAcc / dt;
      this.scrollAcc = 0;
      const k = 1 - Math.exp(-dt * (Math.abs(sv) > Math.abs(this.scrollV) ? 8 : 2.5));
      this.scrollV += (sv - this.scrollV) * k;
    }
    const hurry = smoothstep(0.3 * U, 3 * U, Math.abs(this.scrollV));

    // ── jet clock: a big turn on the spot first, then gather, thrust (ink), glide, land, fan open
    let thrust = 0;
    let bundleT = 1;
    this.inkRate = 0;
    if (this.jetT >= 0) {
      const j = (this.jetT += dt);
      const k = j - this.jetLag;
      const land = this.landAt();
      if (k < 0) {
        // turning on the spot: arms drawn in, ready to go
        bundleT = this.jetHop ? 0.8 : 0.62;
      } else {
        thrust = smoothstep(0.07, 0.15, k) * (1 - smoothstep(0.32, 0.5, k)) * (this.jetHop ? 0.45 : 1);
        bundleT = k < land ? (this.jetHop ? 0.8 : 0.5) : 1;
        if (this.jetInk && k > 0.05 && k < 0.26) this.inkRate = 1.25 - smoothstep(0.05, 0.26, k);
      }
      this.lookBack = smoothstep(land + 0.3, land + 1.4, k);
      if (k > land && !this.landed) {
        // landed: rest there a moment (longer while its ink is still thick in the water), then go home
        this.landed = true;
        this.faceAng = this.ang;
        this.restX = this.jetTx;
        this.restY = this.jetTy;
        this.restUntil = t + (this.jetHop ? 0.9 : 1.3) + this.rnd() * 0.6;
      }
      if (k > land + 1.65) {
        this.jetT = -1;
        this.lookBack = 1;
        this.faceAng = this.ang;
      }
    }
    const jetting = this.jetT >= 0;
    const flying = jetting && !this.landed;
    // stay put while the cloud it left is still thick, so it doesn't swim straight back into it
    if (this.restUntil > t && this.restUntil - t < 0.1 && this.inkV > 0.15 && t - this.lastInk < 6.5) this.restUntil = t + 0.1;
    {
      const w = 6.5;
      this.bundleV += ((bundleT - this.bundle) * w * w - this.bundleV * 2 * w) * dt;
      this.bundle += this.bundleV * dt;
    }

    // ── attention: a fresh click point, else the cursor, else whatever catches its eye
    let att = false;
    if (t < this.curiousUntil) {
      this.attX = this.cuX;
      this.attY = this.cuY;
      att = true;
    } else if (ptr.active) {
      this.attX = ptr.x;
      this.attY = ptr.y;
      att = true;
    } else {
      if (t > this.nextGlance) this.glance(t, W, H, calm);
      this.attX = this.glX;
      this.attY = this.glY;
    }
    {
      const ww = att ? 1 : 0.6;
      this.watch += (ww - this.watch) * (1 - Math.exp(-dt * (ww > this.watch ? 3 : 0.7)));
    }

    // ── the cursor as something to touch
    if (ptr.active) {
      if (!this.ptrWas) {
        this.reachX = ptr.x;
        this.reachY = ptr.y;
      }
      const k = 1 - Math.exp(-dt * 8);
      this.reachX += (ptr.x - this.reachX) * k;
      this.reachY += (ptr.y - this.reachY) * k;
      // never into the headline: over it, an arm reaches to its edge instead (the norm scales with distance, so
      // dividing by it lands on the boundary)
      if (calm) {
        const e = calmNorm(this.reachX, this.reachY, calm, 0.7 * U);
        if (e < 1 && e > 1e-3) {
          this.reachX = calm.cx + (this.reachX - calm.cx) / e;
          this.reachY = calm.cy + (this.reachY - calm.cy) / e;
        }
      }
    }
    this.ptrWas = ptr.active;

    // ── where to be: home, a little wander, leaning toward whatever it's watching
    this.updateHome(W, H, calm);
    let gx = this.homeX + 0.3 * U * noise2(t * 0.045, 1.3, this.seed);
    let gy = this.homeY + 0.24 * U * noise2(t * 0.045, 7.9, this.seed);
    const resting = this.restUntil > t;
    if (resting) {
      gx = this.restX;
      gy = this.restY;
    } else if (this.watch > 0.01) {
      const ldx = this.attX - gx;
      const ldy = this.attY - gy;
      const ll = Math.sqrt(ldx * ldx + ldy * ldy) || 1;
      const lean = this.watch * 0.4 * U * smoothstep(0.5 * U, 3 * U, ll);
      gx += (ldx / ll) * lean;
      gy += (ldy / ll) * lean;
    }
    if (!flying) {
      const dx = gx - this.x;
      const dy = gy - this.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const far = smoothstep(0.8 * U, 2.6 * U, d);
      // settling after a dash glides there; going home it crawls, unhurried, still facing what it watches; only a
      // scroll that left it behind makes it swim to catch up
      const vmax = (0.3 + (resting ? 0.7 : 0) + 0.5 * far + 2.6 * hurry) * U;
      const v = vmax * smoothstep(0, 1.1 * U, d);
      const tvx = d > 1e-3 ? (dx / d) * v : 0;
      const tvy = d > 1e-3 ? (dy / d) * v : 0;
      // ease toward the wanted velocity; brake harder than it accelerates, so arriving doesn't overshoot
      const braking = tvx * tvx + tvy * tvy < this.vx * this.vx + this.vy * this.vy;
      const steer = jetting ? smoothstep(0, 0.4, this.jetT - this.jetLag - this.landAt()) : 1;
      const kc = steer * Math.min(1, (braking ? 3.4 : 1.4 + 2.5 * hurry) * dt);
      this.vx += (tvx - this.vx) * kc;
      this.vy += (tvy - this.vy) * kc;
    } else if (this.jetT - this.jetLag < 0.07) {
      // turning on the spot, gathering: hold still
      const damp = Math.exp(-dt * 7);
      this.vx *= damp;
      this.vy *= damp;
    } else {
      // the thrust, then a long glide braking into the landing. Steered onto the planned spot, so it lands where it
      // meant to: never past an edge or onto the headline it was kept from.
      const k = this.jetT - this.jetLag;
      const dx = this.jetTx - this.x;
      const dy = this.jetTy - this.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const v = Math.min(this.jetV * smoothstep(0.07, 0.16, k), d / 0.3);
      const tvx = d > 1e-3 ? (dx / d) * v : 0;
      const tvy = d > 1e-3 ? (dy / d) * v : 0;
      const kk = 1 - Math.exp(-dt * 20);
      this.vx += (tvx - this.vx) * kk;
      this.vy += (tvy - this.vy) * kk;
    }

    // ── keep the big body off the headline and on screen (a dash keeps to its own plan, mantle tip on screen)
    this.mantleCentre();
    if (!flying) {
      if (calm) {
        this.avoid(this.x, this.y, calm, 0.9 * U, dt);
        this.avoid(this.mx, this.my, calm, 0.8 * U, dt);
      }
      this.wall(this.x, this.y, W, H, 0.9 * U, dt);
      // the mantle by its extent along each axis, so a mantle pointing at an edge keeps clear of it too
      const ma = this.ang + this.sway;
      const A = this.mantleA * this.breath;
      const B = 1.1 * this.mantleB * this.breath;
      const ex = Math.sqrt(A * A * Math.cos(ma) ** 2 + B * B * Math.sin(ma) ** 2);
      const ey = Math.sqrt(A * A * Math.sin(ma) ** 2 + B * B * Math.cos(ma) ** 2);
      this.wallXY(this.mx, this.my, W, H, ex + 0.1 * U, ey + 0.1 * U, dt);
    } else {
      const tip = 0.36 * U + 2 * this.mantleA * this.breath;
      this.wall(this.x + Math.cos(this.ang) * tip, this.y + Math.sin(this.ang) * tip, W, H, 0.25 * U, dt);
    }
    this.x += this.vx * dt;
    this.y += this.vy * dt;

    // ── heading: mantle-first when jetting or swimming to catch up, else face what it's watching
    const speed = Math.sqrt(this.vx * this.vx + this.vy * this.vy);
    this.swim = jetting ? 0 : smoothstep(0.9 * U, 2 * U, speed) * smoothstep(0.15, 0.45, hurry);
    let err = 0;
    let w = 0;
    let rate = 2.6;
    if (jetting && this.jetT - this.jetLag < this.landAt()) {
      // the planned heading, turning the way round that was chosen (unwrapped)
      err = this.jetAng - this.ang;
      w = 7;
      rate = this.jetT < this.jetLag ? 6.5 : 5;
    } else if (this.swim > 0.12) {
      err = wrapAngle(Math.atan2(this.vy, this.vx) - this.ang);
      w = 2.8 * this.swim;
      rate = 3.2;
    } else {
      // face what it's watching, decisively: within a dead zone only the eyes follow; past it, one turn to face it
      // again, then hold. When it's right on top of the head (or there's nothing), face across the page.
      const c = calm;
      const cx = c ? c.cx : W * 0.5;
      const cy = c ? c.cy : H * 0.62;
      const idle = Math.atan2(this.y - cy, this.x - cx) + 0.45 * noise2(t * 0.03, 3.3, this.seed);
      const fx = this.x - this.attX;
      const fy = this.y - this.attY;
      const fd = Math.sqrt(fx * fx + fy * fy) || 1;
      const prox = this.watch * smoothstep(0.6 * U, 1.6 * U, fd);
      const look = Math.atan2(prox * (fy / fd) + (1 - prox) * Math.sin(idle), prox * (fx / fd) + (1 - prox) * Math.cos(idle));
      // how fast what it watches is circling it (rad/s), to lead a turn so it can hold longer afterwards
      {
        const da = wrapAngle(look - this.lookPrev);
        this.lookPrev = look;
        this.lookW += (clamp(da / dt, -6, 6) - this.lookW) * (1 - Math.exp(-dt * 4));
      }
      // just after a dash it holds the heading it landed with a moment, then looks round once
      if (this.lookBack > 0.5) {
        const dev = wrapAngle(look - this.faceAng);
        const adev = dev < 0 ? -dev : dev;
        const fast = Math.abs(this.lookW);
        this.stillFor = fast < 0.2 ? this.stillFor + dt : 0;
        // the hold counts once a turn has come to rest
        if (this.angV < 0.3 && this.angV > -0.3) this.holdFor += dt;
        // something flitting round it is followed with the eyes; the body turns once it settles, or gets well round
        // behind. After a turn it holds a moment before the next.
        const lim = this.holdFor < 0.75 ? 2.4 : DEAD + 0.9 * smoothstep(0.6, 1.6, fast);
        if (adev > lim) {
          // past the dead zone for a moment: one decisive turn to face it, a little ahead if it's moving round
          this.outFor += dt;
          if (this.outFor > 0.12) {
            this.faceAng = look + clamp(this.lookW * 0.45, -0.5, 0.5);
            this.outFor = 0;
            this.holdFor = 0;
          }
        } else {
          this.outFor = 0;
          // watched for a while and it's keeping still: turn the rest of the way to face it, unhurried
          if (adev > 0.3 && this.stillFor > 1.2 && this.holdFor > 0.75) {
            this.faceAng = look;
            this.holdFor = 0;
          } else if (adev < 0.3) this.faceAng += dev * (1 - Math.exp(-dt * 0.3));
        }
      }
      let want = this.faceAng;
      // never lay the mantle across the headline or swing it off the screen: turn the shortest way clear
      for (let k = 0; k < 13; k++) {
        const a = want + (k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.26);
        if (!this.mantleClear(a, W, H, c)) continue;
        want = a;
        break;
      }
      err = wrapAngle(want - this.ang);
      // a big turn whose short way round would sweep the mantle off the screen or over the headline goes round the
      // other side if that's clear (decided once per turn, so it doesn't dither)
      if (err > 1.2 || err < -1.2) {
        if (this.sweep === 0) {
          const alt = err - (err > 0 ? TAU : -TAU);
          let bad = 0;
          let badAlt = 0;
          for (let q = 1; q <= 4; q++) {
            if (!this.mantleClear(this.ang + (err * q) / 5, W, H, c)) bad++;
            if (!this.mantleClear(this.ang + (alt * q) / 5, W, H, c)) badAlt++;
          }
          this.sweep = bad > 0 && badAlt < bad ? (alt > 0 ? 1 : -1) : err > 0 ? 1 : -1;
        }
        if ((this.sweep > 0) !== (err > 0)) err -= err > 0 ? TAU : -TAU;
      } else this.sweep = 0;
      w = (1.2 + 3.8 * prox) * (0.3 + 0.7 * this.lookBack);
      // small turns unhurried, big ones brisk (and then it holds)
      rate = 1.4 + 1.4 * smoothstep(0.9, 2.2, Math.abs(err));
    }
    if (w > 0) {
      this.angV += (err * w * w - this.angV * 2 * w) * dt;
    } else {
      this.angV *= Math.exp(-dt * 3);
    }
    this.angV = clamp(this.angV, -rate, rate);
    this.ang += this.angV * dt;
    // it turns about its middle (between mouth and mantle), not about the mouth: the arms swing one way as the
    // mantle swings the other, so a turn reads as the whole animal wheeling round
    if (!flying) {
      const piv = 0.55 * U * this.angV * dt;
      this.x += Math.sin(this.ang) * piv;
      this.y -= Math.cos(this.ang) * piv;
    }

    // ── gait, mantle sway, breathing
    const walk = jetting ? 0 : smoothstep(0.05 * U, 0.25 * U, speed) * (1 - this.swim);
    this.gait += dt * ((speed / (0.9 * U)) * TAU * walk + 0.22);
    const swayT = -this.angV * 0.14 + 0.07 * Math.sin(this.gait) * walk;
    this.swayV += ((swayT - this.sway) * 16 - this.swayV * 6) * dt;
    this.sway += this.swayV * dt;
    let squeeze = 0;
    if (jetting && this.jetT >= this.jetLag) {
      const j = this.jetT - this.jetLag;
      squeeze = (0.08 * smoothstep(0, 0.07, j) * (1 - smoothstep(0.07, 0.15, j)) - 0.12 * thrust) * (this.jetHop ? 0.5 : 1);
    }
    const pulse = this.swim * 0.05 * Math.sin(t * 7);
    this.breath = 1 + 0.035 * Math.sin((t * TAU) / 4.8 + this.seed) + squeeze + pulse;

    // ── passing clouds, now and then: never while fleeing or for a while after a fright
    if (t > this.nextCloud) {
      if (!jetting && this.pale < 0.1 && t - this.lastStartle > 8) this.cloudT0 = t;
      this.nextCloud = t + 14 + this.rnd() * 12;
    }

    // ── gaze: what it's watching (or glancing at); mid-dash, back the way it came
    let lx: number;
    let ly: number;
    if (this.watch > 0.05 && !flying) {
      lx = this.attX;
      ly = this.attY;
    } else {
      const f = this.ang + Math.PI + 0.8 * noise2(t * 0.11, this.seed, 5);
      lx = this.x + Math.cos(f) * 3 * U;
      ly = this.y + Math.sin(f) * 3 * U;
    }
    const kl = 1 - Math.exp(-dt * 10);
    this.gazeX += (lx - this.gazeX) * kl;
    this.gazeY += (ly - this.gazeY) * kl;

    // ── lids and pupils. Heavy lids only after a long while with nothing at all to watch, on a device whose pointer
    // has been and gone; a phone (no hover) is never left to doze, it glances about instead.
    this.bored = att || this.touch || !this.ptrEver ? 0 : this.bored + dt;
    const dz = this.bored > 25 ? 0.3 : 0;
    this.drowse += (dz - this.drowse) * (1 - Math.exp(-dt * (dz > this.drowse ? 0.35 : 9)));
    {
      const ad = Math.hypot(this.attX - this.x, this.attY - this.y);
      const want = att ? 0.5 + 0.45 * (1 - smoothstep(1 * U, 3.5 * U, ad)) : 0.45;
      this.dilate += (want * (1 - 0.6 * this.pale) - this.dilate) * (1 - Math.exp(-dt * (this.pale > 0.3 ? 14 : 6)));
    }
    if (t > this.nextBlink) {
      this.blinkT0 = t;
      this.nextBlink = t + (this.rnd() < 0.18 ? 0.32 : 2.8 + this.rnd() * 4.5);
    }

    this.chooseReach(dt, ptr, jetting);
    this.updateArms(dt, t, false, calm, W, H);
    this.updateEyes(dt);
  }

  /**
   * A poke on the body. Mid-dash: a flash and a flinch, nothing more. Just after a dash: a flinch and a small hop
   * (no ink, never a second long dash). Otherwise: flash pale, squirt ink from the siphon and jet away mantle-first
   * to a landing it picks first (see plan()), making a big turn on the spot before the thrust if it must.
   */
  startle(px: number, py: number, t: number, W: number, H: number, calm: CalmZone | null) {
    this.pokes += 1;
    this.pale = Math.max(this.pale, 0.62);
    this.flinch = 1;
    if (t - this.blinkT0 > 0.5) this.blinkT0 = t;
    if (this.jetT >= 0 && !this.landed) return;
    if (this.jetT >= 0 || t - this.lastStartle < 2.5) {
      this.hop(px, py, W, H, calm);
      return;
    }
    if (!this.plan(px, py, W, H, calm, DASH_D, 24, false) && !this.plan(px, py, W, H, calm, HOP_D, 24, true)) {
      // nowhere safe to go: flash and ink where it is
      this.jetTx = this.x;
      this.jetTy = this.y;
      this.jetAng = this.ang;
      this.jetX = Math.cos(this.ang);
      this.jetY = Math.sin(this.ang);
      this.jetV = 0;
      this.jetLag = 0;
    }
    const ink = t - this.lastInk > 4;
    if (ink) this.lastInk = t;
    this.jetInk = ink;
    this.jetHop = false;
    this.jetT = 0;
    this.landed = false;
    this.lastStartle = t;
    this.pale = 1;
    this.lookBack = 0;
    this.restUntil = -1;
    this.cloudT0 = -99;
    this.curiousUntil = -1;
    this.blinkT0 = t;
    this.nextBlink = t + 3 + this.rnd() * 2;
    this.sel.fill(0);
    this.nReach = 0;
  }

  /** A short hop away from a poke, turning a little, never toward an edge; no ink. */
  private hop(px: number, py: number, W: number, H: number, calm: CalmZone | null) {
    if (!this.plan(px, py, W, H, calm, HOP_D, 9, true)) return;
    this.jetInk = false;
    this.jetHop = true;
    this.jetT = 0;
    this.landed = false;
    this.lookBack = 0.2;
    this.restUntil = -1;
    this.curiousUntil = -1;
    this.sel.fill(0);
    this.nReach = 0;
  }

  /**
   * Choose where to go. Of headings (all round, or within a small turn for a hop) and a few distances, keep only the
   * landings that put the mantle (tip and flanks) and the head on screen, clear of the headline and the corner links;
   * score the rest: away from the poke, a good distance, a small turn, toward home (more after pokes in a row), clear
   * of its own ink, the arms' reach on screen. A hop must not end nearer an edge than it starts (unless it's well
   * clear anyway). Sets the jet's landing, heading, speed and pivot time; false if nothing fits.
   */
  private plan(px: number, py: number, W: number, H: number, calm: CalmZone | null, dists: readonly number[], n: number, keepEdge: boolean) {
    const U = this.U;
    const ML = 2 * this.mantleA;
    const m = this.ang;
    const foot = this.crownR + 0.5 * this.armLen;
    const nav = navBand(W, H);
    let away = Math.atan2(this.y - py, this.x - px);
    if (Math.hypot(this.y - py, this.x - px) < 0.3 * U) away = m;
    const room0 = this.edgeRoom(this.x, this.y, m, W, H);
    const homeW = 0.05 + 0.12 * clamp(this.pokes - 1, 0, 3);
    const offC = smoothstep(0.3 * U, 1.4 * U, Math.hypot(px - this.x, py - this.y));
    let best = -1e9;
    let bTurn = 0;
    let bD = 0;
    for (let j = 0; j <= n; j++) {
      // the last candidate is straight away from the poke
      const turn = j === n ? wrapAngle(away - m) : n <= 9 ? (j - (n - 1) / 2) * 0.15 : wrapAngle((j * TAU) / n);
      if (n <= 9 && (turn > 0.62 || turn < -0.62)) continue;
      const a = m + turn;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const at = turn < 0 ? -turn : turn;
      for (let q = 0; q < dists.length; q++) {
        const D = dists[q] * ML;
        const qx = this.x + ca * D;
        const qy = this.y + sa * D;
        if (!this.fits(qx, qy, ca, sa, W, H, calm, nav)) continue;
        let room = 0;
        if (keepEdge) {
          room = this.edgeRoom(qx, qy, a, W, H);
          if (room < room0 - 0.05 * U && room < 1.6 * U) continue;
        }
        // go a good way, into open water, away from the poke (if it was off-centre: a poke on the head says nothing
        // about which way is away), turning no more than it must
        let s = (0.6 * D) / U + 0.9 * offC * Math.cos(a - away) + 0.15 * Math.min(5, Math.hypot(qx - px, qy - py) / U);
        s -= 0.3 * at + 1.2 * Math.max(0, at - 1.5);
        // never back toward whatever it was watching (that's where the poke came from)
        s -= 1.1 * this.watch * Math.max(0, Math.cos(a - this.faceAng - Math.PI));
        // keep the mantle tip a little clear of the top edge and its links
        s -= Math.max(0, U - (this.y + sa * D + sa * (0.36 * U + 2 * this.mantleA))) / U;
        s += 0.25 * Math.min(2, this.openRoom(qx, qy, ca, sa, W, H) / U);
        // the arms' usual reach round the landing: on screen, off the headline and the links, as far as it can be
        const over = Math.max(0, foot - qx) + Math.max(0, qx + foot - W) + Math.max(0, 0.85 * foot - qy) + Math.max(0, qy + foot - H);
        s -= (over / U) * 0.6;
        if (calm) {
          // the arms' reach must frame the headline, never lie across it
          if (calmNorm(qx, qy, calm, 0.75 * foot) < 1.02) continue;
          const e = calmNorm(qx, qy, calm, foot);
          if (e < 1.12) s -= (1.12 - e) * 8;
        }
        if (qy - foot < nav.y && qx + foot > nav.x) s -= 0.5 * Math.min(1, (nav.y - qy + foot) / U);
        s -= (homeW * Math.hypot(qx - this.homeX, qy - this.homeY)) / U;
        if (this.inkV > 0.08) {
          const di = Math.hypot(qx - this.inkX, qy - this.inkY) / U;
          if (di < 2.5) s -= (2.5 - di) * Math.min(1, this.inkV) * 0.8;
        }
        if (keepEdge) s += (0.3 * Math.min(room - room0, U)) / U;
        if (s > best) {
          best = s;
          bTurn = turn;
          bD = D;
        }
      }
    }
    if (best <= -1e9) return false;
    // a big turn goes round whichever side keeps the mantle on screen (and off the headline) half way through
    let turn = bTurn;
    if (turn > 2.2 || turn < -2.2) {
      const alt = turn - (turn > 0 ? TAU : -TAU);
      if (this.tipRoom(m + alt / 2, W, H, calm) > this.tipRoom(m + turn / 2, W, H, calm)) turn = alt;
    }
    const at = turn < 0 ? -turn : turn;
    this.jetAng = m + turn;
    this.jetX = Math.cos(this.jetAng);
    this.jetY = Math.sin(this.jetAng);
    this.jetTx = this.x + this.jetX * bD;
    this.jetTy = this.y + this.jetY * bD;
    this.jetV = Math.max(bD, 0.2 * U) / 0.3;
    this.jetLag = at > 1.75 ? clamp((at - 1.2) / 5.5, 0.1, 0.38) : 0;
    return true;
  }

  /** Would a landing at (qx, qy), mantle along (ca, sa), keep the mantle and head on screen and off the text? */
  private fits(qx: number, qy: number, ca: number, sa: number, W: number, H: number, calm: CalmZone | null, nav: { x: number; y: number }) {
    const U = this.U;
    const inset = Math.max(0.35 * U, 0.045 * Math.min(W, H), 24);
    const tip = 0.36 * U + 2 * this.mantleA;
    const mid = 0.36 * U + 0.94 * this.mantleA;
    const half = 0.8 * this.mantleB;
    const head = this.crownR + 0.7 * U;
    const tx = qx + ca * tip;
    const ty = qy + sa * tip;
    const cx = qx + ca * mid;
    const cy = qy + sa * mid;
    const ax = cx - sa * half;
    const ay = cy + ca * half;
    const bx = cx + sa * half;
    const by = cy - ca * half;
    const x0 = inset;
    const x1 = W - inset;
    const y0 = inset;
    const y1 = H - inset;
    if (tx < x0 || tx > x1 || ty < y0 || ty > y1) return false;
    if (ax < x0 || ax > x1 || ay < y0 || ay > y1) return false;
    if (bx < x0 || bx > x1 || by < y0 || by > y1) return false;
    if (qx < head || qx > W - head || qy < head || qy > H - head) return false;
    if (calm) {
      if (calmNorm(qx, qy, calm, 1.1 * U) < 1.02) return false;
      if (calmNorm(cx, cy, calm, half) < 1.02) return false;
      if (calmNorm(tx, ty, calm, 0.45 * U) <= 1.1) return false;
    }
    const ny = nav.y + 0.25 * U;
    if ((tx > nav.x && ty < ny) || (ax > nav.x && ay < ny) || (bx > nav.x && by < ny)) return false;
    if (qx + 0.5 * U > nav.x && qy - head < nav.y) return false;
    return true;
  }

  /** How near the nearest screen edge the mantle tip and mouth would be, heading a from (qx, qy). */
  private edgeRoom(qx: number, qy: number, a: number, W: number, H: number) {
    const tip = 0.36 * this.U + 2 * this.mantleA;
    const tx = qx + Math.cos(a) * tip;
    const ty = qy + Math.sin(a) * tip;
    return Math.min(tx, W - tx, ty, H - ty, qx, W - qx, qy, H - qy);
  }

  /** How far the landed body (mouth, mantle tip and flanks) would be from the nearest screen edge. */
  private openRoom(qx: number, qy: number, ca: number, sa: number, W: number, H: number) {
    const U = this.U;
    const tip = 0.36 * U + 2 * this.mantleA;
    const mid = 0.36 * U + 0.94 * this.mantleA;
    const half = 0.8 * this.mantleB;
    const tx = qx + ca * tip;
    const ty = qy + sa * tip;
    const cx = qx + ca * mid;
    const cy = qy + sa * mid;
    let r = Math.min(tx, W - tx, ty, H - ty, qx, W - qx, qy, H - qy);
    for (let k = -1; k <= 1; k += 2) {
      const fx = cx - sa * half * k;
      const fy = cy + ca * half * k;
      r = Math.min(r, fx, W - fx, fy, H - fy);
    }
    return r;
  }

  /** Room round the mantle tip if it pointed along a from where it is now (negative over the headline). */
  private tipRoom(a: number, W: number, H: number, calm: CalmZone | null) {
    const tip = 0.36 * this.U + 2 * this.mantleA;
    const tx = this.x + Math.cos(a) * tip;
    const ty = this.y + Math.sin(a) * tip;
    if (calm && calmNorm(tx, ty, calm, 0.2 * this.U) < 1) return -1e3;
    return Math.min(tx, W - tx, ty, H - ty);
  }

  private navFor(W: number, H: number) {
    const key = W * 4099 + H;
    if (key === this.navKey) return;
    this.navKey = key;
    const b = navBand(W, H);
    this.navX = b.x;
    this.navY = b.y;
  }

  /** Would the mantle, pointing along a from where the mouth is now, be on screen and off the headline? */
  private mantleClear(a: number, W: number, H: number, calm: CalmZone | null) {
    const U = this.U;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tip = 0.36 * U + 2 * this.mantleA;
    const mid = 0.36 * U + 0.94 * this.mantleA;
    const tx = this.x + ca * tip;
    const ty = this.y + sa * tip;
    const cx = this.x + ca * mid;
    const cy = this.y + sa * mid;
    // its half-extents on screen, an ellipse of mantleA by (a little over) mantleB along a
    const A = this.mantleA;
    const B = 1.1 * this.mantleB;
    const hx = Math.sqrt(A * A * ca * ca + B * B * sa * sa) + 0.06 * U;
    const hy = Math.sqrt(A * A * sa * sa + B * B * ca * ca) + 0.06 * U;
    if (cx - hx < 0 || cx + hx > W || cy - hy < 0 || cy + hy > H) return false;
    if (calm && calmNorm(tx, ty, calm, 0.45 * U) <= 1.08) return false;
    // nor up into the corner links
    this.navFor(W, H);
    if ((tx > this.navX && ty < this.navY + 0.2 * U) || (cx + hx > this.navX && cy - hy < this.navY)) return false;
    return true;
  }

  /** Something to glance at, with nothing else to watch: the headline, open water, a mote, the way the page moves. */
  private glance(t: number, W: number, H: number, calm: CalmZone | null) {
    const U = this.U;
    this.nextGlance = t + 2 + this.rnd() * 2;
    this.glMote = false;
    const r = this.rnd();
    if (t - this.scrollT < 1.5 && r < 0.6) {
      this.glX = this.x + (this.rnd() - 0.5) * 2 * U;
      this.glY = this.y + this.scrollDir * 4 * U;
    } else if (calm && r < 0.3) {
      this.glX = calm.cx + (this.rnd() - 0.5) * 1.4 * calm.rx;
      this.glY = calm.cy - calm.ry * (0.2 + 0.6 * this.rnd());
    } else if (r < 0.58) {
      this.glMote = true;
      this.glN++;
    } else {
      const a = this.ang + Math.PI + (this.rnd() - 0.5) * 4.4;
      const d = (2.5 + 2.5 * this.rnd()) * U;
      this.glX = clamp(this.x + Math.cos(a) * d, 0.05 * W, 0.95 * W);
      this.glY = clamp(this.y + Math.sin(a) * d, 0.05 * H, 0.95 * H);
    }
  }

  /** Per-frame skin-wave values, sucker visibility and positions, papillae. */
  prepare(t: number) {
    const tau = t - this.cloudT0;
    if (tau < 0 || tau > 3.8) this.cloudEnv = 0;
    else {
      this.cloudEnv = smoothstep(0, 0.4, tau) * (1 - smoothstep(3, 3.8, tau));
      this.cloudFront = (tau * 1.25 - 0.4) * this.U;
    }
    const b = t - this.blinkT0;
    const blink = b < 0 || b > 0.26 ? 0 : b < 0.08 ? smoothstep(0, 0.08, b) : b < 0.13 ? 1 : 1 - smoothstep(0.13, 0.26, b);
    this.lid = blink > this.drowse ? blink : this.drowse;

    // suckers: a faint row along the inner edge of every arm (the side its tip curls toward). Where the arm curls it
    // twists to show its underside, so the row slides to the inside of the curl, brightens and grows; an arm holding
    // something shows them all.
    for (let a = 0; a < ARMS; a++) {
      const o = a * J;
      const ot = a * SEG;
      const rw = this.reachW[a];
      const home = this.curlSign[a];
      for (let j = 0; j < this.suckN[a]; j++) {
        const q = a * SMAX + j;
        const k = this.suckK[q];
        const f = this.suckF[q];
        const kp = k > 0 ? k - 1 : 0;
        const kn = k < SEG - 1 ? k + 1 : SEG - 1;
        const c = wrapAngle(this.th[ot + kn] - this.th[ot + kp]) / (MID[kn] - MID[kp]);
        const s = this.suckS[q];
        const ac = c < 0 ? -c : c;
        let v = smoothstep(2.2, 8, ac);
        const hold = rw * smoothstep(0.15, 0.5, s);
        if (hold > v) v = hold;
        const x = this.px[o + k] + (this.px[o + k + 1] - this.px[o + k]) * f;
        const y = this.py[o + k] + (this.py[o + k + 1] - this.py[o + k]) * f;
        const th = this.th[ot + k];
        // which edge: home side on straight stretches, the inside of a curl as it tightens
        const w = smoothstep(0.8, 3.5, ac);
        const side = home * (1 - w) + (c >= 0 ? 1 : -1) * w;
        const off = side * this.suckR[q] * 0.62;
        this.suckX[q] = x - Math.sin(th) * off;
        this.suckY[q] = y + Math.cos(th) * off;
        this.suckV[q] = v;
      }
    }

    // papillae ride on the mantle
    const ma = this.ang + this.sway;
    const ux = Math.cos(ma);
    const uy = Math.sin(ma);
    const A = this.mantleA * this.breath;
    const B = this.mantleB * this.breath;
    for (let p = 0; p < PAP_N; p++) {
      const u = PAP_U[p];
      const v = PAP_V[p] * (1 + 0.16 * u);
      this.papX[p] = this.mx + ux * u * A - uy * v * B;
      this.papY[p] = this.my + uy * u * A + ux * v * B;
    }
  }

  /** Darkness of the passing-clouds display at a radial body coordinate (px from the head). */
  cloud(rho: number) {
    if (this.cloudEnv <= 0) return 0;
    const w = 0.3 * this.U;
    const gap = 0.9 * this.U;
    let d = 0;
    for (let b = 0; b < 3; b++) {
      const x = (rho - this.cloudFront + b * gap) / w;
      if (x > -3 && x < 3) d += Math.exp(-x * x);
    }
    return this.cloudEnv * (d > 1 ? 1 : d);
  }

  rasterize(R: Raster) {
    const U = this.U;
    const ux = Math.cos(this.ang);
    const uy = Math.sin(this.ang);

    // arms
    R.sPart = ARM;
    R.sBump = 0.9;
    for (let a = 0; a < ARMS; a++) {
      R.sArm = a;
      const L = this.armLen * this.lenMul[a];
      const z = 1 + ((a * 3) % 8) * 0.35 + this.reachW[a] * 10;
      const o = a * J;
      for (let k = 0; k < SEG; k++) {
        R.capsule(
          this.px[o + k], this.py[o + k], this.px[o + k + 1], this.py[o + k + 1], this.rad[k], this.rad[k + 1], z,
          SJ[k] * L, SJ[k + 1] * L, SJ[k], SJ[k + 1], this.crownR + SJ[k] * L, this.crownR + SJ[k + 1] * L,
        );
      }
    }

    // web between neighbouring arms, scalloped between them
    R.sPart = WEB;
    R.sBump = 0.35;
    const zw = -30;
    R.sArm = 0;
    R.capsule(this.x, this.y, this.x, this.y, this.crownR * 1.3, this.crownR * 1.3, zw, 300, 300, 0, 0, 0, 0);
    for (let p = 0; p < WEB_PAIRS.length; p += 2) {
      const A = WEB_PAIRS[p];
      const B = WEB_PAIRS[p + 1];
      R.sArm = A;
      for (let k = 1; k <= WEB_K; k++) {
        const ia = A * J + k;
        const ib = B * J + k;
        const ax = this.px[ia];
        const ay = this.py[ia];
        const bx = this.px[ib];
        const by = this.py[ib];
        const gap = Math.hypot(bx - ax, by - ay);
        const n = Math.min(9, 1 + Math.floor(gap / (0.13 * U)));
        const rr = (gap / (n + 1)) * 0.8 + this.rad[k] * 0.25;
        for (let j = 1; j <= n; j++) {
          const u = j / (n + 1);
          if (k > WEB_K * (1 - 0.4 * Math.sin(Math.PI * u))) continue;
          const wx = ax + (bx - ax) * u;
          const wy = ay + (by - ay) * u;
          const lx = (wx - this.x) * ux + (wy - this.y) * uy;
          const rho = this.crownR + SJ[k] * this.armLen;
          R.capsule(wx, wy, wx, wy, rr, rr, zw, 300 + lx * 1.7, 300 + lx * 1.7, SJ[k], SJ[k], rho, rho);
        }
      }
    }

    // head: sits over the arm crown
    R.sPart = HEAD;
    R.sArm = 0;
    R.sBump = 1;
    R.ellipse(this.x + ux * 0.1 * U, this.y + uy * 0.1 * U, ux, uy, this.headA, this.headB, 0.1, 0.34 * U, 40, 600, 0, 0.3);

    // mantle: hangs off the neck, sways and breathes
    R.sPart = MANTLE;
    this.mantleCentre();
    const ma = this.ang + this.sway;
    const b = this.breath;
    R.ellipse(this.mx, this.my, Math.cos(ma), Math.sin(ma), this.mantleA * b, this.mantleB * b, 0.16, 0.7 * U, 36, 0, (0.3 + 0.62 * b) * U, 0.28);

    // eyes: raised domes, round on screen
    R.sPart = EYE;
    for (let e = 0; e < 2; e++) {
      R.sArm = e;
      R.ellipse(this.eyeX[e], this.eyeY[e], 1, 0, this.eyeR, this.eyeR * 0.92, 0, 0.26 * U, 80, 0, 0, 0.35);
    }
  }

  /** mulberry32 */
  private rnd() {
    let t = (this.rs = (this.rs + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private mantleCentre() {
    const ma = this.ang + this.sway;
    const am = this.mantleA * this.breath;
    const neck = 0.36 * this.U;
    this.mx = this.x + Math.cos(this.ang) * neck + Math.cos(ma) * am * 0.94;
    this.my = this.y + Math.sin(this.ang) * neck + Math.sin(ma) * am * 0.94;
  }

  /** Where it likes to rest: upper right on wide screens, upper middle on tall ones, clear of the headline. */
  private updateHome(W: number, H: number, calm: CalmZone | null) {
    const key = W * 3.1 + H * 7.7 + (calm ? calm.cx * 1.3 + calm.cy * 2.9 + calm.rx * 5.3 + calm.ry * 11.9 : 0.5);
    if (key === this.homeKey) return;
    this.homeKey = key;
    const U = this.U;
    const tall = H > W * 1.15;
    const px = tall ? HOME_TALL_X * W : HOME_X * W;
    const py = tall ? HOME_TALL_Y * H : HOME_Y * H;
    const reach = this.crownR + 0.75 * this.armLen;
    let best = -1e9;
    let bx = px;
    let by = py;
    for (let i = 0; i <= 32; i++) {
      for (let j = 0; j <= 32; j++) {
        const x = (0.1 + 0.8 * (i / 32)) * W;
        const y = (0.1 + 0.8 * (j / 32)) * H;
        let s = -Math.hypot((x - px) / W, (y - py) / H) * 6;
        const off = Math.max(0, reach - x) + Math.max(0, x + reach - W) + Math.max(0, reach * 0.8 - y) + Math.max(0, y + reach - H);
        s -= (off / U) * 0.9;
        // an arm reaching up the screen stays below the corner links
        const up = y - (this.crownR + 0.8 * this.armLen);
        if (up < 0.09 * H) s -= ((0.09 * H - up) / U) * 1.2;
        if (calm) {
          const e = calmNorm(x, y, calm, 1.7 * U);
          if (e < 1) s -= 4 + (1 - e) * 12;
          // the arms' reach round it should frame the headline, not lie across it
          const ea = calmNorm(x, y, calm, reach * 0.8);
          if (ea < 1) s -= (1 - ea) * 6;
        }
        if (s > best) {
          best = s;
          bx = x;
          by = y;
        }
      }
    }
    this.homeX = bx;
    this.homeY = by;
  }

  /** Soft screen edges: push back in, and bleed off speed heading out. */
  private wall(px: number, py: number, W: number, H: number, m: number, dt: number) {
    this.wallXY(px, py, W, H, m, m, dt);
  }

  private wallXY(px: number, py: number, W: number, H: number, m: number, my: number, dt: number) {
    const U = this.U;
    let p = (m - px) / U;
    if (p > 0) {
      this.vx += Math.min(p, 3) * 4 * U * dt;
      if (this.vx < 0) this.vx *= Math.exp(-dt * 6 * p);
    }
    p = (px - (W - m)) / U;
    if (p > 0) {
      this.vx -= Math.min(p, 3) * 4 * U * dt;
      if (this.vx > 0) this.vx *= Math.exp(-dt * 6 * p);
    }
    p = (my - py) / U;
    if (p > 0) {
      this.vy += Math.min(p, 3) * 4 * U * dt;
      if (this.vy < 0) this.vy *= Math.exp(-dt * 6 * p);
    }
    p = (py - (H - my)) / U;
    if (p > 0) {
      this.vy -= Math.min(p, 3) * 4 * U * dt;
      if (this.vy > 0) this.vy *= Math.exp(-dt * 6 * p);
    }
  }

  private avoid(px: number, py: number, c: CalmZone, pad: number, dt: number) {
    const rx = c.rx + pad;
    const ry = c.ry + pad;
    const qx = (px - c.cx) / rx;
    const qy = (py - c.cy) / ry;
    const e = calmNorm(px, py, c, pad);
    if (e >= 1.12) return;
    let gx = (qx * qx * qx) / rx;
    let gy = (qy * qy * qy) / ry;
    const gl = Math.sqrt(gx * gx + gy * gy);
    if (gl < 1e-9) {
      gx = 0;
      gy = -1;
    } else {
      gx /= gl;
      gy /= gl;
    }
    const p = (1.12 - e) / 0.12;
    const acc = Math.min(p * p, 30) * 3 * this.U;
    this.vx += gx * acc * dt;
    this.vy += gy * acc * dt;
    const vin = this.vx * gx + this.vy * gy;
    if (vin < 0) {
      const k = Math.min(1, p * 5 * dt);
      this.vx -= gx * vin * k;
      this.vy -= gy * vin * k;
    }
  }

  /**
   * Pick which arms reach for the cursor: one leads at full weight; a second may follow at about half weight, a beat
   * later, wrapping the other way round so the two never run side by side. Changes are slow and eased: no popping.
   */
  private chooseReach(dt: number, ptr: Pointer, jetting: boolean) {
    const reachR = this.crownR + 0.92 * this.armLen;
    const pdx = this.reachX - this.x;
    const pdy = this.reachY - this.y;
    const q = Math.sqrt(pdx * pdx + pdy * pdy) / reachR;
    let n = 0;
    if (ptr.active && !jetting && this.flinch < 0.3) {
      for (let i = 0; i < 2; i++) {
        const thr = (i === 0 ? 1 : 0.66) + (this.nReach > i ? 0.06 : -0.06);
        if (q < thr) n = i + 1;
        else break;
      }
    }
    this.nReach = n;
    this.want.fill(0);
    if (n > 0) {
      // the arms already pointing that way, whose middles are nearest: no reaching across the head
      const to = Math.atan2(pdy, pdx);
      for (let a = 0; a < ARMS; a++) {
        const o = a * J;
        const bx = this.px[o];
        const by = this.py[o];
        const root = Math.atan2(by - this.y, bx - this.x);
        const mx = this.px[o + 12];
        const my = this.py[o + 12];
        const da = wrapAngle(to - root);
        this.cost[a] =
          1.4 * Math.abs(da) + (0.5 * Math.hypot(this.reachX - mx, this.reachY - my)) / reachR - (this.sel[a] === 1 ? 0.45 : this.sel[a] ? 0.3 : 0);
      }
      for (let s = 0; s < n; s++) {
        let best = -1;
        for (let a = 0; a < ARMS; a++) {
          if (this.want[a] || this.recoil[a] > 0.25 || this.selAge[a] < 0) continue;
          if (best < 0 || this.cost[a] < this.cost[best]) best = a;
        }
        if (best >= 0) this.want[best] = s + 1;
      }
    }
    let lead = -1;
    for (let a = 0; a < ARMS; a++) if (this.sel[a] === 1) lead = a;
    for (let a = 0; a < ARMS; a++) {
      this.selAge[a] += dt;
      const w = this.want[a];
      // a follower starts only a beat after the leader has
      const ready = w !== 2 || (lead >= 0 && lead !== a && this.selAge[lead] > 0.3);
      if (w !== this.sel[a] && ready && (n === 0 || this.selAge[a] > 0.7)) {
        this.sel[a] = w;
        this.selAge[a] = 0;
        if (w && this.reachW[a] < 0.08) {
          const o = a * J;
          const bx = this.px[o];
          const by = this.py[o];
          const da = wrapAngle(Math.atan2(this.reachY - by, this.reachX - bx) - Math.atan2(this.py[o + 12] - by, this.px[o + 12] - bx));
          this.wrapSign[a] = da > 0.05 ? 1 : da < -0.05 ? -1 : this.curlSign[a];
          if (w === 2 && lead >= 0) this.wrapSign[a] = -this.wrapSign[lead];
        }
        if (w === 1) lead = a;
      }
      // a critically damped ease in and out
      const on = this.sel[a];
      const goal = on === 1 ? 1 : on === 2 ? 0.45 : 0;
      const k = on ? 3.4 : 2.6;
      this.reachV[a] += ((goal - this.reachW[a]) * k * k - this.reachV[a] * 2 * k) * dt;
      this.reachW[a] = clamp(this.reachW[a] + this.reachV[a] * dt, 0, 1);
    }
  }

  private updateEyes(dt: number) {
    const U = this.U;
    const ux = Math.cos(this.ang);
    const uy = Math.sin(this.ang);
    const k = 1 - Math.exp(-dt * 14);
    // both eyes take their line of sight from the middle of the head, so they move together (no squint)
    const hx0 = this.x + ux * 0.14 * U;
    const hy0 = this.y + uy * 0.14 * U;
    const lx = this.gazeX - hx0;
    const ly = this.gazeY - hy0;
    const ll = Math.sqrt(lx * lx + ly * ly) || 1;
    // the pupils swing fully toward anything more than a body-width away
    const m = smoothstep(0.1 * U, 1.1 * U, ll);
    const tx = (lx / ll) * m;
    const ty = (ly / ll) * m;
    // Half the eyes' spacing. On a small octopus in small cells, 0.47U can bring the two sprites within a cell of each
    // other, where the second eye's ring cuts into the first. Then they sit just far enough apart along their axis to
    // clear: a whole cell between them across or down, or corner to corner (a ring's corners aren't drawn). That
    // changes smoothly with the head's angle, so the eyes glide apart instead of jumping, and their domes go with them.
    const ax = Math.abs(uy) / this.cw;
    const ay = Math.abs(ux) / this.ch;
    const W = this.eyeW / 2;
    const H = this.eyeH / 2;
    const clear = Math.min((W + 0.5) / ax, (H + 0.5) / ay, Math.max(W / ax, H / ay));
    const half = Math.max(0.47 * U, 1.0001 * clear);
    for (let e = 0; e < 2; e++) {
      const side = e === 0 ? -1 : 1;
      const ex = hx0 - uy * side * half;
      const ey = hy0 + ux * side * half;
      this.eyeX[e] = ex;
      this.eyeY[e] = ey;
      // the horn: a little skin spike over each eye, toward the mantle and out
      const hx = ux * 0.7 - uy * side * 0.72;
      const hy = uy * 0.7 + ux * side * 0.72;
      this.hornX[e] = hx;
      this.hornY[e] = hy;
      // pupX/pupY: where the pupil sits in the eye, -1..1 each way, screen axes
      this.pupX[e] += (tx - this.pupX[e]) * k;
      this.pupY[e] += (ty - this.pupY[e]) * k;
    }
  }

  /**
   * Bend a heading away from a wall: inside the band along an edge (inward normal nAng, depth 0 at the band's inner
   * edge, 1 a band's width in), an arm heading out slides along the wall, and turns back in the deeper it is.
   */
  private edgeFlow(tgt: number, nAng: number, depth: number, s: number, str: number) {
    const t1 = nAng + Math.PI / 2;
    const t2 = nAng - Math.PI / 2;
    const d1 = wrapAngle(t1 - tgt);
    const d2 = wrapAngle(t2 - tgt);
    const tan = (d1 < 0 ? -d1 : d1) < (d2 < 0 ? -d2 : d2) ? t1 : t2;
    const goal = tan + wrapAngle(nAng - tan) * Math.max(smoothstep(0.4, 1.4, depth), 0.7 * smoothstep(0.35, 0.8, s));
    if (Math.cos(tgt - nAng) > 0.3) return tgt;
    return tgt + smoothstep(0, 1, depth) * (0.45 + 0.55 * s) * str * wrapAngle(goal - tgt);
  }

  private updateArms(dt: number, t: number, snap: boolean, calm: CalmZone | null, W: number, H: number) {
    if (dt !== this.alphaDt) {
      this.alphaDt = dt;
      for (let k = 0; k < SEG; k++) this.alpha[k] = 1 - Math.exp(-dt * (20 - 12 * MID[k]));
    }
    const U = this.U;
    const fwd = this.ang + Math.PI;
    const speed = Math.sqrt(this.vx * this.vx + this.vy * this.vy);
    const jetting = this.jetT >= 0;
    const moving = jetting ? 0 : smoothstep(0.05 * U, 0.25 * U, speed) * (1 - this.swim);
    let stream = smoothstep(0.7 * U, 2.6 * U, speed);
    let jstream = 0;
    if (jetting) {
      const k = this.jetT - this.jetLag;
      jstream = smoothstep(0.08, 0.2, k) * (1 - smoothstep(1.1, 2.1, k)) * (this.jetHop ? 0.5 : 1);
      stream = Math.max(stream, jstream);
    }
    const travel = Math.atan2(this.vy, this.vx);
    const trail = travel + Math.PI;
    const spread = this.bundle;
    if (!snap) this.wavePh += dt * (0.5 + 4.5 * stream);
    const tw = this.wavePh;
    const tn = t * 0.065;
    const flinch = this.flinch;
    const rx = this.reachX;
    const ry = this.reachY;
    const cpad = 0.6 * U;
    // edges: a thin band round the screen, and a deep one under the corner links
    if (W > 0) this.navFor(W, H);
    const navX = this.navX;
    const eb = 0.4 * U;
    const navB = this.navY + 0.4 * U;

    for (let a = 0; a < ARMS; a++) {
      const L = this.armLen * this.lenMul[a];
      const root = ROOT[a];
      const reach = 0.5 + 0.5 * Math.sin(this.gait + SET[a] * Math.PI + a * 0.37);
      let toward = 0;
      if (moving > 0) {
        const dl = wrapAngle(travel - (fwd + root));
        const ad = dl < 0 ? -dl : dl;
        toward = (dl > 0 ? 1 : -1) * smoothstep(0.1, 0.7, ad) * (1 - smoothstep(2.3, 3, ad));
      }
      const sweep = 0.2 * (reach * 2 - 1) * moving * toward;
      const relax = 1 - 0.5 * reach * moving;
      // streaming arms trail as a loose fan, never a rod: the whole arm swings into it and keeps its wave
      const fan = trail + (root < 0 ? -1 : 1) * (0.12 + Math.abs(root) * 0.2);
      const dirN = fwd + root * spread + sweep;
      const dir0 = dirN + stream * 0.85 * wrapAngle(fan - dirN);
      const ring = fwd + root * (0.62 + 0.38 * spread);
      let x = this.x + Math.cos(ring) * this.crownR;
      let y = this.y + Math.sin(ring) * this.crownR;
      const o = a * J;
      const ot = a * SEG;
      this.px[o] = x;
      this.py[o] = y;
      const cs = this.curlSign[a];
      const rw = this.reachW[a];
      // tips always curl a little (a relaxed octopus never holds an arm dead straight), sometimes a lot; a touched arm
      // snatches into a tight coil
      const coil = cs * (0.4 + 0.6 * smoothstep(-0.6, 0.6, noise2(t * 0.03, a * 3.7 + 40, this.seed)));
      const kt =
        coil * (1 - 0.3 * reach * moving) * (1 - 0.35 * stream) * (1 - 0.75 * rw) + flinch * 0.5 * cs + this.recoil[a] * 1.3 * cs;
      const bend =
        (this.rest[a] * (0.65 + 0.5 * noise2(t * 0.04, a * 5.1 + 20, this.seed + 3)) + 0.35 * noise2(t * 0.05, a * 2.3 + 60, this.seed + 4)) *
        (1 - 0.45 * stream);
      // while jetting, neighbouring arms ripple out of step, so the trailing fan never lines up like a comb
      const ph = this.phase[a] + jstream * RING[a] * (Math.PI / 2);
      let Rw = 1;
      let ws = 1;
      if (rw > 0.001) {
        Rw = clamp((L - Math.hypot(rx - x, ry - y)) / (TAU * 1.1), 0.17 * U, 0.4 * U);
        ws = this.wrapSign[a];
      }
      // no stretch of arm is ever held straight: the curvature along the middle of the arm is kept off zero (it may
      // change sign, an S, but passes through straight only for an instant)
      const kmin = 1.15 * (1 - 0.4 * stream) * (1 - 0.5 * rw);
      const keps = 0.3 * kmin + 1e-3;
      let prev = dir0;
      for (let k = 0; k < SEG; k++) {
        const s = MID[k];
        const ds = SJ[k + 1] - SJ[k];
        let kap =
          bend * (0.3 + 1.2 * s) +
          (2.1 + 1.2 * stream) * Math.sin(5.6 * s - tw + ph) * (0.25 + 0.9 * s) * relax * (1 - 0.25 * rw) +
          0.85 * (1 - 0.5 * stream) * noise2(s * 1.2 - tn, a * 7.31, this.seed + 7) +
          kt * COIL[k] * this.kMax[k] * 0.85;
        kap += (kmin * MIDW[k] * kap) / Math.sqrt(kap * kap + keps * keps);
        let tgt = prev + kap * ds;
        if (stream > 0.001) tgt += stream * 0.05 * wrapAngle(fan - tgt);
        if (rw > 0.001) {
          const dxp = x - rx;
          const dyp = y - ry;
          const dp = Math.sqrt(dxp * dxp + dyp * dyp);
          const e = clamp((dp - Rw) / Rw, -1, 1);
          // on the way there it bows a little to the far side of its wrap, so a reaching arm runs in a curve, not a rod
          const bow = -ws * 0.34 * smoothstep(0.2, 1, e) * (1 - 0.6 * s);
          const phi = Math.atan2(dyp, dxp) + ws * (Math.PI / 2) * (1 + e) + bow;
          const wgt = rw * (0.25 + 0.75 * smoothstep(0.03, 0.4, s)) * smoothstep(0.1 * Rw, 0.5 * Rw, dp);
          const turn = clamp(wrapAngle(phi - tgt), -0.42, 0.42);
          tgt += wgt * turn;
        }
        if (calm) {
          // flow around the headline: slide along its edge, out of it if already inside
          const ax = calm.rx + cpad;
          const ay = calm.ry + cpad;
          const qx = (x - calm.cx) / ax;
          const qy = (y - calm.cy) / ay;
          const qx2 = qx * qx;
          const qy2 = qy * qy;
          const e4 = qx2 * qx2 + qy2 * qy2 + 0.15 * (qx2 + qy2) * (qx2 + qy2);
          if (e4 < 1.9) {
            const e = Math.sqrt(Math.sqrt(e4));
            const out = Math.atan2((qy2 * qy) / ay, (qx2 * qx) / ax);
            const t1 = out + Math.PI / 2;
            const t2 = out - Math.PI / 2;
            const d1 = wrapAngle(t1 - tgt);
            const d2 = wrapAngle(t2 - tgt);
            const tan = (d1 < 0 ? -d1 : d1) < (d2 < 0 ? -d2 : d2) ? t1 : t2;
            // the root may slide along the edge a little; further out the arm curls back away from it, so an arm that
            // meets the headline hooks off it rather than skating along it as a rod
            const back = Math.max(1 - smoothstep(0.72, 1, e), 0.8 * smoothstep(0.3, 0.75, s));
            const goal = tan + wrapAngle(out - tan) * back;
            const inward = Math.cos(tgt) * Math.cos(out) + Math.sin(tgt) * Math.sin(out) < 0.3;
            if (inward || e < 0.95) tgt += (1 - smoothstep(0.86, 1.17, e)) * (0.45 + 0.55 * s) * wrapAngle(goal - tgt);
          }
        }
        if (W > 0) {
          // the screen's edges, and the corner links above all: arms slide along them and curl back in
          const top = x > navX ? navB : eb;
          const dTop = (top - y) / (x > navX ? 0.5 * U : eb);
          const dL = (eb - x) / eb;
          const dR = (x - (W - eb)) / eb;
          const dB = (y - (H - eb)) / eb;
          if (dTop > 0 && dTop >= dL && dTop >= dR && dTop >= dB) tgt = this.edgeFlow(tgt, Math.PI / 2, dTop, s, x > navX ? 1 : 0.6);
          else if (dL > 0 && dL >= dR && dL >= dB) tgt = this.edgeFlow(tgt, 0, dL, s, 0.6);
          else if (dR > 0 && dR >= dB) tgt = this.edgeFlow(tgt, Math.PI, dR, s, 0.6);
          else if (dB > 0) tgt = this.edgeFlow(tgt, -Math.PI / 2, dB, s, 0.6);
        }
        const idx = ot + k;
        const th = snap ? tgt : this.th[idx] + wrapAngle(tgt - this.th[idx]) * this.alpha[k];
        this.th[idx] = th;
        x += Math.cos(th) * L * ds;
        y += Math.sin(th) * L * ds;
        this.px[o + k + 1] = x;
        this.py[o + k + 1] = y;
        prev = th;
      }
    }
    this.placeSiphon();
  }
}
