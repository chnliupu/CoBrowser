import { randomUUID } from "node:crypto";

import type { BiDiBrowsingContextInfo } from "@cobrowser/protocol";

export type CorrelatorClient = {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
};

export type CorrelateOptions = {
  client: CorrelatorClient;
  /** Asks the Firefox extension to set `window.__cobrowser_nonce = nonce` in the tab's MAIN world. */
  requestNonce: (tabId: number, nonce: string) => Promise<{ ok: boolean }>;
};

const NONCE_FRAG_PREFIX = "#__cobrowser=";

/**
 * Deterministic mapper between Firefox WebExtension integer `tabId` and WebDriver BiDi `browsingContext` UUID.
 */
export class TabContextCorrelator {
  private readonly tabToContext = new Map<number, string>();
  private readonly contextToTab = new Map<string, number>();

  bind(tabId: number, contextId: string): void {
    const prevCtx = this.tabToContext.get(tabId);
    if (prevCtx && prevCtx !== contextId) {
      this.contextToTab.delete(prevCtx);
    }
    const prevTab = this.contextToTab.get(contextId);
    if (prevTab !== undefined && prevTab !== tabId) {
      this.tabToContext.delete(prevTab);
    }
    this.tabToContext.set(tabId, contextId);
    this.contextToTab.set(contextId, tabId);
  }

  unbindTab(tabId: number): void {
    const ctx = this.tabToContext.get(tabId);
    if (ctx) {
      this.tabToContext.delete(tabId);
      this.contextToTab.delete(ctx);
    }
  }

  unbindContext(contextId: string): void {
    const tabId = this.contextToTab.get(contextId);
    if (tabId !== undefined) {
      this.contextToTab.delete(contextId);
      this.tabToContext.delete(tabId);
    }
  }

  contextForTab(tabId: number): string | undefined {
    return this.tabToContext.get(tabId);
  }

  tabForContext(contextId: string): number | undefined {
    return this.contextToTab.get(contextId);
  }

  clear(): void {
    this.tabToContext.clear();
    this.contextToTab.clear();
  }

  /**
   * Resolves and caches the BiDi `browsingContext` ID for a Firefox `tabId`:
   * 1. Cached binding if still live in `browsingContext.getTree`
   * 2. Unique fragment marker match (`#__cobrowser=<nonce>`) for newly created agent tabs
   * 3. Unique URL match among unbound top-level contexts
   * 4. One-shot ephemeral MAIN-world nonce handshake across ambiguous candidates
   */
  async correlate(
    tabId: number,
    expectedUrl: string,
    options: CorrelateOptions,
  ): Promise<string> {
    const tree = await options.client.send<{
      contexts: BiDiBrowsingContextInfo[];
    }>("browsingContext.getTree", { maxDepth: 0 });
    const topContexts = tree.contexts ?? [];
    const liveIds = new Set(topContexts.map((c) => c.context));

    const cached = this.tabToContext.get(tabId);
    if (cached && liveIds.has(cached)) {
      return cached;
    }
    if (cached) {
      this.unbindTab(tabId);
    }

    const unbound = topContexts.filter((c) => {
      const owner = this.contextToTab.get(c.context);
      return owner === undefined || owner === tabId;
    });

    // Fast path: unique creation fragment `#__cobrowser=<nonce>`
    const fragIdx = expectedUrl.indexOf(NONCE_FRAG_PREFIX);
    if (fragIdx !== -1) {
      const marker = expectedUrl.slice(fragIdx);
      const fragMatches = unbound.filter((c) => c.url.endsWith(marker));
      if (fragMatches.length === 1) {
        this.bind(tabId, fragMatches[0]!.context);
        return fragMatches[0]!.context;
      }
    }

    // URL match among unbound top-level contexts
    const urlMatches = unbound.filter(
      (c) => normalizeForMatch(c.url) === normalizeForMatch(expectedUrl),
    );
    if (urlMatches.length === 1) {
      this.bind(tabId, urlMatches[0]!.context);
      return urlMatches[0]!.context;
    }

    const candidates = urlMatches.length > 0 ? urlMatches : unbound;
    if (candidates.length === 0) {
      throw new Error(`No live Firefox browsingContext found for tab ${tabId}`);
    }

    // Ambiguous case: 1-shot ephemeral MAIN-world nonce handshake
    const nonce = randomUUID();
    const injected = await options.requestNonce(tabId, nonce);
    if (!injected.ok) {
      throw new Error(
        `Couldn't inject correlation nonce into tab ${tabId} (page may not be scriptable)`,
      );
    }

    for (const candidate of candidates) {
      const res = await options.client
        .send<{
          type?: string;
          result?: { type?: string; value?: unknown };
        }>("script.callFunction", {
          functionDeclaration: `(expected) => {
            const val = globalThis.__cobrowser_nonce;
            if (val === expected) {
              delete globalThis.__cobrowser_nonce;
              return true;
            }
            return false;
          }`,
          target: { context: candidate.context },
          arguments: [{ type: "string", value: nonce }],
          awaitPromise: false,
        })
        .catch(() => null);

      if (res?.type === "success" && res.result?.value === true) {
        this.bind(tabId, candidate.context);
        return candidate.context;
      }
    }

    throw new Error(
      `Could not correlate Firefox tab ${tabId} (${expectedUrl}) to any BiDi browsingContext`,
    );
  }
}

function normalizeForMatch(url: string): string {
  return url.replace(/#.*$/, "");
}
