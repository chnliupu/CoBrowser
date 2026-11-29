import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

import { BiDiBrowserSlot } from "./bidi-slot";
import type { ExtensionConnection } from "./extension-connection";

describe("BiDiBrowserSlot", () => {
  const servers: http.Server[] = [];
  const slots: BiDiBrowserSlot[] = [];

  afterEach(async () => {
    for (const s of slots.splice(0)) {
      await s.close();
    }
    for (const srv of servers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function startMockBiDi() {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: "/session" });
    const calls: string[] = [];

    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          id: number;
          method: string;
          params: Record<string, unknown>;
        };
        calls.push(msg.method);
        if (msg.method === "session.new") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "success",
              result: { sessionId: "ff-session-1", capabilities: {} },
            }),
          );
          return;
        }
        if (msg.method === "browsingContext.getTree") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "success",
              result: {
                contexts: [
                  {
                    context: "ff-ctx-1",
                    url: "https://example.org/",
                    children: null,
                  },
                ],
              },
            }),
          );
          return;
        }
        ws.send(
          JSON.stringify({
            id: msg.id,
            type: "success",
            result: {},
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    return {
      port: (server.address() as { port: number }).port,
      calls,
    };
  }

  function fakeExtension(overrides: Partial<ExtensionConnection> = {}) {
    return {
      open: true,
      pairingCode: null,
      state: {
        tabs: [],
        paused: false,
        pairing: "paired" as const,
      },
      request: vi.fn(async () => ({ ok: true })),
      ...overrides,
    } as unknown as ExtensionConnection;
  }

  it("claims a tab, navigates via BiDi, enforces policy, and releases on pause", async () => {
    const { port, calls } = await startMockBiDi();
    let ext = fakeExtension();
    const released: { tabId: number; reason: string }[] = [];

    const slot = new BiDiBrowserSlot({
      log: () => {},
      extension: () => ext,
      onReleased: (tabId, reason) => released.push({ tabId, reason }),
    });
    slots.push(slot);
    slot.setBidiPort(port);

    const driver = await slot.claim(10, "https://example.org/");
    expect(slot.isClaimed(10)).toBe(true);
    expect(driver.contextId).toBe("ff-ctx-1");

    await driver.goto("https://example.com/page");
    expect(calls).toContain("browsingContext.navigate");

    // Denied method blocked by BiDiPolicyGuard
    await expect(driver.sendRaw("storage.getCookies", {})).rejects.toThrow(
      /doesn't allow/,
    );

    // Pausing releases all claimed tabs
    ext = fakeExtension({
      state: { tabs: [], paused: true, pairing: "paired" },
    });
    slot.onExtensionEvent({
      type: "state",
      data: { tabs: [], paused: true, pairing: "paired" },
    });
    await vi.waitUntil(() => !slot.isClaimed(10) && released.length === 1);
    expect(released).toEqual([{ tabId: 10, reason: "paused" }]);
  });
});
