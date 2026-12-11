import { defineConfig, type Plugin } from "vite";

/**
 * Link previews (iMessage, WhatsApp, Slack, LinkedIn, X) need the preview image as a full URL. The site's address
 * comes from SITE_URL, or on Vercel from the project's production domain, which Vercel sets at build time.
 */
function absoluteOgImage(): Plugin {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const site = (process.env.SITE_URL || (vercel ? `https://${vercel}` : "")).replace(/\/+$/, "");
  return {
    name: "absolute-og-image",
    transformIndexHtml(html) {
      if (!site) return html;
      return {
        html: html.replace('content="/og.png"', `content="${site}/og.png"`),
        tags: [{ tag: "meta", attrs: { property: "og:url", content: `${site}/` }, injectTo: "head" }],
      };
    },
  };
}

export default defineConfig({
  plugins: [absoluteOgImage()],
  server: { port: 5199, strictPort: true },
  // keep /*! license */ comments in the bundle (the ascii-sharks notice must ship with the code)
  build: { target: "es2022", rolldownOptions: { output: { comments: { legal: true } } } },
});
