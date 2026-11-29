# CoBrowser

> [!IMPORTANT]
> **Independent Fork & Attribution Notice**
>
> **CoBrowser** is an independent derivative fork of [Browser MCP](https://github.com/BrowserMCP/mcp) (`BrowserMCP/mcp`, licensed under the [Apache License 2.0](LICENSE)). It extends the original Chromium-only architecture with unified **Mozilla Firefox (WebDriver BiDi)** support so AI apps can drive both Chrome/Chromium and Firefox side by side.
>
> **CoBrowser has no affiliation with, and is not endorsed, sponsored, or maintained by, the original Browser MCP project.**
>
> **Please report any bugs, security issues, or questions about CoBrowser or its extension to this project—never to Browser MCP.** See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

CoBrowser lets AI apps (Claude Code, Cursor, VS Code, Codex, Claude Desktop…) use your own Chrome/Chromium and Firefox browsers—your signed-in sites, your profiles, in tabs of their own. Everything runs locally on your computer.

## How it works

Each AI app runs the CoBrowser MCP server (`cobrowser` / `@cobrowser/mcp`), a thin stdio process that starts one singleton daemon per user (`~/.cobrowser`, overridable via `COBROWSER_HOME`, on ports `9110–9112`) and forwards `browser` tool calls to it:

- **Chrome / Chromium (`cdp` engine):** The daemon drives tabs with Playwright through the CoBrowser extension—a thin `chrome.debugger` relay that talks only to the daemon on `127.0.0.1`, and only after you click **Allow** in its popup once per computer after verifying the six-digit pairing code.
- **Mozilla Firefox (`bidi` engine):** Because Firefox has no `browser.debugger` API, the CoBrowser Firefox MV3 extension acts as the local security and tab-exposure control plane, while the daemon drives exposed tabs over a direct W3C WebDriver BiDi connection (`ws://127.0.0.1:<bidiPort>/session`, default `9222`) guarded by pairing, tab exposure, and `BiDiPolicyGuard`.

On both browsers, the extension enforces its own rules regardless of what the daemon asks: no incognito/private tabs unless you enabled **Allow in Incognito / Private Windows** for the extension, no browser or extension pages, and nothing while **Stop** is active. CoBrowser uses its own ports (`9110–9112`) and config directory (`~/.cobrowser`) so it can coexist alongside official Browser MCP (`9010–9012`, `~/.browsermcp`).

| Folder                    | Package                     | Role                                                                                                                           |
| ------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `packages/mcp`            | `@cobrowser/mcp`            | The MCP server (`cobrowser` / `cobrowser-mcp`) and daemon ([README](packages/mcp/README.md))                                   |
| `packages/dsh-plugin`     | `@cobrowser/dsh-plugin`     | DeepSeek Harness (`dsh`) plugin bundle wrapping `@cobrowser/mcp` ([README](packages/dsh-plugin/README.md))                     |
| `packages/protocol`       | `@cobrowser/protocol`       | Wire protocol between the extension and the daemon, including ECDSA P-256 pairing and BiDi types                               |
| `packages/bidi-driver`    | `@cobrowser/bidi-driver`    | Direct W3C WebDriver BiDi client, `BiDiPolicyGuard`, tab-context correlator, and sandboxed ARIA/locator engine for Firefox     |
| `packages/extension-core` | `@cobrowser/extension-core` | Shared extension browser control: relay connection, pairing, tab exposure, tab groups, badge, Chrome debugger, Firefox control |
| `apps/extension`          | `@cobrowser/extension`      | Dual-target WXT extension (`chrome-mv3` and `firefox-mv3`) built from this repo                                                |

## Build it yourself

You need Node.js 24 or later, pnpm (`corepack enable`), and Chrome/Chromium (Chrome, Edge, Brave, Arc…) and/or Mozilla Firefox 139+.

1. Build all packages and both extension targets (`chrome-mv3` and `firefox-mv3`):

   ```sh
   pnpm install
   pnpm build
   ```

2. Load the extension in your browser(s):
   - **Chrome / Chromium (direct, no extra flags needed):** Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `apps/extension/.output/chrome-mv3`. Every build shares the fixed ID `imlplcjlhgpajopdbpbngiadkcmdbgob` (from `apps/extension/extension-key.ts`), which the daemon accepts automatically. A build with a different key needs its ID in `COBROWSER_EXTENSION_IDS` (comma-separated) in the server's environment, or on a line in `~/.cobrowser/dev-extension-ids`.
   - **Firefox (139+, requires `--remote-debugging-port 9222`):** Launch Firefox with `--remote-debugging-port 9222` (or `--remote-debugging-port=9222`, or run `node packages/mcp/dist/index.js launch-firefox`), open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `apps/extension/.output/firefox-mv3/manifest.json` (or run `pnpm zip` to package `.zip` artifacts).

3. Configure your AI app's MCP settings to run the server you built:

   ```json
   {
     "mcpServers": {
       "cobrowser": {
         "command": "node",
         "args": ["/path/to/repo/packages/mcp/dist/index.js"]
       }
     }
   }
   ```

   Pass `--caps cdp` (for Chrome) and/or `--caps bidi` (for Firefox) in `args` if you want raw protocol escape-hatch commands enabled.

4. Restart the AI app and ask it to do something in the browser. On first connection, the extension popup asks you to **Allow** the server on this computer after confirming the six-digit code matches the one shown by your AI app.

## Using with Chrome and Firefox

### Chrome / Chromium

Chrome and Chromium-based browsers work **directly**—start Chrome normally without any extra command-line flags:

1. Ensure the CoBrowser extension (`apps/extension/.output/chrome-mv3`) is loaded in `chrome://extensions`.
2. Ask your AI app to use the browser. Because CoBrowser uses `chrome.debugger` inside the Chrome extension, the server connects directly as soon as the extension is running.
3. On first connection, click the CoBrowser extension icon, verify the six-digit pairing code matches your AI app's prompt, and click **Allow**.

### Mozilla Firefox

Because Firefox lacks a `browser.debugger` extension API, Firefox **must** be started with WebDriver BiDi remote debugging enabled (`--remote-debugging-port 9222`):

```sh
firefox --remote-debugging-port 9222
```

> [!TIP]
> You can also run `node packages/mcp/dist/index.js launch-firefox` (supports `--port <port>`, `--profile <name>`, and `--binary <path>`). On macOS, the Firefox binary is typically `/Applications/Firefox.app/Contents/MacOS/firefox`; on Windows, `"C:\Program Files\Mozilla Firefox\firefox.exe"`.

1. Launch Firefox with `--remote-debugging-port 9222` (if Firefox is already running without this flag, quit all Firefox windows first and relaunch with the flag).
2. Load the extension in `about:debugging#/runtime/this-firefox` by clicking **Load Temporary Add-on…** and selecting `apps/extension/.output/firefox-mv3/manifest.json`.
3. On first connection, click the CoBrowser extension icon, verify the six-digit pairing code, and click **Allow**.
4. If you use a port other than `9222`, open the extension popup's settings (gear icon) and update **Firefox BiDi port** to match.

You can run Chrome and Firefox at the same time—CoBrowser assigns each connected browser its own slot and lets you label them in the extension popup.

## Updating

After pulling changes:

```sh
pnpm install
pnpm build
```

Then reload the unpacked/temporary extension in `chrome://extensions` or `about:debugging`, and restart AI apps running the local server. The extension and the server check protocol compatibility and tell you if either side needs updating.

## Development

- `pnpm lint`, `pnpm format` (`pnpm format:fix` fixes formatting): Oxlint and Oxfmt.
- `pnpm typecheck`, `pnpm test`: TypeScript and Vitest unit/integration tests across every package. The server's tests run Playwright's Chromium: install it once with `pnpm --filter @cobrowser/mcp exec playwright-core install chromium`.
- `pnpm smoke`: builds the extension in development mode and the server, loads the extension in headless Chromium, and drives it through the server on random ports and a temporary `COBROWSER_HOME`, so it never touches your own CoBrowser or Browser MCP setup. Screenshots and daemon logs go to `apps/extension/.output/smoke/` (`--out <dir>` elsewhere).
- `pnpm --filter @cobrowser/extension build:dev`: a development build (`apps/extension/.output/chrome-mv3-dev`).

## Contributing and security

All bug reports, pull requests, and vulnerability reports for CoBrowser belong in **this project**, not upstream Browser MCP. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report bugs and submit changes, and [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## License and Attribution

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright and modification notices.

CoBrowser is derived from [Browser MCP](https://github.com/BrowserMCP/mcp) (`BrowserMCP/mcp`, Apache-2.0) and preserves its Apache-2.0 `LICENSE`. Per Apache-2.0 and upstream's redistribution guidelines:

- **Distinct identity:** Rebranded as **CoBrowser** (`@cobrowser/*`) with its own custom icon (`apps/extension/src/assets/logo.svg`) and isolated default ports (`9110–9112`) and home directory (`~/.cobrowser`).
- **No affiliation:** CoBrowser is compatible with Browser MCP's `browser` tool workflow, but is an independent project with no affiliation with or endorsement from Browser MCP.
- **Summary of changes:** Added the unified `PageDriver` abstraction, `@cobrowser/bidi-driver` (direct W3C WebDriver BiDi client, `BiDiPolicyGuard`, tab-context correlator, and sandboxed ARIA/locator engine), `BiDiBrowserSlot`, `launch-firefox` / `--caps bidi` support, and dual-target `chrome-mv3` + `firefox-mv3` extension builds.
