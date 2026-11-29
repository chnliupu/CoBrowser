import type { BiDiBrowsingContextInfo, BiDiRemoteValue } from "@cobrowser/protocol";

import type { BiDiClient } from "./client";
import {
  ARIA_SNAPSHOT_FN,
  CURSOR_HIDE_FN,
  CURSOR_MOVE_FN,
  DOWNLOAD_IN_PAGE_FN,
  FILL_ELEMENT_FN,
  RESOLVE_TARGET_FN,
  type AriaSnapshotNode,
  type ResolvedElementInfo,
  SCROLL_FN,
  SELECT_OPTION_FN,
  type SerializedTarget,
} from "./injected/scripts";
import { resolveKeyCombo } from "./key-map";
import type { BiDiPolicyGuard } from "./policy";

export const BIDI_SANDBOX = "__cobrowser_agent";

export type BiDiConsoleEntry = {
  type: string;
  text: string;
  location?: string;
  seq: number;
};

export type BiDiRequestEntry = {
  id: number;
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  status?: number;
  statusText?: string;
  failure?: string;
};

export type BiDiDialogState = {
  type: string;
  message: string;
  defaultValue?: string;
};

export type BiDiPageDriverOptions = {
  contextId: string;
  client: BiDiClient;
  guard: BiDiPolicyGuard;
  isAllowed: () => {
    connected: boolean;
    paired: boolean;
    paused: boolean;
    pairingCode?: string;
    fileAccess?: boolean;
    claimedContexts: ReadonlySet<string>;
  };
};

/**
 * WebDriver BiDi implementation of page-level automation for one claimed Firefox tab.
 */
export class BiDiPageDriver {
  readonly contextId: string;
  readonly consoleEntries: BiDiConsoleEntry[] = [];
  readonly uncaughtEntries: BiDiConsoleEntry[] = [];
  readonly requests: BiDiRequestEntry[] = [];
  dialog: BiDiDialogState | null = null;
  windowOpens = 0;

  private consoleSeq = 0;
  private requestSeq = 0;
  private requestByBiDiId = new Map<string, BiDiRequestEntry>();
  private collectors = new Set<string>();
  private rawSubscriptions = new Set<string>();
  private rawEvents: { method: string; params: unknown }[] = [];
  private listeners: (() => void)[] = [];
  private disposed = false;

  private constructor(private readonly options: BiDiPageDriverOptions) {
    this.contextId = options.contextId;
  }

  static async create(options: BiDiPageDriverOptions): Promise<BiDiPageDriver> {
    const driver = new BiDiPageDriver(options);
    await driver.attachEvents();
    return driver;
  }

