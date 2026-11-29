import {
  BiDiClient,
  BiDiPageDriver,
  BiDiPolicyGuard,
  TabContextCorrelator,
} from "@cobrowser/bidi-driver";
import {
  DEFAULT_FIREFOX_BIDI_PORT,
  type ExtensionEvent,
} from "@cobrowser/protocol";

import type { ExtensionConnection } from "@/relay/extension-connection";
import type { Logger } from "@/utils/log";

export type BiDiBrowserSlotOptions = {
  log: Logger;
  extension: () => ExtensionConnection | null;
  onReleased: (tabId: number, reason: string) => void;
};

/**
 * Dual-plane Firefox slot: pairs the extension Control Plane (`moz-extension://` over `/extension`)
 * with a direct WebDriver BiDi Automation Plane (`ws://127.0.0.1:<bidiPort>/session`).
 */
export class BiDiBrowserSlot {
  readonly guard = new BiDiPolicyGuard();
  readonly correlator = new TabContextCorrelator();

  private bidiPort = DEFAULT_FIREFOX_BIDI_PORT;
  private client: BiDiClient | null = null;
  private connectPromise: Promise<BiDiClient> | null = null;
  private drivers = new Map<number, BiDiPageDriver>();

  constructor(private readonly options: BiDiBrowserSlotOptions) {}

  setBidiPort(port: number | undefined): void {
    const next = port ?? DEFAULT_FIREFOX_BIDI_PORT;
    if (next === this.bidiPort) {
      return;
    }
    this.bidiPort = next;
    void this.releaseAll("bidi-port-changed");
    void this.client?.close().catch(() => {});
    this.client = null;
    this.connectPromise = null;
  }

  private async ensureClient(): Promise<BiDiClient> {
    if (this.client?.connected) {
      return this.client;
    }
    if (!this.connectPromise) {
      const port = this.bidiPort;
      this.connectPromise = BiDiClient.connect({
        port,
        log: this.options.log,
      })
        .then((client) => {
          this.client = client;
          client.onClose(() => {
            if (this.client === client) {
              this.client = null;
              this.connectPromise = null;
              void this.releaseAll("bidi-disconnected");
            }
          });
          return client;
        })
        .catch((error) => {
          this.connectPromise = null;
          const msg = error instanceof Error ? error.message : String(error);
          throw new Error(
            `Could not connect to Firefox WebDriver BiDi on port ${port} (${msg}). Launch Firefox with \`--remote-debugging-port=${port}\` or run \`cobrowser launch-firefox --port ${port}\`.`,
          );
        });
    }
    return await this.connectPromise;
  }

  async claim(tabId: number, expectedUrl: string): Promise<BiDiPageDriver> {
    const existing = this.drivers.get(tabId);
    if (existing && this.client?.connected) {
      return existing;
    }
    if (existing) {
      await existing.dispose().catch(() => {});
      this.drivers.delete(tabId);
    }

    const ext = this.options.extension();
    if (!ext || !ext.open) {
      throw new Error("The Firefox extension is not connected");
    }

    const client = await this.ensureClient();
    const contextId = await this.correlator.correlate(tabId, expectedUrl, {
      client,
      requestNonce: (id, nonce) =>
        ext.request("correlateTab", { tabId: id, nonce }),
    });

    const driver = await BiDiPageDriver.create({
      contextId,
      client,
      guard: this.guard,
      isAllowed: () => {
        const currentExt = this.options.extension();
        const claimedContexts = new Set(
          [...this.drivers.values()].map((d) => d.contextId),
        );
        return {
          connected: Boolean(currentExt?.open),
          paired: currentExt?.state.pairing === "paired",
          paused: Boolean(currentExt?.state.paused),
          pairingCode: currentExt?.pairingCode ?? undefined,
          claimedContexts,
        };
      },
    });
    this.drivers.set(tabId, driver);
    return driver;
  }

  isClaimed(tabId: number): boolean {
    return this.drivers.has(tabId);
  }

  async release(tabId: number): Promise<void> {
    const driver = this.drivers.get(tabId);
    if (!driver) {
      return;
    }
    this.drivers.delete(tabId);
    this.correlator.unbindTab(tabId);
    await driver.dispose().catch(() => {});
  }

  async releaseAll(reason: string): Promise<void> {
    const entries = [...this.drivers.entries()];
    this.drivers.clear();
    this.correlator.clear();
    for (const [tabId, driver] of entries) {
      await driver.dispose().catch(() => {});
      this.options.onReleased(tabId, reason);
    }
  }

  onExtensionEvent(event: ExtensionEvent): void {
    if (event.type === "state" && event.data.paused) {
      void this.releaseAll("paused");
    } else if (event.type === "detached") {
      const tabId = event.data.tabId;
      if (this.drivers.has(tabId)) {
        void this.release(tabId).then(() =>
          this.options.onReleased(tabId, event.data.reason),
        );
      }
    }
  }

  async close(): Promise<void> {
    const entries = [...this.drivers.entries()];
    this.drivers.clear();
    this.correlator.clear();
    for (const [, driver] of entries) {
      await driver.dispose().catch(() => {});
    }
    await this.client?.close().catch(() => {});
    this.client = null;
    this.connectPromise = null;
  }
}
