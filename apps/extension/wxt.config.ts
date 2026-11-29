import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

import { EXTENSION_KEY } from "./extension-key";

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ["@wxt-dev/module-react", "@wxt-dev/auto-icons"],
  srcDir: "src",
  manifestVersion: 3,
  autoIcons: {
    // Relative to `srcDir`
    baseIconPath: "assets/logo.svg",
  },
  // Building doesn't open a browser: load `.output/chrome-mv3` or `.output/firefox-mv3`
  webExt: { disabled: true },
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: ({ browser }) => {
    const isFirefox = browser === "firefox";
    return {
      name: "CoBrowser",
      description:
        "Unified Chrome & Firefox browser automation for AI agents — built on Browser MCP (Apache-2.0)",
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: "cobrowser@cobrowser.dev",
                strict_min_version: "139.0",
              },
            },
            // Override Firefox MV3's default CSP (`script-src 'self'; upgrade-insecure-requests;`) so `ws://127.0.0.1:<port>` is not upgraded to `wss://`
            content_security_policy: {
              extension_pages:
                "script-src 'self'; object-src 'self'; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*;",
            },
          }
        : {
            key: EXTENSION_KEY,
          }),
      host_permissions: ["<all_urls>"],
      permissions: isFirefox
        ? [
            "alarms",
            "scripting",
            "storage",
            "tabGroups",
            "tabs",
            "webNavigation",
          ]
        : [
            "alarms",
            "debugger",
            "scripting",
            "storage",
            "tabGroups",
            "tabs",
            "webNavigation",
          ],
      commands: {
        _execute_action: { suggested_key: { default: "Alt+J" } },
      },
    };
  },
});