  private async attachEvents(): Promise<void> {
    const { client, contextId } = this.options;
    await client
      .subscribe(
        [
          "log.entryAdded",
          "network.beforeRequestSent",
          "network.responseCompleted",
          "network.fetchError",
          "browsingContext.userPromptOpened",
          "browsingContext.userPromptClosed",
          "browsingContext.contextCreated",
        ],
        [contextId],
      )
      .catch(() => {});

    this.listeners.push(
      client.on("log.entryAdded", (params) => {
        const source = params.source as { context?: string } | undefined;
        if (source?.context && source.context !== contextId) return;
        const level = String(params.level ?? "info");
        const text = String(params.text ?? "");
        const type = String(params.type ?? "console");
        const stack = params.stackTrace as
          | { callFrames?: { url?: string; lineNumber?: number }[] }
          | undefined;
        const frame = stack?.callFrames?.[0];
        const location = frame?.url
          ? `${frame.url}:${(frame.lineNumber ?? 0) + 1}`
          : undefined;
        if (location && /\/favicon\.ico(\?|$)/.test(location)) return;
        if (type === "javascript") {
          this.uncaughtEntries.push({
            type: "uncaught",
            text,
            location,
            seq: ++this.consoleSeq,
          });
          if (this.uncaughtEntries.length > 500) this.uncaughtEntries.shift();
          return;
        }
        this.consoleEntries.push({
          type: level === "warn" ? "warning" : level,
          text,
          location,
          seq: ++this.consoleSeq,
        });
        if (this.consoleEntries.length > 500) this.consoleEntries.shift();
      }),
      client.on("network.beforeRequestSent", (params) => {
        if (params.context !== contextId) return;
        const req = params.request as {
          request?: string;
          url?: string;
          method?: string;
        };
        if (!req?.request) return;
        const entry: BiDiRequestEntry = {
          id: ++this.requestSeq,
          requestId: req.request,
          url: req.url ?? "",
          method: req.method ?? "GET",
          resourceType: String(params.initiator ? "other" : "document"),
        };
        this.requestByBiDiId.set(req.request, entry);
        this.requests.push(entry);
        if (this.requests.length > 500) {
          const dropped = this.requests.shift();
          if (dropped) this.requestByBiDiId.delete(dropped.requestId);
        }
      }),
      client.on("network.responseCompleted", (params) => {
        if (params.context !== contextId) return;
        const resp = params.response as {
          request?: string;
          status?: number;
          statusText?: string;
          mimeType?: string;
        };
        const reqObj = params.request as { request?: string } | undefined;
        const reqId = reqObj?.request ?? resp?.request;
        const entry = reqId ? this.requestByBiDiId.get(reqId) : undefined;
        if (entry && resp) {
          entry.status = resp.status;
          entry.statusText = resp.statusText;
          if (resp.mimeType?.startsWith("image/")) entry.resourceType = "image";
          else if (resp.mimeType?.includes("css")) entry.resourceType = "stylesheet";
          else if (resp.mimeType?.includes("javascript")) entry.resourceType = "script";
          else if (resp.mimeType?.includes("font")) entry.resourceType = "font";
        }
      }),
      client.on("network.fetchError", (params) => {
        if (params.context !== contextId) return;
        const reqObj = params.request as { request?: string } | undefined;
        const entry = reqObj?.request
          ? this.requestByBiDiId.get(reqObj.request)
          : undefined;
        if (entry) {
          entry.failure = String(params.errorText ?? "failed");
        }
      }),
      client.on("browsingContext.userPromptOpened", (params) => {
        if (params.context !== contextId) return;
        this.dialog = {
          type: String(params.type ?? "alert"),
          message: String(params.message ?? ""),
          defaultValue:
            typeof params.defaultValue === "string"
              ? params.defaultValue
              : undefined,
        };
      }),
      client.on("browsingContext.userPromptClosed", (params) => {
        if (params.context !== contextId) return;
        this.dialog = null;
      }),
      client.on("browsingContext.contextCreated", (params) => {
        if (params.originalOpener === contextId) {
          this.windowOpens++;
        }
      }),
      client.on("*", (params, method) => {
        if (this.rawSubscriptions.has(method)) {
          this.rawEvents.push({ method, params });
          if (this.rawEvents.length > 500) this.rawEvents.shift();
        }
      }),
    );
  }

