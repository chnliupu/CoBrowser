import { defineConfig } from "tsup";

// `dist/index.js` is the thin process (the `bin`); `dist/daemon.js` the daemon it starts with `node`; `dist/thin.js` exposes the lightweight thin client for companion plugins. Dependencies stay external; workspace packages are bundled
export default defineConfig({
  entry: {
    index: "src/index.ts",
    daemon: "src/daemon/main.ts",
    thin: "src/thin.ts",
  },
  format: ["esm"],
  target: "node20",
  clean: true,
});
