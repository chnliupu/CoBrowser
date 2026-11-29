import WebSocket from "ws";

import {
  DEFAULT_FIREFOX_BIDI_PORT,
  type BiDiCommand,
  type BiDiMessage,
} from "@cobrowser/protocol";

export type BiDiClientOptions = {
  port?: number;
  host?: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  log?: (...args: unknown[]) => void;
};

type PendingCommand = {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type BiDiEventListener = (
  params: Record<string, unknown>,
  method: string,
) => void;

/**
 * Direct W3C WebDriver BiDi WebSocket JSON-RPC client.
 * Connects straight to Firefox Remote Agent (`ws://127.0.0.1:<port>/session` with no Origin header).
 */
export class BiDiClient {
  private nextId = 1;
  private pending = new Map<number, PendingCommand>();
  private listeners = new Map<string, Set<BiDiEventListener>>();
  private closeListeners = new Set<() => void>();
  private isClosed = false;
  readonly sessionId: string;

  private constructor(
    private readonly ws: WebSocket,
    sessionId: string,
    private readonly defaultTimeoutMs: number,
    private readonly log: (...args: unknown[]) => void,
  ) {
    this.sessionId = sessionId;
    ws.on("message", (data) => this.onMessage(data.toString()));
    ws.on("close", () => this.handleClose());
    ws.on("error", (error) => {
      this.log("BiDi WebSocket error:", error.message);
    });
  }

  get connected(): boolean {
    return !this.isClosed && this.ws.readyState === WebSocket.OPEN;
  }

  /** Connects to Firefox Remote Agent and initializes a WebDriver BiDi session via `session.new`. */
  static async connect(options: BiDiClientOptions = {}): Promise<BiDiClient> {
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? DEFAULT_FIREFOX_BIDI_PORT;
    const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    const commandTimeoutMs = options.commandTimeoutMs ?? 30_000;
    const log = options.log ?? (() => {});

    const ws = new WebSocket(`ws://${host}:${port}/session`, {
      perMessageDeflate: false,
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(
          new Error(
            `Timed out connecting to Firefox WebDriver BiDi on ${host}:${port}`,
          ),
        );
      }, connectTimeoutMs);

      ws.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    const client = new BiDiClient(ws, "", commandTimeoutMs, log);
    try {
      const result = await client.send<{ sessionId?: string }>(
        "session.new",
        { capabilities: {} },
        connectTimeoutMs,
      );
      (client as { sessionId: string }).sessionId = result.sessionId ?? "";
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  /** Sends a WebDriver BiDi JSON-RPC command and awaits its result. */
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<T> {
    if (!this.connected) {
      return Promise.reject(new Error("WebDriver BiDi session is not connected"));
    }
    const id = this.nextId++;
    const command: BiDiCommand = { id, method, params };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`BiDi command ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (result: Record<string, unknown>) => void,
        reject,
        timer,
      });
      this.ws.send(JSON.stringify(command), (err) => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
            reject(err);
          }
        }
      });
    });
  }

  async subscribe(events: string[], contexts?: string[]): Promise<void> {
    await this.send("session.subscribe", {
      events,
      ...(contexts ? { contexts } : {}),
    });
  }

  async unsubscribe(events: string[], contexts?: string[]): Promise<void> {
    await this.send("session.unsubscribe", {
      events,
      ...(contexts ? { contexts } : {}),
    });
  }

  on(method: string, listener: BiDiEventListener): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) {
        this.listeners.delete(method);
      }
    };
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.isClosed) {
      return;
    }
    if (this.ws.readyState === WebSocket.OPEN && this.sessionId) {
      await this.send("session.end", {}, 1500).catch(() => {});
    }
    this.handleClose();
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close();
    }
  }

  private onMessage(raw: string) {
    let message: BiDiMessage;
    try {
      message = JSON.parse(raw) as BiDiMessage;
    } catch {
      return;
    }
    if ("id" in message && typeof message.id === "number") {
      const entry = this.pending.get(message.id);
      if (!entry) {
        return;
      }
      clearTimeout(entry.timer);
      this.pending.delete(message.id);
      if (message.type === "error") {
        entry.reject(new Error(`${message.error}: ${message.message}`));
      } else {
        entry.resolve(message.result ?? {});
      }
      return;
    }
    if (message.type === "event") {
      for (const listener of this.listeners.get(message.method) ?? []) {
        listener(message.params ?? {}, message.method);
      }
      for (const listener of this.listeners.get("*") ?? []) {
        listener(message.params ?? {}, message.method);
      }
    }
  }

  private handleClose() {
    if (this.isClosed) {
      return;
    }
    this.isClosed = true;
    const error = new Error("WebDriver BiDi connection closed");
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    for (const listener of this.closeListeners) {
      listener();
    }
  }
}