  private async guardedSend<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    if (this.disposed) {
      throw new Error("BiDiPageDriver has been disposed");
    }
    this.options.guard.assertAllowed({
      ...this.options.isAllowed(),
      method,
      params,
    });
    return await this.options.client.send<T>(method, params);
  }

  private async callSandbox<T>(
    functionDeclaration: string,
    args: BiDiRemoteValue[] = [],
    contextId = this.contextId,
    awaitPromise = false,
  ): Promise<T> {
    const res = await this.guardedSend<{
      type?: string;
      result?: BiDiRemoteValue;
      exceptionDetails?: { text?: string };
    }>("script.callFunction", {
      functionDeclaration,
      target: { context: contextId, sandbox: BIDI_SANDBOX },
      arguments: args,
      awaitPromise,
    });
    if (res.type === "exception") {
      throw new Error(res.exceptionDetails?.text ?? "Script evaluation failed");
    }
    return decodeRemoteValue(res.result) as T;
  }

  async url(): Promise<string> {
    const tree = await this.guardedSend<{ contexts: BiDiBrowsingContextInfo[] }>(
      "browsingContext.getTree",
      { root: this.contextId, maxDepth: 0 },
    );
    return tree.contexts?.[0]?.url ?? "";
  }

  async title(): Promise<string> {
    return await this.callSandbox<string>(`() => document.title || ""`);
  }

  async goto(url: string): Promise<void> {
    await this.guardedSend("browsingContext.navigate", {
      context: this.contextId,
      url,
      wait: "complete",
    });
  }

  async goBack(): Promise<void> {
    await this.guardedSend("browsingContext.traverseHistory", {
      context: this.contextId,
      delta: -1,
    });
  }

  async goForward(): Promise<void> {
    await this.guardedSend("browsingContext.traverseHistory", {
      context: this.contextId,
      delta: 1,
    });
  }

  async reload(): Promise<void> {
    await this.guardedSend("browsingContext.reload", {
      context: this.contextId,
      wait: "complete",
    });
  }

  async takeSnapshot(): Promise<AriaSnapshotNode[]> {
    const tree = await this.guardedSend<{ contexts: BiDiBrowsingContextInfo[] }>(
      "browsingContext.getTree",
      { root: this.contextId },
    );
    const rootInfo = tree.contexts?.[0];
    const rootNodes = await this.callSandbox<AriaSnapshotNode[]>(
      ARIA_SNAPSHOT_FN,
      [{ type: "string", value: "" }],
      this.contextId,
    );

    const childContexts = rootInfo?.children ?? [];
    if (childContexts.length === 0) {
      return rootNodes;
    }

    let frameIdx = 0;
    const stitch = async (nodes: AriaSnapshotNode[]): Promise<void> => {
      for (const node of nodes) {
        if (node.role === "iframe" && childContexts[frameIdx]) {
          const childCtx = childContexts[frameIdx]!;
          frameIdx++;
          const prefix = `f${frameIdx}`;
          const childTree = await this.callSandbox<AriaSnapshotNode[]>(
            ARIA_SNAPSHOT_FN,
            [{ type: "string", value: prefix }],
            childCtx.context,
          ).catch(() => []);
          node.children = childTree;
          delete node.__frameUrl;
          delete node.__frameName;
        }
        if (node.children) {
          await stitch(node.children);
        }
      }
    };
    await stitch(rootNodes);
    return rootNodes;
  }

  async resolveTarget(
    target: SerializedTarget,
    options: {
      requireSingle?: boolean;
      checkActionable?: boolean;
      scrollIntoView?: boolean;
    } = {},
  ): Promise<ResolvedElementInfo> {
    return await this.callSandbox<ResolvedElementInfo>(RESOLVE_TARGET_FN, [
      encodeValue(target),
      encodeValue(options),
    ]);
  }

  async click(
    target: SerializedTarget,
    opts: { double?: boolean; button?: "left" | "middle" | "right" } = {},
  ): Promise<void> {
    const info = await this.resolveTarget(target, {
      requireSingle: true,
      checkActionable: true,
      scrollIntoView: true,
    });
    assertActionable(info);
    const x = Math.round(info.x!);
    const y = Math.round(info.y!);
    await this.callSandbox(CURSOR_MOVE_FN, [
      { type: "number", value: x },
      { type: "number", value: y },
    ]);

    const button =
      opts.button === "right" ? 2 : opts.button === "middle" ? 1 : 0;
    const clicks = opts.double ? 2 : 1;
    const actions: Record<string, unknown>[] = [
      { type: "pointerMove", x, y, origin: "viewport" },
    ];
    for (let i = 0; i < clicks; i++) {
      actions.push({ type: "pointerDown", button });
      actions.push({ type: "pointerUp", button });
    }
    await this.guardedSend("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions,
        },
      ],
    });
  }

  async hover(target: SerializedTarget): Promise<void> {
    const info = await this.resolveTarget(target, {
      requireSingle: true,
      scrollIntoView: true,
    });
    assertActionable(info);
    const x = Math.round(info.x!);
    const y = Math.round(info.y!);
    await this.callSandbox(CURSOR_MOVE_FN, [
      { type: "number", value: x },
      { type: "number", value: y },
    ]);
    await this.guardedSend("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [{ type: "pointerMove", x, y, origin: "viewport" }],
        },
      ],
    });
  }

  async drag(source: SerializedTarget, target: SerializedTarget): Promise<void> {
    const from = await this.resolveTarget(source, {
      requireSingle: true,
      scrollIntoView: true,
    });
    assertActionable(from);
    const to = await this.resolveTarget(target, {
      requireSingle: true,
      scrollIntoView: true,
    });
    assertActionable(to);
    const x1 = Math.round(from.x!);
    const y1 = Math.round(from.y!);
    const x2 = Math.round(to.x!);
    const y2 = Math.round(to.y!);
    const actions: Record<string, unknown>[] = [
      { type: "pointerMove", x: x1, y: y1, origin: "viewport" },
      { type: "pointerDown", button: 0 },
    ];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      actions.push({
        type: "pointerMove",
        x: Math.round(x1 + ((x2 - x1) * i) / steps),
        y: Math.round(y1 + ((y2 - y1) * i) / steps),
        origin: "viewport",
      });
    }
    actions.push({ type: "pointerUp", button: 0 });
    await this.guardedSend("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions,
        },
      ],
    });
  }

  async scroll(opts: {
    kind: "down" | "up" | "top" | "bottom" | "target";
    px?: number;
    target?: SerializedTarget;
    inContainer?: SerializedTarget;
  }): Promise<void> {
    if (opts.target) {
      const info = await this.resolveTarget(opts.target, { requireSingle: true });
      if (!info.found) throw new Error("Target not found");
    } else if (opts.inContainer) {
      const info = await this.resolveTarget(opts.inContainer, {
        requireSingle: true,
      });
      if (!info.found) throw new Error("Scroll container not found");
    }
    await this.callSandbox(SCROLL_FN, [
      encodeValue({
        kind: opts.kind,
        px: opts.px,
        inContainer: Boolean(opts.inContainer),
      }),
    ]);
  }

  async fill(
    target: SerializedTarget,
    text: string,
    opts: { submit?: boolean } = {},
  ): Promise<void> {
    const info = await this.resolveTarget(target, {
      requireSingle: true,
      scrollIntoView: true,
    });
    assertActionable(info);
    await this.callSandbox(FILL_ELEMENT_FN, [{ type: "string", value: text }]);
    if (opts.submit) {
      await this.press("Enter");
    }
  }

  async type(
    text: string,
    opts: { submit?: boolean; slowly?: boolean } = {},
  ): Promise<void> {
    const actions: Record<string, unknown>[] = [];
    for (const ch of text) {
      actions.push({ type: "keyDown", value: ch });
      actions.push({ type: "keyUp", value: ch });
      if (opts.slowly) {
        actions.push({ type: "pause", duration: 30 });
      }
    }
    if (actions.length > 0) {
      await this.guardedSend("input.performActions", {
        context: this.contextId,
        actions: [{ type: "key", id: "keyboard", actions }],
      });
    }
    if (opts.submit) {
      await this.press("Enter");
    }
  }

  async press(combo: string): Promise<void> {
    const { modifiers, key } = resolveKeyCombo(combo);
    const actions: Record<string, unknown>[] = [];
    for (const mod of modifiers) {
      actions.push({ type: "keyDown", value: mod });
    }
    actions.push({ type: "keyDown", value: key });
    actions.push({ type: "keyUp", value: key });
    for (const mod of [...modifiers].reverse()) {
      actions.push({ type: "keyUp", value: mod });
    }
    await this.guardedSend("input.performActions", {
      context: this.contextId,
      actions: [{ type: "key", id: "keyboard", actions }],
    });
  }

  async selectOption(
    target: SerializedTarget,
    values: string[],
  ): Promise<void> {
    const info = await this.resolveTarget(target, { requireSingle: true });
    assertActionable(info);
    await this.callSandbox(SELECT_OPTION_FN, [encodeValue(values)]);
  }

  async check(target: SerializedTarget, checked: boolean): Promise<void> {
    const info = await this.resolveTarget(target, {
      requireSingle: true,
      scrollIntoView: true,
    });
    assertActionable(info);
    if (Boolean(info.checked) !== checked) {
      await this.click(target);
    }
  }

  async setInputFiles(
    target: SerializedTarget,
    files: string[],
  ): Promise<void> {
    const info = await this.resolveTarget(target, { requireSingle: true });
    if (!info.found) throw new Error("Target not found");
    const res = await this.guardedSend<{
      type?: string;
      result?: BiDiRemoteValue;
    }>("script.callFunction", {
      functionDeclaration: `() => globalThis.__cobrowser_lastEl`,
      target: { context: this.contextId, sandbox: BIDI_SANDBOX },
      awaitPromise: false,
    });
    if (!res.result?.sharedId) {
      throw new Error("Could not obtain element sharedId for file upload");
    }
    await this.guardedSend("input.setFiles", {
      context: this.contextId,
      element: { sharedId: res.result.sharedId },
      files,
    });
  }

  async screenshot(
    opts: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {},
  ): Promise<Buffer> {
    await this.callSandbox(CURSOR_HIDE_FN, [{ type: "boolean", value: true }]).catch(
      () => {},
    );
    try {
      const res = await this.guardedSend<{ data: string }>(
        "browsingContext.captureScreenshot",
        {
          context: this.contextId,
          origin: opts.fullPage ? "document" : "viewport",
          format: { type: "image/jpeg", quality: 0.8 },
          ...(opts.clip ? { clip: { type: "box", ...opts.clip } } : {}),
        },
      );
      return Buffer.from(res.data, "base64");
    } finally {
      await this.callSandbox(CURSOR_HIDE_FN, [
        { type: "boolean", value: false },
      ]).catch(() => {});
    }
  }

  async pdf(opts: { landscape?: boolean } = {}): Promise<Buffer> {
    const res = await this.guardedSend<{ data: string }>(
      "browsingContext.print",
      {
        context: this.contextId,
        background: true,
        orientation: opts.landscape ? "landscape" : "portrait",
        shrinkToFit: true,
      },
    );
    return Buffer.from(res.data, "base64");
  }

  async downloadInPage(
    urlOrTarget: string | SerializedTarget,
    maxBytes: number,
  ): Promise<Record<string, unknown>> {
    let useLastEl = false;
    let url = "";
    if (typeof urlOrTarget === "string") {
      url = urlOrTarget;
    } else {
      const info = await this.resolveTarget(urlOrTarget, { requireSingle: true });
      if (!info.found) throw new Error("Target not found");
      useLastEl = true;
    }
    return await this.callSandbox<Record<string, unknown>>(
      DOWNLOAD_IN_PAGE_FN,
      [
        { type: "string", value: url },
        { type: "number", value: maxBytes },
        { type: "boolean", value: useLastEl },
      ],
      this.contextId,
      true,
    );
  }

  async evaluate(fnSource: string, target?: SerializedTarget): Promise<unknown> {
    const args: BiDiRemoteValue[] = [];
    if (target) {
      const info = await this.resolveTarget(target, { requireSingle: true });
      if (!info.found) throw new Error("Target not found");
      const res = await this.guardedSend<{ result?: BiDiRemoteValue }>(
        "script.callFunction",
        {
          functionDeclaration: `() => globalThis.__cobrowser_lastEl`,
          target: { context: this.contextId, sandbox: BIDI_SANDBOX },
          awaitPromise: false,
        },
      );
      if (res.result) args.push(res.result);
    }
    const res = await this.guardedSend<{
      type?: string;
      result?: BiDiRemoteValue;
      exceptionDetails?: { text?: string };
    }>("script.callFunction", {
      functionDeclaration: fnSource,
      target: { context: this.contextId },
      arguments: args,
      awaitPromise: true,
    });
    if (res.type === "exception") {
      throw new Error(res.exceptionDetails?.text ?? "Evaluation error");
    }
    return decodeRemoteValue(res.result);
  }

  async handleDialog(accept: boolean, promptText?: string): Promise<void> {
    await this.guardedSend("browsingContext.handleUserPrompt", {
      context: this.contextId,
      accept,
      ...(promptText !== undefined ? { userText: promptText } : {}),
    });
    this.dialog = null;
  }

  async getResponseBody(requestId: string): Promise<string> {
    const res = await this.guardedSend<{ collector: string }>(
      "network.addDataCollector",
      {
        dataTypes: ["response"],
        maxEncodedDataSize: 10 * 1024 * 1024,
        contexts: [this.contextId],
      },
    );
    this.collectors.add(res.collector);
    const data = await this.guardedSend<{
      bytes?: { type?: string; value?: string };
    }>("network.getData", {
      dataType: "response",
      request: requestId,
      collector: res.collector,
    });
    return data.bytes?.value ?? "";
  }

  async sendRaw(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (method === "session.subscribe" && Array.isArray(params.events)) {
      for (const ev of params.events) {
        if (typeof ev === "string") this.rawSubscriptions.add(ev);
      }
    }
    return await this.guardedSend(method, {
      context: this.contextId,
      ...params,
    });
  }

  consumeRawEvents(): { method: string; params: unknown }[] {
    return this.rawEvents.splice(0);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.listeners.splice(0)) {
      off();
    }
    for (const collector of this.collectors) {
      await this.options.client
        .send("network.removeDataCollector", { collector })
        .catch(() => {});
    }
    this.collectors.clear();
    if (this.rawSubscriptions.size > 0) {
      await this.options.client
        .unsubscribe([...this.rawSubscriptions], [this.contextId])
        .catch(() => {});
      this.rawSubscriptions.clear();
    }
  }
}

