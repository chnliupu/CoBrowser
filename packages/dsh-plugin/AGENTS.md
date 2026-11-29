# AGENTS.md (`@cobrowser/dsh-plugin`)

DeepSeek Harness (`dsh`) plugin package wrapping `@cobrowser/mcp/thin` and `@cobrowser/mcp/daemon`.

- `src/index.ts` (`dist/index.js`): exports `name`, `inject`, `Config` (Schemastery schema), `CoBrowserToolError`, `apply`, and `createCoBrowserPlugin`. Uses `DaemonClient` from `@cobrowser/mcp/thin` and resolves `@cobrowser/mcp/daemon` dynamically so the plugin stays light (no Playwright, `@cobrowser/bidi-driver`, or relay imports).
- `cordis.patch.yml` + `package.json` (`dsh.bundle`, `engines.dsh`, `peerDependencies`): packaged as an installable DSH bundle. Keep `@deepseek-ai/*` host-shared packages in `peerDependencies` and `devDependencies` (never `dependencies`).
- Tests (`src/index.test.ts`): Vitest using an in-process fake `/client` daemon on random ports and temp `COBROWSER_HOME` / `root` directories. Never bind `9009–9012` or `9110–9112`.
