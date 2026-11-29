import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export type Capability = "cdp" | "bidi";
export type Logger = (...args: unknown[]) => void;

export type ClientToDaemonMethods = {
  "tools/list": { params: Record<string, never>; result: { tools: Tool[] } };
  "tools/call": {
    params: { name: string; arguments?: Record<string, unknown> };
    result: CallToolResult;
  };
};

export type DaemonToClientMethods = {
  readFile: {
    params: { path: string };
    result: { name: string; mimeType: string; base64: string };
  };
  writeFile: {
    params: { path: string; base64: string; exclusive?: boolean };
    result: { path: string };
  };
};

export type RpcHandlers<
  In extends Record<string, { params: unknown; result: unknown }>,
> = {
  [M in keyof In]: (params: In[M]["params"]) => Promise<In[M]["result"]>;
};

export type DaemonClientOptions = {
  home: string;
  port?: number;
  version: string;
  daemonCommand: string[];
  client(): { name: string; title?: string; version?: string };
  capabilities: Capability[];
  extensionIds?: readonly string[];
  files: RpcHandlers<DaemonToClientMethods>;
  log: Logger;
  startTimeoutMs?: number;
  welcomeTimeoutMs?: number;
  toolCallTimeoutMs?: number;
};

export declare class DaemonClient {
  constructor(options: DaemonClientOptions);
  call<M extends keyof ClientToDaemonMethods & string>(
    method: M,
    params: ClientToDaemonMethods[M]["params"],
  ): Promise<ClientToDaemonMethods[M]["result"]>;
  close(): void;
}

export declare function createFileAccess(
  roots: () => Promise<string[]>,
  home?: string,
): RpcHandlers<DaemonToClientMethods>;

export declare function cobrowserHome(env?: NodeJS.ProcessEnv): string;
export declare function browserDescription(
  capabilities?: readonly Capability[],
): string;
export declare const INSTRUCTIONS: string;
export declare const debugLog: Logger;
export declare function errorMessage(error: unknown): string;
export declare const TOOL_CALL_TIMEOUT_MS: number;
export declare const VERSION: string;
