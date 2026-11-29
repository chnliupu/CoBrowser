# Contributing

> [!IMPORTANT]
> **CoBrowser** is an independent fork of [Browser MCP](https://github.com/BrowserMCP/mcp) (Apache-2.0) and has **no affiliation with Browser MCP**. Please file all bug reports, feature requests, and pull requests for CoBrowser in **this project**, not in the upstream Browser MCP repository.

Thanks for helping with CoBrowser. Bug reports, fixes, and improvements are welcome.

## Before you start

- **Bugs**: open an issue in **this repository** with the versions of the server (`node packages/mcp/dist/index.js --version` or `cobrowser --version`) and the extension, your browser (Chrome/Chromium or Firefox) and operating system, and the steps to reproduce it. For a security problem, follow [SECURITY.md](SECURITY.md) instead.
- **Features and larger changes**: open an issue in this repository first so we can agree on the approach. CoBrowser gives AI apps control of someone's own signed-in browser, so changes to what they can reach, to pairing, to `BiDiPolicyGuard`, or to the protocol get a careful look.

## Setting up

You need Node.js 24 or later and pnpm (`corepack enable`).

```sh
pnpm install
pnpm --filter @cobrowser/mcp exec playwright-core install chromium  # once, for the server's tests
pnpm build
```

The [README](README.md) explains how to load the Chrome and Firefox extensions and run the server you built, and [AGENTS.md](AGENTS.md) explains how the packages fit together and the conventions each follows.

## Checks

Run these before opening a pull request:

```sh
pnpm lint          # Oxlint
pnpm format        # Oxfmt (pnpm format:fix fixes it)
pnpm typecheck
pnpm test
pnpm build
```

After changing browser control, the protocol, or the daemon, also run the end-to-end smoke test, which drives a built extension through the server in headless Chromium:

```sh
pnpm smoke
```

It uses random ports and a temporary `COBROWSER_HOME`, so it never touches your own CoBrowser or Browser MCP setup.

## Pull requests

- Keep each pull request focused on a single change, with a clear title (`fix: …`, `feat: …`).
- Add or update tests next to the code (Vitest). Fix bugs with a test that fails without the fix.
- Protocol changes go into both sides at once: the daemon (`packages/mcp/src/relay/` and `packages/bidi-driver/` where applicable) and `packages/extension-core`. Browser control must not send telemetry or analytics on its own.
- Keep package dependencies clean: import only workspace `@cobrowser/*` packages and approved npm packages, and avoid adding dependencies without a clear reason.

## License

By contributing, you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), as the rest of this project is (see also [NOTICE](NOTICE)). You keep the copyright to what you wrote.
