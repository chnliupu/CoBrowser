import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";

import { DEFAULT_FIREFOX_BIDI_PORT } from "@cobrowser/protocol";

import { BrowserControl, PAUSED_MESSAGE } from "./browser-control";
import { type FakeChrome, installFakeChrome } from "./fake-chrome.test-helper";
import {
  FakeWebSocket,
  createDaemonKey,
  createFakeFetch,
  welcome,
} from "./fake-daemon.test-helper";

let chrome: FakeChrome;
const stopListeners: (() => void)[] = [];

beforeEach(() => {
  fakeBrowser.reset();
  chrome = installFakeChrome();
  FakeWebSocket.instances = [];
});

afterEach(() => {
  for (const stop of stopListeners.splice(0)) {
    stop();
  }
});

describe("BrowserControl (Firefox BiDi mode)", () => {
  it("announces engine='bidi', reports bidiPort, handles correlateTab, and never touches browser.debugger", async () => {
    const debuggerAttachSpy = vi.spyOn(fakeBrowser.debugger, "attach");
    const executeScriptSpy = vi
      .spyOn(fakeBrowser.scripting, "executeScript")
      .mockResolvedValue([] as never);

    const tab = chrome.addTab({ url: "https://example.org/", title: "Ex" });
    const tabId = tab.id;

    const control = new BrowserControl({
      engine: "bidi",
      fetch: createFakeFetch({ 9110: "daemon" }),
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
    });
    stopListeners.push(control.start());

    const ws = await vi.waitFor(() => {
      const s = FakeWebSocket.latest("9110/extension");
      if (!s || s.readyState === FakeWebSocket.CLOSED) {
        throw new Error("Waiting for WebSocket");
      }
      return s;
    });
    ws.open();

    const hello = await vi.waitFor(() => {
      const msg = ws.sent.find((m) => (m as { type?: string }).type === "hello");
      if (!msg) throw new Error("Waiting for hello");
      return msg as { type: string; engine?: string };
    });
    expect(hello.engine).toBe("bidi");

    const key = await createDaemonKey();
    await welcome(ws, key);

    await vi.waitFor(() => {
      if (!ws.sent.some((m) => (m as { type?: string }).type === "pairingNonce")) {
        throw new Error("Waiting for pairingNonce");
      }
    });
    // Allow pairing
    await control.allow(key.publicKey);

    // Next state after pairing should include bidiPort
    const stateFrame = await vi.waitFor(() => {
      const frame = [...ws.sent]
        .reverse()
        .find(
          (m) =>
            (m as { type?: string; event?: { type?: string; data?: { pairing?: string } } })
              .type === "event" &&
            (m as { event?: { type?: string; data?: { pairing?: string } } }).event?.type ===
              "state" &&
            (m as { event?: { data?: { pairing?: string } } }).event?.data?.pairing ===
              "paired",
        ) as
        | { event: { data: { bidiPort?: number; tabs: unknown[] } } }
        | undefined;
      if (!frame) throw new Error("Waiting for paired state");
      return frame;
    });
    expect(stateFrame.event.data.bidiPort).toBe(DEFAULT_FIREFOX_BIDI_PORT);

    // Update BiDi port and verify getView reflects it
    await control.setBidiPort(9333);
    const view = await control.getView();
    expect(view.engine).toBe("bidi");
    expect(view.bidiPort).toBe(9333);

    // Send correlateTab request
    ws.receive({
      type: "request",
      id: 1,
      method: "correlateTab",
      params: { tabId, nonce: "nonce-123" },
    });
    const resp = await vi.waitFor(() => {
      const r = ws.sent.find((m) => (m as { id?: number }).id === 1) as
        | { result?: { ok: boolean } }
        | undefined;
      if (!r) throw new Error("Waiting for correlateTab response");
      return r;
    });
    expect(resp.result).toEqual({ ok: true });
    expect(executeScriptSpy).toHaveBeenCalledTimes(1);

    // Stop blocks further correlateTab requests
    await control.stop();
    ws.receive({
      type: "request",
      id: 2,
      method: "correlateTab",
      params: { tabId, nonce: "nonce-456" },
    });
    const pausedResp = await vi.waitFor(() => {
      const r = ws.sent.find((m) => (m as { id?: number }).id === 2) as
        | { error?: string }
        | undefined;
      if (!r) throw new Error("Waiting for paused error");
      return r;
    });
    expect(pausedResp.error).toBe(PAUSED_MESSAGE);
    expect(debuggerAttachSpy).not.toHaveBeenCalled();
  });
});
