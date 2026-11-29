import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

import { BiDiClient } from "./client";

describe("BiDiClient", () => {
  const servers: http.Server[] = [];
  const clients: BiDiClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) {
      await c.close();
    }
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  async function startMockBiDiServer() {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: "/session" });
    const received: { id: number; method: string; params: Record<string, unknown> }[] = [];

    wss.on("connection", (ws, req) => {
      // Remote Agent requires no Origin header from non-browser clients
      expect(req.headers.origin).toBeUndefined();
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as {
          id: number;
          method: string;
          params: Record<string, unknown>;
        };
        received.push(frame);
        if (frame.method === "session.new") {
          ws.send(
            JSON.stringify({
              id: frame.id,
              type: "success",
              result: { sessionId: "mock-session-1", capabilities: {} },
            }),
          );
          return;
        }
        if (frame.method === "fail.method") {
          ws.send(
            JSON.stringify({
              id: frame.id,
              type: "error",
              error: "invalid argument",
              message: "boom",
            }),
          );
          return;
        }
        if (frame.method === "emit.event") {
          ws.send(
            JSON.stringify({
              type: "event",
              method: "log.entryAdded",
              params: { text: "hello from firefox", level: "info" },
            }),
          );
        }
        ws.send(
          JSON.stringify({
            id: frame.id,
            type: "success",
            result: { echoed: frame.method },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = (server.address() as { port: number }).port;
    return { port, received };
  }

  it("connects, runs session.new, handles commands, errors, events, and close", async () => {
    const { port, received } = await startMockBiDiServer();
    const client = await BiDiClient.connect({ port });
    clients.push(client);

    expect(client.connected).toBe(true);
    expect(client.sessionId).toBe("mock-session-1");

    const ok = await client.send<{ echoed: string }>("browsingContext.getTree", {});
    expect(ok.echoed).toBe("browsingContext.getTree");

    await expect(client.send("fail.method")).rejects.toThrow(
      "invalid argument: boom",
    );

    const events: Record<string, unknown>[] = [];
    client.on("log.entryAdded", (params) => events.push(params));
    await client.send("emit.event");
    expect(events).toEqual([{ text: "hello from firefox", level: "info" }]);

    await client.close();
    expect(client.connected).toBe(false);
    expect(received.some((m) => m.method === "session.end")).toBe(true);
  });
});
