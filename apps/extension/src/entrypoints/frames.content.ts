import { defineContentScript } from "wxt/utils/define-content-script";

import { handleFrameRemovalRequests } from "@cobrowser/extension-core/content";

/**
 * Idle until the background asks it to remove another extension's frames, which block `debugger.attach()`; it runs in every frame so it can look into closed shadow roots (see `handleFrameRemovalRequests()`)
 */
export default defineContentScript({
  include: ["chrome", "edge", "brave"],
  matches: ["<all_urls>"],
  allFrames: true,
  runAt: "document_start",
  main: handleFrameRemovalRequests,
});
