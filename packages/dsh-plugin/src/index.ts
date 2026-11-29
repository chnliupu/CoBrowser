import {
  browserDescription,
  type Capability,
  cobrowserHome,
  createFileAccess,
  DaemonClient,
  debugLog,
  errorMessage,
  type Logger,
  TOOL_CALL_TIMEOUT_MS,
  VERSION,
} from "@cobrowser/mcp/thin";
import type { Context } from "@deepseek-ai/cordis";
import type {
  AttachmentStore,
  ImageAttachmentRef,
  ImageMediaType,
  SaveImageAttachment,
} from "@deepseek-ai/dsh-attachment";
import { HarnessError } from "@deepseek-ai/dsh-error";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import {
  defineTool,
  ToolArgsError,
  type ToolExecution,
  type ToolExecutionResult,
} from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

export const name = "cobrowser";
export const inject = ["tools"];

export interface Config {
  capabilities: Capability[];
  port?: number;
  home?: string;
  extensionIds: string[];
  root?: string;
  clientName: string;
  toolCallTimeoutMs: number;
  welcomeTimeoutMs: number;
  startTimeoutMs: number;
}

export const Config: Schema<Partial<Config>, Config> = Schema.object({
  capabilities: Schema.array(Schema.union(["cdp", "bidi"] as const))
    .default([])
    .description(
      "Optional raw protocol capabilities enabled for the browser tool (cdp, bidi)",
    ),
  port: Schema.natural()
    .min(1)
    .max(65535)
    .description(
      "Use the CoBrowser daemon on this port only (set the same port in the extension)",
    ),
  home: Schema.string().description(
    "Override CoBrowser home directory (defaults to COBROWSER_HOME or ~/.cobrowser)",
  ),
  extensionIds: Schema.array(Schema.string())
    .default([])
    .description(
      "Additional allowed Chrome extension IDs (merged with COBROWSER_EXTENSION_IDS)",
    ),
  root: Schema.string().description(
    "Base directory for resolving relative file paths in upload, screenshot --path, pdf, and download",
  ),
  clientName: Schema.string()
    .default("DeepSeek Harness")
    .description(
      "Client label shown in the CoBrowser extension tab group and badge",
    ),
  toolCallTimeoutMs: Schema.natural()
    .min(1)
    .default(TOOL_CALL_TIMEOUT_MS + 30_000)
    .description("Timeout in milliseconds for a single browser tool call"),
  welcomeTimeoutMs: Schema.natural()
    .min(1)
    .default(10_000)
    .description(
      "Timeout in milliseconds waiting for daemon welcome handshake",
    ),
  startTimeoutMs: Schema.natural()
    .min(1)
    .default(15_000)
    .description("Timeout in milliseconds waiting for a newly started daemon"),
});

export type CoBrowserErrorCode =
  | "COBROWSER_TOOL_ERROR"
  | "COBROWSER_DAEMON_ERROR";

/** Tool failure returned by the CoBrowser daemon or daemon transport. */
export class CoBrowserToolError extends HarnessError {
  constructor(
    message: string,
    code: CoBrowserErrorCode = "COBROWSER_TOOL_ERROR",
    options?: ErrorOptions,
  ) {
    super(message, code, options);
  }
}

export type PluginOverrides = {
  /** Overrides the spawned daemon command (used by tests). */
  daemonCommand?: string[];
  /** Overrides the plugin logger. */
  log?: Logger;
  /** Overrides the plugin version sent in `hello`. */
  version?: string;
};

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

type BrowserToolOutput = {
  text: string;
  images?: JsonValue[];
};

type PreparedProjection = {
  value: BrowserToolOutput;
  content: ContentBlock[];
};

type ToolImageBlock = {
  type: "image";
  data: string;
  mimeType: string;
};

const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

const CANONICAL_BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const IMAGE_ADMISSION_ERROR_CODES = new Set([
  "TOO_MANY_IMAGES",
  "IMAGES_TOO_LARGE",
  "UNSUPPORTED_IMAGE_TYPE",
  "INVALID_IMAGE_BASE64",
  "INVALID_IMAGE",
  "IMAGE_TYPE_MISMATCH",
  "IMAGE_TOO_LARGE",
  "IMAGE_TOO_MANY_PIXELS",
  "IMAGE_DIMENSION_TOO_LARGE",
]);

function defaultDaemonCommand(): string[] {
  const require = createRequire(import.meta.url);
  return [process.execPath, require.resolve("@cobrowser/mcp/daemon")];
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error(
    typeof signal.reason === "string" && signal.reason
      ? signal.reason
      : "Aborted",
  );
  error.name = "AbortError";
  return error;
}

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function isImageMediaType(value: string): value is ImageMediaType {
  return IMAGE_MEDIA_TYPES.includes(value as ImageMediaType);
}

