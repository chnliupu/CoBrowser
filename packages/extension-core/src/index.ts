/**
 * Browser control for the background: a thin `chrome.debugger` relay for the Browser MCP daemon (`@cobrowser/mcp`). The popup's side is `@cobrowser/extension-core/popup`
 */
export { addBrowserControl } from "./background";
export {
  BrowserControl,
  type BrowserControlEvent,
  type BrowserControlOptions,
  PAUSED_MESSAGE,
} from "./background/browser-control";
export {
  type BrowserControlMessages,
  handleBrowserControlMessages,
  requirePopupSender,
} from "./messages";
export * from "./browser-label";
export * from "./types";
