# Security

> [!IMPORTANT]
> **CoBrowser** is an independent fork of [Browser MCP](https://github.com/BrowserMCP/mcp) (Apache-2.0) with **no affiliation with Browser MCP**. Do **not** report security vulnerabilities in CoBrowser or its extension to Browser MCP (`BrowserMCP/mcp` or `browsermcp.io`). Report all CoBrowser issues to **this project**.

CoBrowser drives your own signed-in browsers (Chrome/Chromium and Firefox), so we take security reports about it seriously.

## Reporting a vulnerability

Please report vulnerabilities privately to **this CoBrowser repository's maintainers**, not in a public issue and not to the upstream Browser MCP project:

- Open a **private security advisory** via the **Security** tab of this repository (when hosted on GitHub), or
- Contact the CoBrowser repository maintainers directly if private advisories are not yet enabled.

Include what you found, how to reproduce it (the versions of `@cobrowser/mcp` and the CoBrowser extension, your browser and operating system), and what an attacker could do with it.

## What counts

The parts of CoBrowser that decide who can drive your browser:

- **Pairing and the connection**: anything that lets a web page, another local user, or another program on your computer control the browser without you clicking **Allow** after checking the six-digit code, or that gets past the daemon only listening on `127.0.0.1` (`Host` / `Origin` checks for `chrome-extension://` and `moz-extension://<uuid>`).
- **The extension's own rules**: reaching incognito/private windows unless you explicitly enabled Private/Incognito access for the extension, browser or extension pages, restricted domains, or tabs while **Stop** is pressed.
- **Firefox BiDi policy enforcement (`BiDiPolicyGuard`)**: bypassing the pairing, pause/Stop, exposed-tab/URL checks, or BiDi deny-list between the daemon and Firefox's `--remote-debugging-port` Remote Agent.
- **The MCP server and the daemon**: reading or writing files or running programs outside what a browser tool call should allow, and leaking page content or credentials to anyone but the AI app that asked for them.

## Supported versions

The latest build/release of `@cobrowser/mcp` and the CoBrowser extension from this repository. The server and the extension tell you when the other is too old for them, so keep both in sync.
