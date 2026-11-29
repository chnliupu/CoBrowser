# CoBrowser MCP Server (`@cobrowser/mcp`)

> [!IMPORTANT]
> **Independent Fork Notice:** `@cobrowser/mcp` is part of **CoBrowser**, a derivative fork of [Browser MCP](https://github.com/BrowserMCP/mcp) (`BrowserMCP/mcp`, Apache-2.0) with added Mozilla Firefox (WebDriver BiDi) support. CoBrowser has **no affiliation with, and is not endorsed by, Browser MCP**. Report any issues or bugs with `@cobrowser/mcp` or the CoBrowser extension to **this CoBrowser project**, not Browser MCP.

The MCP server (`cobrowser` / `cobrowser-mcp`) that AI apps run. It drives the user's Chrome/Chromium and Firefox browsers through the CoBrowser extension, exposing one `browser` tool.

## Quick start

CoBrowser lets AI apps such as Claude Code, Cursor, and VS Code use your browsers, logged in where you are, in tabs of their own. You need Node.js 24 or later and Chrome/Chromium and/or Firefox 139+.

1. Build the repo (`pnpm install && pnpm build` from the repository root) and load the CoBrowser extension from `apps/extension/.output/chrome-mv3` (Chrome) or `apps/extension/.output/firefox-mv3/manifest.json` (Firefox, launched with `--remote-debugging-port=9222` or `node dist/index.js launch-firefox`). See the [root README](../../README.md) for detailed steps.
2. Add the built server to your AI app's MCP config and restart the app:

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

   Pass `--caps cdp,bidi` in `args` to enable raw `cdp` (Chrome) or `bidi` (Firefox) protocol commands.

3. Ask the agent to open a page. The first time, it tells you to click **Allow** in the CoBrowser extension's popup: check that the popup's six-digit code matches the agent's, click **Allow**, and ask the agent to try again.

## Architecture

```
AI app ──stdio──▶ thin process (dist/index.js, one per AI app)          src/thin/
                    │ starts the daemon if needed; forwards tools/list and tools/call
                    ▼ ws://127.0.0.1:<port>/client?token=…   (token from ~/.cobrowser/daemon.json)
                 daemon (dist/daemon.js, one per user)                  src/daemon/
                    ├─ command engine: the browser tool                 src/commands/, src/tools/
                    │    └─ BrowserBackend (src/contracts.ts): public tab IDs   src/relay/backend.ts
                    └─ a slot per browser profile, up to 8:
                         ├─ Chrome/Chromium (`CdpBrowserSlot`)          src/relay/browser-slot.ts
                         │    ├─ Playwright connectOverCDP (/cdp?token=…&browser=<id>)
                         │    ├─ CDP bridge: fakes Browser.* / Target.* src/relay/bridge.ts
                         │    └─ extension connection (chrome.debugger) src/relay/extension-connection.ts
                         └─ Firefox (`BiDiBrowserSlot`)                 src/relay/bidi-slot.ts
                              ├─ Direct WebDriver BiDi client           @cobrowser/bidi-driver
                              │    ▼ ws://127.0.0.1:<bidiPort>/session
                              └─ extension control plane (moz-extension://)
```

- **Ports:** the daemon binds the first free port of `9110`, `9111`, and `9112` (`RELAY_PORTS`), skipping ports other programs hold (and leaving `9009–9012` untouched so official Browser MCP can run side by side). A port counts as our daemon's (so a new daemon exits and the thin processes use it) only when `daemon.json` names its port and the pid its `/cobrowser/status` reports, and its token opens `/client`; another program answering `/status` as `cobrowser` is skipped like any other. Nothing of ours uses `9009`, where legacy 0.1.x servers kill whatever listens. `--port <n>` (on the thin process, passed to the daemon) uses one port, with `daemon-<n>.json` and `daemon-<n>.log`.
- **`~/.cobrowser/`** (`0700`; `COBROWSER_HOME` overrides it): `daemon.json` (port, pid, version, token; `0600`), `identity.json` (the pairing key; `0600`, kept across restarts; written to a temp file and hard-linked into place, so daemons starting at once agree on one key), `daemon.starting.json` (written by a thin process starting or replacing the daemon, with its version), and `daemon.log` (1 MB, one rotation).
- **Relay** (`src/relay/server.ts`): loopback only, with a `Host` check against DNS rebinding. `GET /cobrowser/status` (CORS for `chrome-extension://` and `moz-extension://`), `WS /extension` (`Origin`: the allowed Chrome extension IDs, `COBROWSER_EXTENSION_IDS`, IDs in `~/.cobrowser/dev-extension-ids`, or a valid `moz-extension://<uuid>` origin), `WS /cdp` and `WS /client` (token, no browser `Origin`), and `POST /shutdown` (token).
- **Pairing:** the extension's `hello` carries a challenge; `welcome` carries the daemon's public key, a commitment to a fresh nonce for this connection, and its signature of the challenge, the commitment, and the port the extension dialed (`pairingPayload()`, `src/daemon/identity.ts`), so a program on another port can't relay the challenge to the daemon. For a key it hasn't paired with, the extension sends a nonce of its own (`pairingNonce`), the daemon reveals its nonce (`pairingReveal`, `src/relay/extension-connection.ts`), and both compute the same six-digit code (`pairingCode()`; see "Pairing" in `@cobrowser/protocol` for why the order makes it safe). Until the user clicks **Allow**, tool calls answer `"Click Allow in the CoBrowser extension's popup. The code is 482 913"` (without the code for the moment before the extension's nonce arrives).
- **The CDP bridge** (`src/relay/bridge.ts`) announces only claimed Chrome tabs as targets (`BrowserBackend.page()` claims; `release()` detaches). It holds `Runtime.enable` until the `Page.getFrameTree` reply is delivered, passes child sessions through, re-attaches after detaches other than `canceled_by_user`, `paused`, and `not_allowed`, and counts domain enables per session so a raw `cdp` session can't disable Playwright's.
- **Firefox BiDi slot** (`src/relay/bidi-slot.ts`, `@cobrowser/bidi-driver`): pairs the Firefox MV3 extension control plane (`moz-extension://` over `/extension`) with a direct W3C WebDriver BiDi connection to Firefox's Remote Agent (`ws://127.0.0.1:<bidiPort>/session`), enforced on every call by `BiDiPolicyGuard` (pairing, pause/Stop, exposed tab/URL checks, and BiDi deny-list).
- **Hidden tabs** (`src/commands/hidden-tabs.ts`, from `spikes/hidden-tabs/RESULTS.md`): agents' tabs are background tabs, which Chrome doesn't render. Playwright connects with `noDefaults: true`, so its overrides stay off the user's tabs, and the engine turns on `Emulation.setFocusEmulationEnabled` for each tab it claims. Before mouse and keyboard input and screenshots it checks `document.visibilityState`, turns emulation on again if needed, and otherwise fails: input sent to a hidden tab hangs and lands later, and its screenshots are blank.
- **Reconnecting:** right after the daemon starts or a browser disconnects (a service worker or event page restart), a call waits up to 10 s for it to come back (a call on another browser's tab doesn't wait), and sessions keep their tabs meanwhile.
- **Several browsers** (`src/relay/backend.ts`, `browser-slot.ts`, `bidi-slot.ts`): the daemon connects up to `MAX_BROWSERS` (8) browser profiles (Chrome/Chromium and Firefox together) at once and refuses one more with `anotherBrowser`. Each gets a slot of its own. A slot outlives its connection: a browser that reconnects lands in its old one, told apart by `hello.browserId` (a random ID the extension keeps per profile) or, from older extensions, by user agent and window IDs. The daemon remembers up to 16 browsers, forgetting the one away longest. Browser tab IDs mean something only within one browser, so the backend issues the public IDs agents see (reusing the browser's ID unless another browser already uses that number, in which case it assigns a spare ID above 100000), and retires IDs whose URL changed across a browser restart. Each browser is named by the label the user gave it in the popup (`state.label`, sent only to a paired daemon), else `Chrome`, `Firefox`, `Chrome 2`… by the daemon.
- **Timeouts:** requests to the extension 30 s (`cdp` 5 min, since Playwright times those itself), RPC between the thin process and the daemon 30 s, and `tools/call` 5 min in the daemon (the thin process waits 30 s more); the thin process waits 10 s for `welcome`.
- **Versions:** a thin process newer than the daemon asks it to exit (`POST /shutdown`, answered once no call is in flight) and starts its own; an older one uses the newer daemon, and while `daemon.starting.json` says a newer one is starting (for 15 s), waits for it rather than start its own. The daemon exits 10 minutes after its last session leaves; thin processes start a new one on their next call.
- **Files:** the daemon asks the thin process to read uploads and write screenshots, PDFs, and downloads. Any path on the machine works, with the permissions of the user running the AI app: `~` is the home directory, and relative paths resolve against the first of the AI app's MCP roots (its working directory when the client has none). Nothing limits which files a page-injected agent could upload, or which files `screenshot --path`, `pdf`, and `download` could overwrite, so treat pages you let agents browse as able to read any file the user can read and overwrite any file the user can write.

## Development

- `pnpm build` builds `dist/index.js` (the `bin`) and `dist/daemon.js`; `pnpm watch` rebuilds on changes.
- Run by hand: `node dist/index.js --port 9333` in an MCP client (or the inspector below), with the extension's port set to 9333. `node dist/daemon.js --port 9333 --stderr` runs a daemon in the foreground. Use `COBROWSER_HOME=$(mktemp -d)` to keep it apart from your real daemon.
- Launch Firefox for BiDi: `node dist/index.js launch-firefox --port 9222`.
- A dev build of the Chrome extension with a custom key has its own ID per checkout: put the ID on a line of `~/.cobrowser/dev-extension-ids` (`#` starts a comment; the daemon reads the file when an unknown extension connects, so nothing needs restarting), or set `COBROWSER_EXTENSION_IDS=<id>` in the AI app's MCP config and reconnect the MCP server (the thin process sends it to a running daemon). When the daemon refuses an extension, tool calls name its ID and this variable. For a daemon you start by hand, set the variable on it.

### Inspector

- The client UI runs on port 9001 (the default of 5173 conflicts with the extension's Vite server)
- The MCP proxy server runs on port 9002

1. Run `pnpm build` or `pnpm watch` to build `dist/`
2. Run `pnpm inspector` to start the inspector
3. Navigate to `http://localhost:9001?proxyPort=9002` to open the inspector UI
4. Click the `Connect` button to run `dist/index.js` and start the MCP server

## Testing

`pnpm test` (Vitest). Tests never use ports `9009–9012` or `9110–9112`, `~/.browsermcp`, or `~/.cobrowser`: they take random ports and a temp `COBROWSER_HOME`, and stop only the daemons they started.

- `src/relay/server.test.ts`, `bridge.test.ts`, `bidi-slot.test.ts`: relay endpoints and checks, CDP bridge, and Firefox BiDi slot.
- `src/relay/backend.test.ts`, `integration.test.ts`: real Playwright through the bridge, with real headless Chromium standing in for the extension (pairing, several browsers at once, iframes, release and re-claim, a raw CDP session, Stop and Cancel, disconnects).
- `src/daemon/daemon.test.ts`, `src/thin/*.test.ts`: the daemon in-process and as real processes (started on demand, two thin processes at once, version replacement, idle exit, a killed daemon, ports held by other programs, relative file paths and MCP roots).
- End to end, with the real extension: `pnpm --filter @cobrowser/extension smoke` (`@cobrowser/extension`'s `scripts/smoke-browser-control.ts`), which builds this package and runs `dist/index.js` over stdio.

Helpers in `src/testing/` for other tests:

- `FakeChromium.launch()` and `FakeExtension.connect({ port, chromium, pairing? })` (`fake-extension.ts`): headless Chromium driven over a raw CDP socket, speaking the extension's protocol (`attach`, `cdp` with child sessions, `createTab`, `groupTab`…; events, state, `tabOpened`), plus the user's actions (`openTab()`, `allow()`, `pause()`, `cancel()`, `assign()`, `disconnect()`).
- `startTestBackend()` (`test-backend.ts`): a relay and `RelayBackend` on a random port, a `BrowserBackend` for engine tests.
- `startFixtureServer(pages)` (`fixture-server.ts`): test pages on `127.0.0.1` and, for cross-site iframes, `localhost`.
- `createStubEngine` and the stub daemon (`stub-engine.ts`, `stub-daemon.ts`, built by `global-setup.ts` and passed to tests as `inject("stubDaemon")`).

## License

Apache-2.0 (see [LICENSE](../../LICENSE) and [NOTICE](../../NOTICE)). Derived from [Browser MCP](https://github.com/BrowserMCP/mcp), with no affiliation or endorsement.