function decodeImage(block: ToolImageBlock): SaveImageAttachment {
  if (!isImageMediaType(block.mimeType)) {
    throw new Error("the declared media type is not PNG, JPEG, WebP, or GIF");
  }
  if (!CANONICAL_BASE64.test(block.data)) {
    throw new Error("the image data is not canonical base64");
  }
  const data = Buffer.from(block.data, "base64");
  if (data.toString("base64") !== block.data) {
    throw new Error("the image data is not canonical base64");
  }
  return { data, mediaType: block.mimeType };
}

function imageDiagnostic(mimeType: string | undefined, reason: string): string {
  return `[image unavailable: ${mimeType ?? "unknown media type"}; ${reason}; pass --path to screenshot to save to disk]`;
}

function isImageAdmissionError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    IMAGE_ADMISSION_ERROR_CODES.has(error.code)
  );
}

async function resolveImageAdmission(
  ctx: Context,
  exec: ToolExecution,
): Promise<AttachmentStore> {
  const attachments = ctx.get("attachments") as AttachmentStore | undefined;
  if (attachments === undefined) {
    throw new Error("no attachment store is mounted");
  }
  const routed = exec.agent?.session.requestHeader()?.config;
  const provider = routed?.provider ?? exec.agent?.options.provider;
  const model = routed?.model ?? exec.agent?.options.model;
  const llm = ctx.get("llm");
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new Error("the current model route could not be resolved");
  }
  let info: Awaited<ReturnType<typeof llm.resolveModelInfo>>;
  try {
    info = await llm.resolveModelInfo(provider, model, exec.signal);
  } catch {
    throw new Error("the current model route could not be verified");
  }
  if (
    info.inputModalities === undefined ||
    !info.inputModalities.includes("image")
  ) {
    throw new Error(`model "${model}" does not declare image input`);
  }
  if (exec.signal.aborted) {
    throw createAbortError(exec.signal);
  }
  return attachments;
}

async function prepareImageProjection(
  ctx: Context,
  exec: ToolExecution,
  text: string,
  images: readonly ToolImageBlock[],
): Promise<{
  content: ContentBlock[];
  refs?: readonly ImageAttachmentRef[];
}> {
  const decoded: SaveImageAttachment[] = [];
  const validationErrors = new Map<number, string>();
  for (const [index, block] of images.entries()) {
    try {
      decoded.push(decodeImage(block));
    } catch (error: unknown) {
      validationErrors.set(index, errorMessage(error));
    }
  }
  if (validationErrors.size > 0) {
    const blocks: ContentBlock[] = [];
    if (text) blocks.push({ type: "text", text });
    for (const [index, block] of images.entries()) {
      blocks.push({
        type: "text",
        text: imageDiagnostic(
          block.mimeType,
          validationErrors.get(index) ??
            "another image in the same result was invalid",
        ),
      });
    }
    return { content: blocks };
  }

  let attachments: AttachmentStore;
  try {
    attachments = await resolveImageAdmission(ctx, exec);
  } catch (error: unknown) {
    const reason = errorMessage(error);
    const blocks: ContentBlock[] = [];
    if (text) blocks.push({ type: "text", text });
    for (const block of images) {
      blocks.push({
        type: "text",
        text: imageDiagnostic(block.mimeType, reason),
      });
    }
    return { content: blocks };
  }

  try {
    const refs = await attachments.saveImages(decoded);
    const blocks: ContentBlock[] = [];
    if (text) blocks.push({ type: "text", text });
    for (const ref of refs) {
      blocks.push({ type: "image", attachment: ref });
    }
    return { content: blocks, refs };
  } catch (error: unknown) {
    const reason = isImageAdmissionError(error)
      ? `image admission rejected the result: ${error.message}`
      : "durable image storage rejected the result";
    const blocks: ContentBlock[] = [];
    if (text) blocks.push({ type: "text", text });
    for (const block of images) {
      blocks.push({
        type: "text",
        text: imageDiagnostic(block.mimeType, reason),
      });
    }
    return { content: blocks };
  }
}

function browserToolDescription(capabilities: readonly Capability[]): string {
  return [
    browserDescription(capabilities),
    "Tips: getByLabel/getByRole/CSS targets work without a snapshot; read a whole page with `get text --max all`; re-snapshot after navigating because refs from an older page fail.",
  ].join("\n");
}

