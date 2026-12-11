import { defineConfig } from "vite";

export default defineConfig({
  server: { port: 5199, strictPort: true },
  // keep /*! license */ comments in the bundle (the ascii-sharks notice must ship with the code)
  build: { target: "es2022", rolldownOptions: { output: { comments: { legal: true } } } },
});
