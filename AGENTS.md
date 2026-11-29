# AGENTS.md

CoBrowser's monorepo: an independent Apache-2.0 derivative fork of Browser MCP (`BrowserMCP/mcp`, no affiliation) adding unified Mozilla Firefox (WebDriver BiDi) support alongside Chrome/Chromium (CDP). See `README.md` and `NOTICE` for attribution and how the parts fit together.

- `packages/protocol` (`@cobrowser/protocol`): the wire protocol between the extension and the daemon (frames, pairing, ports `9110–9112`, close codes, BiDi types), and the Chrome extension IDs the daemon accepts.
- `packages/bidi-driver` (`@cobrowser/bidi-driver`): direct W3C WebDriver BiDi client, `BiDiPolicyGuard`, tab-context correlator, and sandboxed ARIA/locator engine for Firefox.
- `packages/mcp` (`@cobrowser/mcp`): the MCP server (`cobrowser` / `cobrowser-mcp`), the daemon, and its command engine. Read its `AGENTS.md` before changing it.
- `packages/dsh-plugin` (`@cobrowser/dsh-plugin`): DeepSeek Harness (`dsh`) plugin bundle exposing CoBrowser's `browser` tool via `@cobrowser/mcp/thin` and `@cobrowser/mcp/daemon`. Read its `AGENTS.md` before changing it.
- `packages/extension-core` (`@cobrowser/extension-core`): browser control for Chromium (`chrome.debugger` relay + `@cobrowser/extension-core/content`'s `handleFrameRemovalRequests()`) and Firefox (control plane, tab groups, and exposure rules) via `addBrowserControl()` and `handleBrowserControlMessages()`, plus the popup (`@cobrowser/extension-core/popup`: `useBrowserControl()`, `sendBrowserControlMessage()`). It is source, not built: extensions bundle it.
- `apps/extension` (`@cobrowser/extension`): the dual-target WXT extension built from this repo, **"CoBrowser"** (`chrome-mv3` and `firefox-mv3`). Its Chrome manifest's fixed `key` (`extension-key.ts`) gives every Chrome build the ID `SELF_BUILT_EXTENSION_ID`, which the daemon accepts.

## Conventions

- **On its own**: workspace packages import only `@cobrowser/*` packages and npm packages, and a fresh clone must install, typecheck, test, and build. Refer to other workspace packages by name (`@cobrowser/mcp`), not by relative path.
- **Attribution and branding**: preserve `LICENSE` and `NOTICE` (Apache-2.0), never present CoBrowser as official Browser MCP or affiliated with it, and ensure any user-facing issue/bug guidance points to this CoBrowser project rather than Browser MCP.
- **Protocol changes** go into both sides at once: the daemon (`@cobrowser/mcp`'s `src/relay/` and `@cobrowser/bidi-driver` where applicable) and `extension-core`. The protocol is versioned (`RELAY_PROTOCOL_VERSION`): each side tells the user which one to update when it meets an incompatible one.
- **Extensions built on `extension-core`** pass optional hooks (`onEvent`, `onActivity`), so browser control itself sends nothing anywhere. Its popup messages go through its own `runtime.onMessage` listener beside any the extension has.
- **The popup's text**: the smoke test finds the popup's elements by their English text ("Allow", "Code: …", "Connected…", "Stop", "Resume", "In use"), so keep those, or update the test with them.
- **Tests**: Vitest next to the code. Never bind or connect to ports `9009–9012` or `9110–9112`, or touch `~/.browsermcp` or `~/.cobrowser`: use random ports, `--port`, and a temporary `COBROWSER_HOME`, and stop only the processes a test started.

## Commands

- `pnpm build`, `pnpm typecheck`, `pnpm test`: every package.
- `pnpm lint`, `pnpm format` (`pnpm format:fix` fixes): Oxlint and Oxfmt using `.oxlintrc.json` and `.oxfmtrc.json`.
- `pnpm smoke`: the end-to-end smoke test (`apps/extension/scripts/smoke-browser-control.ts`), which builds the extension in development mode and the server, and drives the extension through the server in headless Chromium. Run it after changing browser control, the protocol, or the daemon. `--extension <dir>` runs it against another development build.