function applyPlugin(
  ctx: Context,
  rawConfig: Partial<Config> = {},
  overrides: PluginOverrides = {},
) {
  const config = Config(rawConfig);
  const logger = ctx.logger("cobrowser");
  const log: Logger =
    overrides.log ??
    ((...args: unknown[]) => {
      if (process.env.COBROWSER_DEBUG) {
        logger.debug(args.map(String).join(" "));
      } else {
        debugLog(...args);
      }
    });

  let activeCwd: string | undefined;
  const daemon = new DaemonClient({
    home: config.home ?? cobrowserHome(),
    port: config.port,
    version: overrides.version ?? VERSION,
    daemonCommand: overrides.daemonCommand ?? defaultDaemonCommand(),
    client: () => ({
      name: "deepseek-harness",
      title: config.clientName,
      version: overrides.version ?? VERSION,
    }),
    capabilities: config.capabilities,
    extensionIds: config.extensionIds,
    files: createFileAccess(async () => [
      config.root ?? activeCwd ?? process.cwd(),
    ]),
    log,
    startTimeoutMs: config.startTimeoutMs,
    welcomeTimeoutMs: config.welcomeTimeoutMs,
    toolCallTimeoutMs: config.toolCallTimeoutMs,
  });

  ctx.effect(() => () => {
    daemon.close();
  });

  const projections = new WeakMap<ToolExecution, PreparedProjection>();

  ctx.tools.register(
    defineTool({
      name: "browser",
      description: browserToolDescription(config.capabilities),
      parameters: {
        commands: {
          type: "string",
          required: true,
          description: "Command lines, one per line",
        },
      },
      output: {
        schema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              required: true,
              description: "Step status lines, read output, and page trailer",
            },
            images: {
              type: "array",
              description: "Screenshots returned by the call, when any",
              items: { type: "json" },
            },
          },
          additionalProperties: false,
        },
        render(_args, value) {
          return [{ type: "text", text: value.text }];
        },
      },
      async execute(args, exec) {
        if (args.commands.trim().length === 0) {
          throw new ToolArgsError(["commands must not be empty"]);
        }
        exec.signal.throwIfAborted();
        activeCwd = exec.agent?.session?.header?.cwd ?? activeCwd;

        let result: Awaited<ReturnType<DaemonClient["call"]>>;
        try {
          result = await raceSignal(
            daemon.call("tools/call", {
              name: "browser",
              arguments: { commands: args.commands },
            }),
            exec.signal,
          );
        } catch (error: unknown) {
          if (
            exec.signal.aborted ||
            (error instanceof Error && error.name === "AbortError")
          ) {
            throw error;
          }
          const message = errorMessage(error);
          throw new CoBrowserToolError(
            message === "Connection closed"
              ? "The CoBrowser daemon stopped while handling this call. Run it again: a new daemon starts, and the browser reconnects within seconds"
              : message,
            "COBROWSER_DAEMON_ERROR",
            { cause: error },
          );
        }

        const textBlocks: string[] = [];
        const imageBlocks: ToolImageBlock[] = [];
        for (const block of result.content) {
          if (block.type === "text" && typeof block.text === "string") {
            textBlocks.push(block.text);
          } else if (
            block.type === "image" &&
            typeof block.data === "string" &&
            typeof block.mimeType === "string"
          ) {
            imageBlocks.push({
              type: "image",
              data: block.data,
              mimeType: block.mimeType,
            });
          }
        }
        const text = textBlocks.join("\n");

        if (result.isError) {
          throw new CoBrowserToolError(
            text || "Browser command failed",
            "COBROWSER_TOOL_ERROR",
          );
        }

        if (imageBlocks.length === 0) {
          return { text };
        }

        const { content, refs } = await prepareImageProjection(
          ctx,
          exec,
          text,
          imageBlocks,
        );
        const value: BrowserToolOutput = {
          text,
          images: refs
            ? refs.map((ref) => ({
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
                ...(ref.name !== undefined ? { name: ref.name } : {}),
                ...(ref.originalDimensions !== undefined
                  ? { originalDimensions: { ...ref.originalDimensions } }
                  : {}),
              }))
            : imageBlocks.map((block) => ({
                mimeType: block.mimeType,
                data: block.data,
              })),
        };
        projections.set(exec, { value, content });
        return value;
      },
      projectContent(
        exec: Readonly<ToolExecution>,
        result: Readonly<ToolExecutionResult>,
      ) {
        const projection = projections.get(exec);
        if (projection === undefined) return undefined;
        projections.delete(exec);
        if (result.isError) return undefined;
        if (!isDeepStrictEqual(result.value, projection.value)) {
          return undefined;
        }
        return projection.content;
      },
      presentCall(args) {
        return {
          card: "generic",
          title: "Browser",
          kind: "execute",
          rawInput: args.commands,
        };
      },
      presentResult(_args, result) {
        return {
          card: "generic",
          title: "Browser",
          content: result.content,
        };
      },
    }),
  );
}

/**
 * DeepSeek Harness plugin entrypoint (`export const name`, `inject`, `Config`, `apply`).
 */
export function apply(ctx: Context, config: Partial<Config> = {}) {
  applyPlugin(ctx, config);
}

/**
 * Creates a CoBrowser plugin object with optional test overrides (such as a test `daemonCommand`).
 */
export function createCoBrowserPlugin(overrides: PluginOverrides = {}) {
  return {
    name,
    inject,
    Config,
    apply(ctx: Context, config: Partial<Config> = {}) {
      applyPlugin(ctx, config, overrides);
    },
  };
}