function assertActionable(info: ResolvedElementInfo): void {
  if (!info.found) {
    throw new Error(info.error ?? "Element not found");
  }
  if (info.multiple) {
    throw new Error(`Matched ${info.count} elements; refine the target or use .first()`);
  }
  if (!info.visible) {
    throw new Error("Element is not visible");
  }
  if (info.disabled) {
    throw new Error("Element is disabled");
  }
  if (info.coveredBy) {
    throw new Error(`Element is covered by ${info.coveredBy}`);
  }
}

function encodeValue(value: unknown): BiDiRemoteValue {
  if (value === null) return { type: "null" };
  if (value === undefined) return { type: "undefined" };
  if (typeof value === "string") return { type: "string", value };
  if (typeof value === "number") return { type: "number", value };
  if (typeof value === "boolean") return { type: "boolean", value };
  if (Array.isArray(value)) {
    return { type: "array", value: value.map(encodeValue) };
  }
  if (typeof value === "object") {
    return {
      type: "object",
      value: Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        encodeValue(v),
      ]),
    };
  }
  return { type: "string", value: String(value) };
}

function decodeRemoteValue(remote: BiDiRemoteValue | undefined): unknown {
  if (!remote) return undefined;
  switch (remote.type) {
    case "undefined":
      return undefined;
    case "null":
      return null;
    case "boolean":
    case "number":
    case "string":
      return remote.value;
    case "array":
      return Array.isArray(remote.value)
        ? (remote.value as BiDiRemoteValue[]).map(decodeRemoteValue)
        : [];
    case "object": {
      const obj: Record<string, unknown> = {};
      if (Array.isArray(remote.value)) {
        for (const pair of remote.value as [unknown, BiDiRemoteValue][]) {
          obj[String(pair[0])] = decodeRemoteValue(pair[1]);
        }
      }
      return obj;
    }
    default:
      return remote.value;
  }
}
