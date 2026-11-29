# CoBrowser DeepSeek Harness Plugin (`@cobrowser/dsh-plugin`)

> [!IMPORTANT]
> **Independent Fork Notice:** `@cobrowser/dsh-plugin` is part of **CoBrowser**, a derivative fork of [Browser MCP](https://github.com/BrowserMCP/mcp) (`BrowserMCP/mcp`, Apache-2.0) with added Mozilla Firefox (WebDriver BiDi) support. CoBrowser has **no affiliation with, and is not endorsed by, Browser MCP**. Report any issues or bugs with `@cobrowser/dsh-plugin` or the CoBrowser extension to **this CoBrowser project**, not Browser MCP.

The [DeepSeek Harness (`dsh`)](https://deepseek-harness.github.io/deepseek-harness/develop/basic/) plugin bundle that exposes CoBrowser's `browser` tool to drive Chrome/Chromium and Firefox through the CoBrowser daemon (`@cobrowser/mcp`).

## Quick start

1. Build the workspace from the repository root (`pnpm install && pnpm build`) and load the CoBrowser extension in Chrome (`apps/extension/.output/chrome-mv3`) and/or Firefox (`apps/extension/.output/firefox-mv3/manifest.json`, launched with `--remote-debugging-port=9222` or `node packages/mcp/dist/index.js launch-firefox`).
2. Install the bundle into a DeepSeek Harness profile:

   ```sh
   dsh plugin --profile default add /path/to/repo/packages/dsh-plugin
   ```

   Or load it via a `--patch` overlay (`cordis.yml`) during development:

   ```yaml
   - insert:
       - id: cobrowser
         name: /path/to/repo/packages/dsh-plugin/dist/index.js
         config:
           capabilities: [cdp, bidi]
   ```

   ```sh
   pnpm dsh web --patch ./cordis.yml
   ```

3. Ask the agent to open a page. On first connection, verify the six-digit pairing code in the CoBrowser extension popup and click **Allow**.

## Configuration

Configured under the `cobrowser` plugin row in `cordis.yml` / `cordis.patch.yml` (validated with `@deepseek-ai/schemastery`):

| Option              | Default                                 | Description                                                                          |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| `capabilities`      | `[]`                                    | Optional raw protocol commands (`'cdp'`, `'bidi'`)                                   |
| `port`              | `undefined`                             | Connect to/start a daemon on this specific port (`1–65535`) instead of `9110–9112`   |
| `home`              | `COBROWSER_HOME` or `~/.cobrowser`      | CoBrowser home directory                                                             |
| `extensionIds`      | `[]`                                    | Additional allowed Chrome extension IDs (merged with `COBROWSER_EXTENSION_IDS`)      |
| `root`              | active session `cwd` or `process.cwd()` | Base directory for relative paths (`upload`, `screenshot --path`, `pdf`, `download`) |
| `clientName`        | `'DeepSeek Harness'`                    | Client label shown in the extension tab group and badge                              |
| `toolCallTimeoutMs` | `330000`                                | Timeout in ms for a `browser` tool call                                              |
| `welcomeTimeoutMs`  | `10000`                                 | Timeout in ms waiting for daemon `welcome`                                           |
| `startTimeoutMs`    | `15000`                                 | Timeout in ms waiting for a newly started daemon                                     |

## License

Apache-2.0 (see [LICENSE](../../LICENSE) and [NOTICE](../../NOTICE)).
