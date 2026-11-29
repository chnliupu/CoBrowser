/**
 * Typed W3C WebDriver BiDi JSON-RPC wire types used by `@cobrowser/bidi-driver`,
 * `@cobrowser/protocol`, and `@cobrowser/mcp`.
 */

export type BiDiCommand = {
  id: number;
  method: string;
  params: Record<string, unknown>;
};

export type BiDiSuccessResponse = {
  id: number;
  type: "success";
  result: Record<string, unknown>;
};

export type BiDiErrorResponse = {
  id: number;
  type: "error";
  error: string;
  message: string;
  stacktrace?: string;
};

export type BiDiEvent = {
  type: "event";
  method: string;
  params: Record<string, unknown>;
};

export type BiDiMessage =
  | BiDiSuccessResponse
  | BiDiErrorResponse
  | BiDiEvent;

export type BiDiBrowsingContextInfo = {
  context: string;
  url: string;
  children: BiDiBrowsingContextInfo[] | null;
  parent?: string | null;
  userContext?: string;
};

export type BiDiRemoteValue = {
  type: string;
  value?: unknown;
  sharedId?: string;
  handle?: string;
};
