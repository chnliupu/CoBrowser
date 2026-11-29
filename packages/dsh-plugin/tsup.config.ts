import { defineConfig } from "tsup";

// Bundle only local plugin code; `@cobrowser/mcp` and `@deepseek-ai/*` peers stay external so the host shares singletons and `@cobrowser/mcp/daemon` resolves cleanly.
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  target: "node20",
  clean: true,
});
