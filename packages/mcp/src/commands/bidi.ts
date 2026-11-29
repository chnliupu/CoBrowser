import type { BiDiPageDriver } from "@cobrowser/bidi-driver";

import type { StepContext } from "@/commands/commands";
import { cap, capTail, compactJson, readCap, sleep, StepError } from "@/commands/output";
import type { Token } from "@/commands/parser";

function timeoutFlag(ctx: StepContext, fallback = 10_000): number {
  const value = ctx.args.flags.timeout;
  if (value === undefined || value === true) return fallback;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new StepError("--timeout takes milliseconds");
  }
  return Math.min(ms, 60_000);
}

/**
 * Runs `bidi <module.cmd> [json] | bidi on <event>... | bidi events [<event>] | bidi wait <event>`
 * against a claimed Firefox tab's `BiDiPageDriver`.
 */
export async function runBiDiProtocolCommand(
  ctx: StepContext,
  driver: BiDiPageDriver,
): Promise<void> {
  const firstToken = ctx.args.positional[0];
  if (!firstToken) {
    throw new StepError("Missing <module.method>");
  }
  const first = firstToken.text;
  const max = readCap(ctx.args.flags.max);

  const parseEventNames = (tokens: Token[]): string[] => {
    const names = tokens.map((t) => t.text);
    for (const name of names) {
      if (!/^[a-z]\w*\.\w+$/i.test(name)) {
        throw new StepError(
          `${name} isn't a WebDriver BiDi event like network.beforeRequestSent`,
        );
      }
    }
    return names;
  };

  if (first === "on") {
    const names = parseEventNames(ctx.args.positional.slice(1));
    if (!names.length) throw new StepError("Missing <module.event>");
    await driver.sendRaw("session.subscribe", { events: names });
    return;
  }

  if (first === "events") {
    const [filter] = parseEventNames(ctx.args.positional.slice(1));
    const events = driver
      .consumeRawEvents()
      .filter((ev) => !filter || ev.method === filter);
    ctx.print(
      events.length
        ? capTail(
            events
              .map((ev) => `${ev.method} ${compactJson(ev.params)}`)
              .join("\n"),
            max,
          )
        : "(no events)",
    );
    return;
  }

  if (first === "wait") {
    const [name] = parseEventNames(ctx.args.positional.slice(1));
    if (!name) throw new StepError("Missing <module.event>");
    await driver.sendRaw("session.subscribe", { events: [name] });
    const timeout = timeoutFlag(ctx);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const batch = driver.consumeRawEvents();
      const hit = batch.find((ev) => ev.method === name);
      if (hit) {
        ctx.print(
          cap(`${hit.method} ${compactJson(hit.params)}`, max),
        );
        return;
      }
      await sleep(50);
    }
    throw new StepError(`No ${name} within ${timeout} ms`);
  }

  if (!/^[a-z]\w*\.\w+$/i.test(first)) {
    throw new StepError(
      `${first} isn't a WebDriver BiDi method like browsingContext.getTree`,
    );
  }

  let params: Record<string, unknown> = {};
  const json = ctx.args.positional[1]?.text;
  if (json) {
    try {
      params = JSON.parse(json) as Record<string, unknown>;
    } catch {
      throw new StepError(
        `The params aren't valid JSON: ${json.slice(0, 80)}`,
      );
    }
  }
  const result = await driver.sendRaw(first, params);
  ctx.print(
    cap(compactJson(result), max, "use bidi events or narrower params"),
  );
}
