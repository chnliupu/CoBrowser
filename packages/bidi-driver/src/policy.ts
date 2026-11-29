import { pairingRequiredMessage } from "@cobrowser/protocol";

/** BiDi methods unconditionally blocked across all paths (including `--caps bidi`). */
export const DENIED_BIDI_METHODS = new Set([
  "storage.getCookies",
  "storage.setCookie",
  "storage.deleteCookies",
  "browser.createUserContext",
  "browser.removeUserContext",
  "browser.close",
  "webExtension.install",
  "webExtension.uninstall",
  "session.end",
]);

const RESTRICTED_SCHEMES = new Set([
  "about:",
  "chrome:",
  "moz-extension:",
  "chrome-extension:",
  "resource:",
  "jar:",
  "wyciwyg:",
  "view-source:",
]);

const RESTRICTED_MOZILLA_HOSTS = new Set([
  "addons.mozilla.org",
  "accounts.firefox.com",
  "support.mozilla.org",
]);

export function getDeniedBiDiMessage(method: string): string | null {
  if (DENIED_BIDI_METHODS.has(method) || method.startsWith("storage.")) {
    return `CoBrowser doesn't allow ${method}: it reaches other sites or browser state`;
  }
  return null;
}

/**
 * Mirrors extension exposure rules for BiDi navigation & context checks.
 * Allows web origins and `about:blank`; rejects Mozilla restricted domains, browser internal schemes,
 * and `file:` unless `fileAccess` is enabled.
 */
export function isAllowedBiDiUrl(url: string, fileAccess = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (url === "about:blank" || url.startsWith("about:blank#")) {
    return true;
  }
  if (parsed.protocol === "file:") {
    return fileAccess;
  }
  if (RESTRICTED_SCHEMES.has(parsed.protocol)) {
    return false;
  }
  if (RESTRICTED_MOZILLA_HOSTS.has(parsed.hostname.toLowerCase())) {
    return false;
  }
  return true;
}

export type PolicyCheckInput = {
  connected: boolean;
  paired: boolean;
  paused: boolean;
  pairingCode?: string;
  fileAccess?: boolean;
  claimedContexts: ReadonlySet<string>;
  method: string;
  params?: Record<string, unknown>;
};

/**
 * Enforces CoBrowser's security invariants on the Firefox Automation Plane before every BiDi command.
 */
export class BiDiPolicyGuard {
  assertAllowed(input: PolicyCheckInput): void {
    if (!input.connected) {
      throw new Error("The Firefox extension is not connected");
    }
    if (!input.paired) {
      throw new Error(pairingRequiredMessage(input.pairingCode));
    }
    if (input.paused) {
      throw new Error(
        "The user paused CoBrowser. Ask them to click Resume in its popup",
      );
    }

    const denied = getDeniedBiDiMessage(input.method);
    if (denied) {
      throw new Error(denied);
    }

    const params = input.params ?? {};

    if (
      input.method === "browsingContext.navigate" &&
      typeof params.url === "string" &&
      !isAllowedBiDiUrl(params.url, input.fileAccess)
    ) {
      throw new Error(`CoBrowser doesn't allow navigating to ${params.url}`);
    }

    const targetContext = extractContextId(params);
    if (targetContext && !input.claimedContexts.has(targetContext)) {
      throw new Error(
        `Context ${targetContext} is not an exposed, claimed tab`,
      );
    }
  }
}

function extractContextId(params: Record<string, unknown>): string | null {
  if (typeof params.context === "string") {
    return params.context;
  }
  const target = params.target;
  if (
    target &&
    typeof target === "object" &&
    typeof (target as { context?: unknown }).context === "string"
  ) {
    return (target as { context: string }).context;
  }
  return null;
}
