import {
  RELAY_PRODUCT,
  RELAY_PROTOCOL_VERSION,
  RelayPaths,
} from "@cobrowser/protocol";
import { Context } from "@deepseek-ai/cordis";
import type { ToolCallId } from "@deepseek-ai/dsh-llm";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolsService, { ToolArgsError } from "@deepseek-ai/dsh-tools";
import { ToolExecutionPipeline } from "@deepseek-ai/dsh-tools/pipeline";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import {
  CoBrowserToolError,
  Config,
  createCoBrowserPlugin,
  name as pluginName,
} from "./index";

type HelloInfo = {
  client: { name: string; title?: string; version?: string };
  capabilities: string[];
  extensionIds?: string[];
};

let home: string;
let root: string;
let port: number;
const cleanups: (() => Promise<void> | void)[] = [];

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return addr.port;
}

async function startFakeDaemon(
  daemonHome: string,
  daemonPort: number,
  options: { version?: string } = {},
) {
  const version = options.version ?? "2.5.0";
  const token = "test-token";
  mkdirSync(daemonHome, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(daemonHome, `daemon-${daemonPort}.json`),
    JSON.stringify({ port: daemonPort, pid: process.pid, version, token }),
    { mode: 0o600 },
  );

  const hellos: HelloInfo[] = [];
  const connections = new Set<WebSocket>();
  const wss = new WebSocketServer({ noServer: true });
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith(RelayPaths.status)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          product: RELAY_PRODUCT,
          version,
          protocol: RELAY_PROTOCOL_VERSION,
          minProtocol: RELAY_PROTOCOL_VERSION,
          pid: process.pid,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${daemonPort}`);
    if (
      url.pathname !== RelayPaths.client ||
      url.searchParams.get("token") !== token
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      connections.add(ws);
      ws.on("close", () => connections.delete(ws));
      let sessionHello: HelloInfo | null = null;
      let nextReqId = 1;
      const pendingReverse = new Map<
        number,
        {
          resolve: (value: unknown) => void;
          reject: (error: Error) => void;
        }
      >();
      const callClient = (method: string, params: unknown) =>
        new Promise<unknown>((resolve, reject) => {
          const id = nextReqId++;
          pendingReverse.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });

      ws.on("message", async (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: { commands?: string } };
          result?: unknown;
          error?: { message: string };
          client?: HelloInfo["client"];
          capabilities?: string[];
          extensionIds?: string[];
        };

        if (msg.type === "hello") {
          sessionHello = {
            client: msg.client ?? { name: "unknown" },
            capabilities: msg.capabilities ?? [],
            extensionIds: msg.extensionIds,
          };
          hellos.push(sessionHello);
          ws.send(
            JSON.stringify({
              type: "welcome",
              protocol: 1,
              version,
              sessionId: "s1",
            }),
          );
          return;
        }

        if (typeof msg.id === "number" && msg.method === undefined) {
          const pending = pendingReverse.get(msg.id);
          if (!pending) return;
          pendingReverse.delete(msg.id);
          if (msg.error) {
            pending.reject(new Error(msg.error.message));
          } else {
            pending.resolve(msg.result);
          }
          return;
        }

        if (typeof msg.id === "number" && msg.method === "tools/call") {
          const commands = msg.params?.arguments?.commands ?? "";
          const [cmd = "", ...rest] = commands.split(" ");
          const arg = rest.join(" ");
          try {
            if (cmd === "echo") {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: { content: [{ type: "text", text: arg }] },
                }),
              );
            } else if (cmd === "app") {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: `${sessionHello?.client.name} ${sessionHello?.client.title}`,
                      },
                    ],
                  },
                }),
              );
            } else if (cmd === "caps") {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: (sessionHello?.capabilities ?? []).join(","),
                      },
                    ],
                  },
                }),
              );
            } else if (cmd === "ext") {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: (sessionHello?.extensionIds ?? []).join(","),
                      },
                    ],
                  },
                }),
              );
            } else if (cmd === "read") {
              const file = (await callClient("readFile", { path: arg })) as {
                name: string;
                mimeType: string;
                base64: string;
              };
              const body = Buffer.from(file.base64, "base64").toString("utf8");
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: `${file.name} ${file.mimeType} ${body}`,
                      },
                    ],
                  },
                }),
              );
            } else if (cmd === "write") {
              const [filePath = "", ...content] = rest;
              const written = (await callClient("writeFile", {
                path: filePath,
                base64: Buffer.from(content.join(" ")).toString("base64"),
              })) as { path: string };
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [{ type: "text", text: written.path }],
                  },
                }),
              );
            } else if (cmd === "sleep") {
              await new Promise((resolve) =>
                setTimeout(resolve, Number(arg) || 100),
              );
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: { content: [{ type: "text", text: "slept" }] },
                }),
              );
            } else if (cmd === "screenshot") {
              const pngBase64 =
                Buffer.from("fake-png-bytes").toString("base64");
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      { type: "text", text: "✓ screenshot" },
                      { type: "image", data: pngBase64, mimeType: "image/png" },
                    ],
                  },
                }),
              );
            } else {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  result: {
                    content: [
                      { type: "text", text: `Unknown stub command: ${cmd}` },
                    ],
                    isError: true,
                  },
                }),
              );
            }
          } catch (error) {
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        error instanceof Error ? error.message : String(error),
                    },
                  ],
                  isError: true,
                },
              }),
            );
          }
        }
      });
    });
  });

  await new Promise<void>((resolve) =>
    server.listen(daemonPort, "127.0.0.1", resolve),
  );

  return {
    hellos,
    connections,
    close: async () => {
      for (const ws of connections) {
        ws.terminate();
      }
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "cobrowser-dsh-home-"));
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "cobrowser-dsh-root-")));
  port = await freePort();
});

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
  rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
  rmSync(root, { recursive: true, force: true });
});

async function setupHarness(config: Partial<Config> = {}) {
  const ctx = new Context();
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolsService);
  const plugin = createCoBrowserPlugin({
    version: "2.5.0",
    log: () => {},
  });
  const fiber = ctx.plugin(plugin, {
    port,
    home,
    root,
    ...config,
  });
  await fiber;
  cleanups.push(async () => {
    await fiber.dispose();
  });
  const pipeline = new ToolExecutionPipeline(ctx);
  return { ctx, fiber, plugin, pipeline };
}

async function runTool(
  pipeline: ToolExecutionPipeline,
  commands: unknown,
  options: { signal?: AbortSignal; agent?: unknown } = {},
) {
  const prep = await pipeline.prepare({
    callId: "call-1" as ToolCallId,
    name: "browser",
    arguments: { commands },
    signal: options.signal ?? new AbortController().signal,
    ...(options.agent ? { agent: options.agent as never } : {}),
  });
  if (prep.kind !== "dispatch") {
    return await pipeline.complete(prep.exec, prep);
  }
  const dispatched = await pipeline.dispatch(prep.exec);
  return await pipeline.complete(prep.exec, dispatched);
}

describe("CoBrowser DeepSeek Harness plugin (@cobrowser/dsh-plugin)", () => {
  it("resolves @cobrowser/mcp/daemon and validates Config defaults with Schemastery", () => {
    expect(pluginName).toBe("cobrowser");
    const require = createRequire(import.meta.url);
    expect(require.resolve("@cobrowser/mcp/daemon")).toMatch(
      /packages\/mcp\/dist\/daemon\.js$/,
    );

    const defaults = Config({});
    expect(defaults.capabilities).toEqual([]);
    expect(defaults.extensionIds).toEqual([]);
    expect(defaults.clientName).toBe("DeepSeek Harness");
    expect(defaults.toolCallTimeoutMs).toBeGreaterThan(0);
    expect(defaults.welcomeTimeoutMs).toBe(10_000);
    expect(defaults.startTimeoutMs).toBe(15_000);

    expect(() => Config({ port: 0 })).toThrow();
    expect(() => Config({ port: 70000 })).toThrow();
    expect(() => Config({ capabilities: ["invalid" as never] })).toThrow();
  });

  it("registers the browser tool, runs commands via the daemon, forwards extensionIds, and handles file I/O", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    writeFileSync(path.join(root, "upload.txt"), "hello-upload");

    const { ctx, pipeline } = await setupHarness({
      capabilities: ["cdp", "bidi"],
      extensionIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      clientName: "DSH Test Client",
    });

    const tool = ctx.tools.get("browser");
    expect(tool).toBeDefined();
    expect(tool?.description).toContain("cdp, bidi");
    expect(tool?.presentCall?.({ commands: "echo hi" })).toEqual({
      card: "generic",
      title: "Browser",
      kind: "execute",
      rawInput: "echo hi",
    });

    const appResult = await runTool(pipeline, "app");
    expect(appResult.isError).toBe(false);
    if (!appResult.isError) {
      expect(appResult.value).toEqual({
        text: "deepseek-harness DSH Test Client",
      });
      expect(appResult.content).toEqual([
        { type: "text", text: "deepseek-harness DSH Test Client" },
      ]);
    }

    const capsResult = await runTool(pipeline, "caps");
    expect(capsResult.isError).toBe(false);
    if (!capsResult.isError) {
      expect(capsResult.value).toEqual({ text: "cdp,bidi" });
    }

    const extResult = await runTool(pipeline, "ext");
    expect(extResult.isError).toBe(false);
    if (!extResult.isError) {
      expect(extResult.value).toEqual({
        text: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      });
    }

    const readResult = await runTool(pipeline, "read upload.txt");
    expect(readResult.isError).toBe(false);
    if (!readResult.isError) {
      expect(readResult.value).toEqual({
        text: "upload.txt text/plain hello-upload",
      });
    }

    const writeResult = await runTool(
      pipeline,
      "write out/note.txt saved-data",
    );
    expect(writeResult.isError).toBe(false);
    expect(readFileSync(path.join(root, "out/note.txt"), "utf8")).toBe(
      "saved-data",
    );
  });

  it("rejects empty commands with ToolArgsError and daemon errors with CoBrowserToolError", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    const { pipeline } = await setupHarness();

    const emptyResult = await runTool(pipeline, "   ");
    expect(emptyResult.isError).toBe(true);
    if (emptyResult.isError) {
      expect(emptyResult.error.info?.name).toBe(ToolArgsError.name);
      expect(emptyResult.error.info?.code).toBe("INVALID_ARGS");
    }

    const unknownResult = await runTool(pipeline, "nonexistent");
    expect(unknownResult.isError).toBe(true);
    if (unknownResult.isError) {
      expect(unknownResult.error.info?.name).toBe(CoBrowserToolError.name);
      expect(unknownResult.error.info?.code).toBe("COBROWSER_TOOL_ERROR");
      expect(unknownResult.error.message).toContain("Unknown stub command");
    }
  });

  it("honors exec.signal cancellation", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    const { pipeline } = await setupHarness();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);

    const result = await runTool(pipeline, "sleep 5000", {
      signal: controller.signal,
    });
    expect(result.isError).toBe(true);
    if (result.isError) {
      expect(result.error.info?.name).toBe("AbortError");
      expect(result.error.info?.code).toBe("ABORTED");
    }
  });

  it("unregisters the tool and closes the daemon session when the plugin fiber disposes", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    const { ctx, fiber, pipeline } = await setupHarness();
    expect(ctx.tools.get("browser")).toBeDefined();

    const first = await runTool(pipeline, "echo alive");
    expect(first.isError).toBe(false);
    expect(daemon.connections.size).toBe(1);

    await fiber.dispose();
    expect(ctx.tools.get("browser")).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(daemon.connections.size).toBe(0);
  });

  it("hot-reloads configuration cleanly when updated", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    const { ctx, fiber, pipeline } = await setupHarness({ capabilities: [] });
    let result = await runTool(pipeline, "caps");
    expect(result.isError).toBe(false);
    if (!result.isError) {
      expect(result.value).toEqual({ text: "" });
    }

    await fiber.update({ port, home, root, capabilities: ["bidi"] });
    expect(ctx.tools.get("browser")?.description).toContain("bidi");
    result = await runTool(pipeline, "caps");
    expect(result.isError).toBe(false);
    if (!result.isError) {
      expect(result.value).toEqual({ text: "bidi" });
    }
  });

  it("projects screenshots via attachments when available and falls back to diagnostic text otherwise", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());

    const noAttachments = await setupHarness();
    const fallbackResult = await runTool(noAttachments.pipeline, "screenshot");
    expect(fallbackResult.isError).toBe(false);
    if (!fallbackResult.isError) {
      expect(fallbackResult.content[0]).toEqual({
        type: "text",
        text: "✓ screenshot",
      });
      expect(fallbackResult.content[1]).toEqual({
        type: "text",
        text: expect.stringContaining("[image unavailable: image/png;"),
      });
    }

    const ctx = new Context();
    await ctx.plugin(SystemPrompt);
    await ctx.plugin(ToolsService);
    const savedRef = {
      attachmentId: "sha256:abc",
      mediaType: "image/png" as const,
      bytes: Buffer.from("fake-png-bytes").byteLength,
      width: 100,
      height: 80,
    };
    ctx.provide("attachments", {
      saveImages: async () => [savedRef],
    } as never);
    ctx.provide("llm", {
      resolveModelInfo: async () => ({ inputModalities: ["text", "image"] }),
    } as never);
    const plugin = createCoBrowserPlugin({ version: "2.5.0", log: () => {} });
    const fiber = ctx.plugin(plugin, { port, home, root });
    await fiber;
    cleanups.push(async () => {
      await fiber.dispose();
    });
    const pipeline = new ToolExecutionPipeline(ctx);
    const imageResult = await runTool(pipeline, "screenshot", {
      agent: {
        options: { provider: "deepseek", model: "deepseek-vl" },
        session: {
          header: { cwd: root },
          requestHeader: () => undefined,
        },
      },
    });
    expect(imageResult.isError).toBe(false);
    if (!imageResult.isError) {
      expect(imageResult.content).toEqual([
        { type: "text", text: "✓ screenshot" },
        { type: "image", attachment: savedRef },
      ]);
      expect(imageResult.value).toEqual({
        text: "✓ screenshot",
        images: [savedRef],
      });
    }
  });

  it("falls back to the agent session cwd for relative file paths when config.root is omitted", async () => {
    const daemon = await startFakeDaemon(home, port);
    cleanups.push(() => daemon.close());
    const sessionDir = path.join(root, "session-cwd");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(sessionDir, "from-session.txt"), "session-file");

    const ctx = new Context();
    await ctx.plugin(SystemPrompt);
    await ctx.plugin(ToolsService);
    const plugin = createCoBrowserPlugin({ version: "2.5.0", log: () => {} });
    const fiber = ctx.plugin(plugin, { port, home });
    await fiber;
    cleanups.push(async () => {
      await fiber.dispose();
    });
    const pipeline = new ToolExecutionPipeline(ctx);

    const readResult = await runTool(pipeline, "read from-session.txt", {
      agent: {
        options: {},
        session: {
          header: { cwd: sessionDir },
          requestHeader: () => undefined,
        },
      },
    });
    expect(readResult.isError).toBe(false);
    if (!readResult.isError) {
      expect(readResult.value).toEqual({
        text: "from-session.txt text/plain session-file",
      });
    }
  });
});
