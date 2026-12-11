import "./style.css";
import { AsciiStage } from "./ascii/stage";
import { clamp } from "./ascii/math";
import type { CalmZone } from "./ascii/types";
import { createScene } from "./scenes/octopus/scene";

const canvas = document.querySelector<HTMLCanvasElement>(".sea")!;
const name = document.querySelector<HTMLElement>(".name")!;
const links = document.querySelector<HTMLElement>(".links")!;
const hero = document.querySelector<HTMLElement>(".hero")!;
/** The rows of both lists and the label between them, top to bottom. */
const items = [...document.querySelectorAll<HTMLElement>(".row, .label")];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

// ── the content first, so nothing below depends on the octopus starting

// The address is put together here so it isn't sitting in the HTML for scrapers.
for (const a of document.querySelectorAll<HTMLAnchorElement>("[data-mail]")) {
  const [user, domain] = (a.dataset.mail ?? "").split("|");
  a.href = `mailto:${user}@${domain}`;
}

// Rows (and the label) arrive one after another as the lists scroll in. They only start hidden once this is running (.js).
const io = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in");
      io.unobserve(entry.target);
    }
  },
  { threshold: 0.4 },
);
items.forEach((el, i) => {
  // a long list of articles doesn't keep its last rows waiting
  el.style.setProperty("--d", String(Math.min(i, 6)));
  io.observe(el);
});
document.documentElement.classList.add("js");

// ── the name: the hero, shrinking into the top-left corner over the first screen of scroll

/** Where the name sits, untransformed: its top edge and font size, and the corner it shrinks into (its size there: --corner in the CSS). */
let rest = { top: 0, size: 1, pad: 16, corner: 24 };
let calm: CalmZone | null = null;
let stage: AsciiStage | null = null;

function measure() {
  name.style.transform = "none";
  const r = name.getBoundingClientRect();
  const cs = getComputedStyle(name);
  const corner = parseFloat(cs.getPropertyValue("--corner")) || 24;
  rest = { top: r.top, size: parseFloat(cs.fontSize), pad: parseFloat(cs.left), corner };
  update();
}

function update() {
  const p = clamp(scrollY / (innerHeight * 0.7), 0, 1);
  const small = rest.corner / rest.size;
  // reduced motion: no scaling or sliding; fade out big, swap, fade in small. While the name has focus it doesn't fade
  // (its focus ring would fade with it): it swaps where the fade would have started, before it can reach the rows.
  const held = reduced.matches && name.contains(document.activeElement);
  const e = reduced.matches ? (p < (held ? 0.3 : 0.5) ? 0 : 1) : p * p * (3 - 2 * p);
  const s = 1 + (small - 1) * e;
  name.style.opacity =
    reduced.matches && !held ? String(p < 0.5 ? 1 - clamp((p - 0.3) / 0.2, 0, 1) : clamp((p - 0.5) / 0.2, 0, 1)) : "";
  name.style.transform = `translate(0, ${(rest.pad - rest.top) * e}px) scale(${s})`;
  name.style.setProperty("--s", String(s));
  // "Australia" belongs to the first screen: it's gone before it could scroll up into the links
  hero.style.opacity = String(1 - clamp(p / 0.4, 0, 1));
  fade();
  updateCalm();
}

// Rows only scroll up into the corner when the lists are longer than the screen (or the screen is too short for
// both): each one is gone before it could reach the name or the links. One with focus stays, with its focus ring.
function fade() {
  const floor = Math.max(name.getBoundingClientRect().bottom, links.getBoundingClientRect().bottom);
  for (const el of items) {
    const gap = el.contains(document.activeElement) ? Infinity : el.getBoundingClientRect().top - floor;
    el.style.opacity = gap < 16 ? String(clamp(gap / 16, 0, 1)) : "";
  }
}

// ── calm zone: keep the octopus's body off whichever text block fills more of the screen

function updateCalm() {
  const vh = innerHeight;
  // the lists count as one block: their rows (and the label) that are on screen and not faded out
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of items) {
    const q = el.getBoundingClientRect();
    if (q.bottom <= 0 || q.top >= vh || el.style.opacity === "0") continue;
    x0 = Math.min(x0, q.left);
    y0 = Math.min(y0, q.top);
    x1 = Math.max(x1, q.right);
    y1 = Math.max(y1, q.bottom);
  }
  const blocks = [name.getBoundingClientRect()];
  if (x0 < x1) blocks.push(new DOMRect(x0, y0, x1 - x0, y1 - y0));
  let best: DOMRect | null = null;
  let bestArea = 0;
  for (const r of blocks) {
    const area = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top)) * r.width;
    if (area > bestArea) {
      bestArea = area;
      best = r;
    }
  }
  const c = canvas.getBoundingClientRect();
  calm =
    best && bestArea > 0
      ? { cx: best.left - c.left + best.width / 2, cy: best.top - c.top + best.height / 2, rx: best.width / 2 + 24, ry: best.height / 2 + 24 }
      : null;
  stage?.setCalm(calm);
}

measure();

// The octopus is decoration: if the canvas can't start, the page simply goes without it.
try {
  stage = new AsciiStage(canvas, createScene(), { scroll: true, calm });
} catch {
  canvas.remove();
}
// dev only (stripped from the build): lets the screenshot scripts read the octopus's size
if (import.meta.env.DEV) (window as unknown as { __stage: AsciiStage | null }).__stage = stage;

let queued = false;
addEventListener(
  "scroll",
  () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  },
  { passive: true },
);
addEventListener("resize", measure);
reduced.addEventListener("change", update);
for (const el of [name, ...items]) {
  el.addEventListener("focusin", update);
  el.addEventListener("focusout", update);
}
document.fonts?.ready.then(measure);
