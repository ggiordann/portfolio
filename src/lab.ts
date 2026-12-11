/**
 * Dev-only page for one creature: /lab.html?scene=octopus
 *   &still   one settled frame      &stats   timing overlay
 *   &nohead  no text overlay        &nocalm  text but no calm zone
 *   &tall    a 300vh scrolling page over the fixed canvas (exercises Scene.scroll)
 * The overlay mimics the real hero: a big name bottom-left (the calm zone), small mono text in corners.
 */
import { AsciiStage } from "./ascii/stage";
import { SCENES, type SceneName } from "./scenes/registry";

const q = new URLSearchParams(location.search);
const name = (q.get("scene") ?? "octopus") as SceneName;
const ui = document.getElementById("ui")!;
if (q.has("tall")) document.documentElement.classList.add("tall");
if (q.has("nohead")) ui.remove();
const calmEl = document.querySelector<HTMLElement>("[data-calm]");

const mod = await SCENES[name]();
const stage = new AsciiStage(document.querySelector("canvas")!, mod.createScene(), { still: q.has("still"), scroll: q.has("tall") });

const updateCalm = () => {
  if (q.has("nohead") || q.has("nocalm") || !calmEl) return stage.setCalm(null);
  const r = calmEl.getBoundingClientRect();
  stage.setCalm({ cx: r.left + r.width / 2, cy: r.top + r.height / 2, rx: r.width / 2 + 24, ry: r.height / 2 + 24 });
};
updateCalm();
addEventListener("resize", updateCalm);
(window as unknown as { __stage: AsciiStage }).__stage = stage;

if (q.has("stats")) {
  const el = document.createElement("div");
  el.className = "stats";
  document.body.append(el);
  setInterval(() => {
    const s = stage.stats;
    el.textContent = `step ${s.stepMs.toFixed(2)}ms · render ${s.renderMs.toFixed(2)}ms · paint ${s.paintMs.toFixed(2)}ms · drawn ${s.drawn}`;
  }, 250);
}
