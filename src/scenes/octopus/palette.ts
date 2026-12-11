import { mixRgb } from "../../ascii/math";

/** Shading levels per lookup table, and steps of startle paleness. */
export const LV = 32;
export const PV = 6;

/** Skin from deep shadow to highlight: maroon, rust, terracotta, ochre. */
const SKIN = [0x13040a, 0x340c15, 0x5c1d1d, 0x8a3423, 0xb0522d, 0xcf7a43, 0xe6a660];
/** Chromatophores contracted: the same shading, bleached toward cream. */
const PALE = [0x2a2020, 0x5c4a45, 0x927a6e, 0xbca392, 0xdac6b2, 0xefe0cc, 0xfbf3e4];
const IRIS = [0x2a1004, 0x6e3510, 0xae6a22, 0xd9a040, 0xf0cc6e, 0xfbeab4];

function grad(stops: readonly number[], t: number) {
  const n = stops.length - 1;
  const x = (t < 0 ? 0 : t > 1 ? 1 : t) * n;
  const i = Math.min(n - 1, Math.floor(x));
  return mixRgb(stops[i], stops[i + 1], x - i);
}

/** Colour tables, indexed [pale * LV + level] unless noted. */
export interface Tone {
  /** The tile colour of lit skin. */
  block: Uint32Array;
  /** Texture marks engraved into a tile: darker than it. */
  engrave: Uint32Array;
  /** Raised texture (papillae, rims, edge glyphs): lighter than the tile. */
  lift: Uint32Array;
  /** Gold iris, [level]. */
  iris: Uint32Array;
  /** Sucker cream, [pale]. */
  cream: Uint32Array;
}

export function makeTone(): Tone {
  const block = new Uint32Array(PV * LV);
  const engrave = new Uint32Array(PV * LV);
  const lift = new Uint32Array(PV * LV);
  const iris = new Uint32Array(LV);
  const cream = new Uint32Array(PV);
  for (let p = 0; p < PV; p++) {
    const pk = (p / (PV - 1)) * 0.92;
    for (let l = 0; l < LV; l++) {
      const t = l / (LV - 1);
      const skin = mixRgb(grad(SKIN, t), grad(PALE, 0.12 + t * 0.88), pk);
      block[p * LV + l] = skin;
      engrave[p * LV + l] = mixRgb(skin, 0x070103, 0.45);
      lift[p * LV + l] = mixRgb(grad(SKIN, 0.4 + t * 0.6), grad(PALE, 0.5 + t * 0.5), pk);
    }
    cream[p] = mixRgb(0xf0d6b2, 0xfff8ee, pk);
  }
  for (let l = 0; l < LV; l++) iris[l] = grad(IRIS, l / (LV - 1));
  return { block, engrave, lift, iris, cream };
}

export const FLECK = 0xffc274;
/** Broad patches of the skin lean one way or the other: ochre-brown, or wine. */
export const HUE_WARM = 0xb8743a;
export const HUE_DEEP = 0x5e1426;
export const IRIDESCENT = [0x58e0c8, 0x62b8ff, 0x7ef0dc];

/** Ink: a dusky violet plume of tiles (thin to thick), lavender strokes along its rim while it's young. */
export const INK_LO = 0x262033;
export const INK_HI = 0x453b5c;
/** The crest of a billow, catching a little light. */
export const INK_CREST = 0x6c6088;
export const INK_DENSE = 0xa89ec8;
export const INK_WISP = 0x463f5e;
/** What ink does to skin it drifts over: darker, greyer, cooler. */
export const INK_VEIL = 0x15111f;

/** The ring of dark amber skin round each eye, lifting the gold dome off the body. */
export const EYE_RING = 0x3d1606;

export const SAND = 0x5b5448;
export const SNOW = 0x8796a0;
export const NEAR = 0xc9d3d8;

export const codes = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** Grain engraved into shadowed skin, lightest first. */
export const SKIN_RAMP = codes("·.:;");
/** The web is thinner, smoother skin. */
export const WEB_RAMP = codes("·.·:'·");
/** The web's membrane: thinner, darker, cooler skin than the arms. */
export const WEB_TINT = 0x4c1a34;
/** Bright wisps by flow direction (- / | \), two each: rolling, curling smoke. */
export const INK_BODY = codes("~-//)(\\\\");
