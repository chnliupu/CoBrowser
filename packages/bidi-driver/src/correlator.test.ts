import { describe, expect, it, vi } from "vitest";

import { type CorrelatorClient, TabContextCorrelator } from "./correlator";

describe("TabContextCorrelator", () => {
  it("resolves newly created tabs via unique fragment marker", async () => {
    const correlator = new TabContextCorrelator();
    const client: CorrelatorClient = {
      send: vi.fn(async (method: string) => {
        if (method === "browsingContext.getTree") {
          return {
            contexts: [
              { context: "ctx-1", url: "https://example.com", children: null },
              {
                context: "ctx-2",
                url: "about:blank#__cobrowser=abc-123",
                children: null,
              },
            ],
          };
        }
        return {};
      }) as CorrelatorClient["send"],
    };

    const requestNonce = vi.fn(async () => ({ ok: true }));
    const ctx = await correlator.correlate(42, "about:blank#__cobrowser=abc-123", {
      client,
      requestNonce,
    });
    expect(ctx).toBe("ctx-2");
    expect(requestNonce).not.toHaveBeenCalled();
    expect(correlator.tabForContext("ctx-2")).toBe(42);
  });

  it("resolves unique URL matches without injecting a nonce", async () => {
    const correlator = new TabContextCorrelator();
    const client: CorrelatorClient = {
      send: vi.fn(async () => ({
        contexts: [
          { context: "ctx-a", url: "https://a.example/", children: null },
          { context: "ctx-b", url: "https://b.example/", children: null },
        ],
      })) as CorrelatorClient["send"],
    };
    const requestNonce = vi.fn(async () => ({ ok: true }));
    const ctx = await correlator.correlate(7, "https://b.example/", {
      client,
      requestNonce,
    });
    expect(ctx).toBe("ctx-b");
    expect(requestNonce).not.toHaveBeenCalled();
  });

  it("disambiguates duplicate URLs via ephemeral MAIN-world nonce handshake", async () => {
    const correlator = new TabContextCorrelator();
    let activeNonce = "";
    const requestNonce = vi.fn(async (_tabId: number, nonce: string) => {
      activeNonce = nonce;
      return { ok: true };
    });

    const client: CorrelatorClient = {
      send: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        if (method === "browsingContext.getTree") {
          return {
            contexts: [
              { context: "ctx-dup-1", url: "https://same.example/", children: null },
              { context: "ctx-dup-2", url: "https://same.example/", children: null },
            ],
          };
        }
        if (method === "script.callFunction") {
          const target = (params as { target: { context: string } }).target;
          const arg = (params as { arguments: [{ value: string }] }).arguments[0]!
            .value;
          const match = target.context === "ctx-dup-2" && arg === activeNonce;
          return { type: "success", result: { type: "boolean", value: match } };
        }
        return {};
      }) as CorrelatorClient["send"],
    };

    const ctx = await correlator.correlate(99, "https://same.example/", {
      client,
      requestNonce,
    });
    expect(ctx).toBe("ctx-dup-2");
    expect(requestNonce).toHaveBeenCalledTimes(1);
    expect(correlator.contextForTab(99)).toBe("ctx-dup-2");
  });
});
