import { describe, expect, it } from "vitest";

import {
  BiDiPolicyGuard,
  DENIED_BIDI_METHODS,
  getDeniedBiDiMessage,
  isAllowedBiDiUrl,
} from "./policy";

describe("BiDiPolicyGuard", () => {
  const guard = new BiDiPolicyGuard();
  const base = {
    connected: true,
    paired: true,
    paused: false,
    claimedContexts: new Set(["ctx-1"]),
  };

  it("allows valid commands on a claimed context when connected, paired, and not paused", () => {
    expect(() =>
      guard.assertAllowed({
        ...base,
        method: "browsingContext.navigate",
        params: { context: "ctx-1", url: "https://example.com" },
      }),
    ).not.toThrow();

    expect(() =>
      guard.assertAllowed({
        ...base,
        method: "script.callFunction",
        params: { target: { context: "ctx-1", sandbox: "__cobrowser_agent" } },
      }),
    ).not.toThrow();
  });

  it("rejects when disconnected, unpaired, or paused", () => {
    expect(() =>
      guard.assertAllowed({
        ...base,
        connected: false,
        method: "browsingContext.reload",
        params: { context: "ctx-1" },
      }),
    ).toThrow(/not connected/);

    expect(() =>
      guard.assertAllowed({
        ...base,
        paired: false,
        pairingCode: "123 456",
        method: "browsingContext.reload",
        params: { context: "ctx-1" },
      }),
    ).toThrow(/123 456/);

    expect(() =>
      guard.assertAllowed({
        ...base,
        paused: true,
        method: "browsingContext.reload",
        params: { context: "ctx-1" },
      }),
    ).toThrow(/paused CoBrowser/);
  });

  it("blocks every method in DENIED_BIDI_METHODS and storage.*", () => {
    for (const method of DENIED_BIDI_METHODS) {
      expect(getDeniedBiDiMessage(method)).toContain("doesn't allow");
      expect(() =>
        guard.assertAllowed({
          ...base,
          method,
          params: { context: "ctx-1" },
        }),
      ).toThrow(/doesn't allow/);
    }
    expect(getDeniedBiDiMessage("storage.customMethod")).toContain(
      "doesn't allow",
    );
  });

  it("rejects navigation to restricted schemes or Mozilla domains", () => {
    for (const url of [
      "about:config",
      "about:debugging",
      "chrome://browser/content/browser.xhtml",
      "moz-extension://1234/popup.html",
      "resource://gre/modules/AppConstants.sys.mjs",
      "jar:file:///foo.zip!/bar",
      "view-source:https://example.com",
      "https://addons.mozilla.org/en-US/firefox/",
      "https://accounts.firefox.com/signin",
      "https://support.mozilla.org/",
      "file:///etc/passwd",
    ]) {
      expect(isAllowedBiDiUrl(url, false)).toBe(false);
      expect(() =>
        guard.assertAllowed({
          ...base,
          method: "browsingContext.navigate",
          params: { context: "ctx-1", url },
        }),
      ).toThrow(/doesn't allow navigating/);
    }

    expect(isAllowedBiDiUrl("about:blank")).toBe(true);
    expect(isAllowedBiDiUrl("about:blank#__cobrowser=123")).toBe(true);
    expect(isAllowedBiDiUrl("file:///tmp/test.html", true)).toBe(true);
  });

  it("rejects commands targeting unclaimed contexts", () => {
    expect(() =>
      guard.assertAllowed({
        ...base,
        method: "browsingContext.reload",
        params: { context: "ctx-other" },
      }),
    ).toThrow(/not an exposed, claimed tab/);

    expect(() =>
      guard.assertAllowed({
        ...base,
        method: "script.callFunction",
        params: { target: { context: "ctx-other" } },
      }),
    ).toThrow(/not an exposed, claimed tab/);
  });
});
