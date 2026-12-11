# giordan portfolio

Personal site. One page, black, an ASCII octopus drawn cell by cell on a canvas behind it.
Move the cursor and it watches you; click it and it inks and jets away.

```sh
npm install
npm run dev      # http://localhost:5199
npm run build    # typecheck + static build in dist/
```

- `src/ascii/` — the canvas engine: cell grid, fixed-timestep loop, pointer, reduced motion, batched painting.
- `src/scenes/octopus/` — the octopus: body and arm simulation, rasteriser, ink, drifting particles.
- `lab.html` — dev-only page for working on the octopus alone (`/lab.html?scene=octopus`).
- `index.html`, `src/style.css`, `src/main.ts` — the page.

The canvas engine follows [ascii-sharks](https://github.com/stackedlol/ascii-sharks) (MIT, © 2026 drewdi); see `THIRD_PARTY_NOTICES.md`.

## Deploy (Vercel)

```sh
npx vercel login   # once
npx vercel --prod
```

Vercel builds it with `npm run build` and serves `dist/`. Link previews need `og:image` as a full URL: on Vercel the build fills it in from the project's domain (`vite.config.ts`); anywhere else, build with `SITE_URL=https://your-domain`.
