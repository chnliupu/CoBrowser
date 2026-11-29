import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type {
  BiDiPageDriver,
  SerializedLocatorCall,
  SerializedTarget,
} from "@cobrowser/bidi-driver";

import { runBiDiProtocolCommand } from "@/commands/bidi";
import type { CommandDef, StepContext } from "@/commands/commands";
import { cap, capTail, compactJson, readCap, sleep, StepError } from "@/commands/output";
import {
  dispositionFileName,
  DOWNLOAD_MAX_BYTES,
  formatBytes,
  isUrlArgument,
  safeFileName,
  save,
  withExtension,
} from "@/commands/save";
import {
  type AriaNode,
  find,
  findByRef,
  interactiveOnly,
  render,
} from "@/commands/snapshot";
import { parseTarget, type Target } from "@/commands/targets";

const STATIC_TYPES = new Set([
  "image",
  "stylesheet",
  "font",
  "media",
  "script",
  "manifest",
  "texttrack",
]);

function serializeValue(val: unknown): unknown {
  if (val instanceof RegExp) {
    return { kind: "regex", source: val.source, flags: val.flags };
  }
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = serializeValue(v);
    }
    return out;
  }
  return val;
}

export function serializeTarget(t: Target): SerializedTarget {
  if (t.kind === "ref") return { kind: "ref", ref: t.ref };
  if (t.kind === "css") return { kind: "css", selector: t.selector };
  return {
    kind: "locator",
    calls: t.calls.map((c): SerializedLocatorCall => ({
      method: c.method,
      args: c.args.map(serializeValue),
    })),
  };
}

function pos(ctx: StepContext, index: number, what: string): string {
  const token = ctx.args.positional[index];
  if (!token) throw new StepError(`Missing ${what}`);
  return token.text;
}

function normalizeUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  if (/^(localhost|127\.|\[::1\])/.test(url)) return `http://${url}`;
  return `https://${url}`;
}

function timeoutFlag(ctx: StepContext, fallback = 10_000): number {
  const value = ctx.args.flags.timeout;
  if (value === undefined || value === true) return fallback;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new StepError("--timeout takes milliseconds");
  }
  return Math.min(ms, 60_000);
}

function urlMatcher(pattern: string): (url: string) => boolean {
  if (!pattern.includes("*")) return (url) => url.includes(pattern);
  const re = new RegExp(
    `^${pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\0")
      .replace(/\*/g, "[^/]*")
      .replace(/\0/g, ".*")}$`,
  );
  return (url) => re.test(url);
}

function jpegSize(data: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) return null;
    const marker = data[i + 1]!;
    const length = data.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return {
        height: data.readUInt16BE(i + 5),
        width: data.readUInt16BE(i + 7),
      };
    }
    i += 2 + length;
  }
  return null;
}

/**
 * Executes a `CommandDef` against a Firefox `BiDiPageDriver` with 1-to-1 CoBrowser CLI semantics.
 */
export async function runBiDiCommand(
  def: CommandDef,
  ctx: StepContext,
  driver: BiDiPageDriver,
): Promise<void> {
  switch (def.name) {
    case "goto": {
      const url = normalizeUrl(pos(ctx, 0, "<url>"));
      await driver.goto(url);
      return;
    }
    case "back": {
      await driver.goBack();
      return;
    }
    case "forward": {
      await driver.goForward();
      return;
    }
    case "reload": {
      await driver.reload();
      return;
    }
    case "click": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      const button =
        typeof ctx.args.flags.button === "string"
          ? ctx.args.flags.button
          : "left";
      if (!["left", "right", "middle"].includes(button)) {
        throw new StepError("--button is left, right or middle");
      }
      await driver.click(serializeTarget(t), {
        double: Boolean(ctx.args.flags.double),
        button: button as "left" | "middle" | "right",
      });
      return;
    }
    case "hover": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      await driver.hover(serializeTarget(t));
      return;
    }
    case "drag": {
      const from = parseTarget(pos(ctx, 0, "<source>"));
      const to = parseTarget(pos(ctx, 1, "<target>"));
      await driver.drag(serializeTarget(from), serializeTarget(to));
      return;
    }
    case "scroll": {
      const first = ctx.args.positional[0];
      if (!first) throw new StepError("Missing down, up, top, bottom or <target>");
      const dir = first.quoted ? undefined : first.text.toLowerCase();
      if (dir === "down" || dir === "up" || dir === "top" || dir === "bottom") {
        const pxToken = ctx.args.positional[1];
        const px = pxToken ? Number(pxToken.text) : undefined;
        if (pxToken && (dir === "top" || dir === "bottom")) {
          throw new StepError(`scroll ${dir} takes no <px>`);
        }
        if (px !== undefined && (!Number.isFinite(px) || px <= 0)) {
          throw new StepError("<px> is a number of pixels, more than 0");
        }
        const inFlag = ctx.args.flags.in;
        await driver.scroll({
          kind: dir,
          px,
          inContainer:
            typeof inFlag === "string"
              ? serializeTarget(parseTarget(inFlag))
              : undefined,
        });
      } else {
        await driver.scroll({
          kind: "target",
          target: serializeTarget(parseTarget(first.text)),
        });
      }
      return;
    }
    case "fill": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      const text = pos(ctx, 1, '"<text>"');
      await driver.fill(serializeTarget(t), text, {
        submit: Boolean(ctx.args.flags.submit),
      });
      return;
    }
    case "type": {
      const text = pos(ctx, 0, '"<text>"');
      if (ctx.args.flags.slowly && ctx.args.flags.paste) {
        throw new StepError("type takes --slowly or --paste, not both");
      }
      await driver.type(text, {
        slowly: Boolean(ctx.args.flags.slowly),
        submit: Boolean(ctx.args.flags.submit),
      });
      return;
    }
    case "press": {
      await driver.press(pos(ctx, 0, "<key>"));
      return;
    }
    case "select": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      const values = ctx.args.positional.slice(1).map((p) => p.text);
      if (!values.length) throw new StepError('Missing "<value>"');
      await driver.selectOption(serializeTarget(t), values);
      return;
    }
    case "check":
    case "uncheck": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      await driver.check(serializeTarget(t), def.name === "check");
      return;
    }
    case "upload": {
      const t = parseTarget(pos(ctx, 0, "<target>"));
      const paths = ctx.args.positional.slice(1).map((p) => p.text);
      if (!paths.length) throw new StepError("Missing <path>");
      const tempDir = mkdtempSync(path.join(tmpdir(), "cobrowser-upload-"));
      try {
        const tempFiles: string[] = [];
        for (const p of paths) {
          const loaded = await ctx.io.readFile(p);
          const outPath = path.join(tempDir, safeFileName(loaded.name, "upload"));
          writeFileSync(outPath, loaded.buffer);
          tempFiles.push(outPath);
        }
        await driver.setInputFiles(serializeTarget(t), tempFiles);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
      return;
    }
    case "wait": {
      const first = ctx.args.positional[0];
      if (first && !first.quoted && /^\d+$/.test(first.text)) {
        await sleep(Math.min(Number(first.text), 60_000));
        return;
      }
      const timeout = timeoutFlag(ctx);
      const { flags } = ctx.args;
      const deadline = Date.now() + timeout;
      let check: () => Promise<boolean>;
      let what: string;
      if (typeof flags.text === "string") {
        what = `the text ${JSON.stringify(flags.text)}`;
        const target = serializeTarget(
          parseTarget(`getByText(${JSON.stringify(flags.text)})`),
        );
        check = async () =>
          (await driver.resolveTarget(target, { requireSingle: false })).count > 0;
      } else if (typeof flags.gone === "string") {
        what = `${JSON.stringify(flags.gone)} to go away`;
        const target = serializeTarget(
          parseTarget(`getByText(${JSON.stringify(flags.gone)})`),
        );
        check = async () =>
          (await driver.resolveTarget(target, { requireSingle: false })).count === 0;
      } else if (typeof flags.url === "string") {
        const match = urlMatcher(flags.url);
        what = `a URL matching ${flags.url}`;
        check = async () => match(await driver.url());
      } else if (first) {
        const t = parseTarget(first.text);
        what = t.source;
        const target = serializeTarget(t);
        check = async () => {
          const info = await driver.resolveTarget(target, {
            requireSingle: false,
          });
          return info.found && Boolean(info.visible);
        };
      } else {
        throw new StepError(
          "wait takes <ms>, --text, --gone, --url or a <target>",
        );
      }
      while (!(await check().catch(() => false))) {
        if (Date.now() >= deadline) {
          throw new StepError(
            `Timed out after ${timeout} ms waiting for ${what}`,
          );
        }
        await sleep(100);
      }
      return;
    }
    case "dialog": {
      const action = pos(ctx, 0, "accept or dismiss");
      if (action !== "accept" && action !== "dismiss") {
        throw new StepError("dialog takes accept or dismiss");
      }
      if (!driver.dialog) throw new StepError("No dialog is open");
      await driver.handleDialog(
        action === "accept",
        ctx.args.positional[1]?.text,
      );
      return;
    }
    case "snapshot": {
      const max = readCap(ctx.args.flags.max);
      const depthFlag = ctx.args.flags.depth;
      const depth = depthFlag === undefined ? Infinity : Number(depthFlag);
      if (depthFlag !== undefined && (!Number.isInteger(depth) || depth < 1)) {
        throw new StepError("--depth takes a number ≥ 1");
      }
      let nodes = (await driver.takeSnapshot()) as AriaNode[];
      const scope = ctx.args.positional[0]
        ? parseTarget(ctx.args.positional[0].text)
        : undefined;
      if (scope?.kind === "ref") {
        const found = findByRef(nodes, scope.ref);
        if (!found) {
          throw new StepError(`No element with ref ${scope.ref} in snapshot`);
        }
        nodes = [found];
      }
      if (ctx.args.flags.i) nodes = interactiveOnly(nodes);
      const rendered = render(nodes, depth);
      ctx.print(
        rendered
          ? cap(rendered, max, "use -i, --depth N or a narrower target")
          : "(empty)",
      );
      return;
    }
    case "find": {
      const query = pos(ctx, 0, '"<text>"');
      const nodes = (await driver.takeSnapshot()) as AriaNode[];
      const matches = find(nodes, query);
      ctx.print(
        matches.length
          ? cap(
              matches.join("\n"),
              readCap(ctx.args.flags.max),
              "use more specific text",
            )
          : `No matches for ${JSON.stringify(query)}`,
      );
      return;
    }
    case "get": {
      const what = pos(ctx, 0, "text, value, count, attr, url or title");
      const max = readCap(ctx.args.flags.max);
      if (what === "url") return ctx.print(await driver.url());
      if (what === "title") return ctx.print(await driver.title());
      if (what === "count") {
        const t = parseTarget(pos(ctx, 1, "<target>"));
        const info = await driver.resolveTarget(serializeTarget(t), {
          requireSingle: false,
        });
        return ctx.print(String(info.count));
      }
      if (what === "attr") {
        const attrName = pos(ctx, 1, "<name>");
        const t = parseTarget(pos(ctx, 2, "<target>"));
        const info = await driver.resolveTarget(serializeTarget(t));
        if (!info.found) throw new StepError(`Target ${t.source} not found`);
        const val = await driver.evaluate(
          `(el, name) => el.getAttribute(${JSON.stringify(attrName)})`,
          serializeTarget(t),
        );
        return ctx.print(val == null ? "(none)" : String(val));
      }
      if (what === "value") {
        const t = parseTarget(pos(ctx, 1, "<target>"));
        const info = await driver.resolveTarget(serializeTarget(t));
        if (!info.found) throw new StepError(`Target ${t.source} not found`);
        return ctx.print(cap(info.value ?? "", max));
      }
      if (what === "text") {
        if (ctx.args.positional[1]) {
          const t = parseTarget(ctx.args.positional[1].text);
          const info = await driver.resolveTarget(serializeTarget(t));
          if (!info.found) throw new StepError(`Target ${t.source} not found`);
          return ctx.print(
            cap((info.text ?? "").replace(/\n{3,}/g, "\n\n").trim(), max),
          );
        }
        const bodyText = await driver.evaluate(
          `() => (document.body?.innerText ?? "").replace(/\\n{3,}/g, "\\n\\n").trim()`,
        );
        return ctx.print(cap(String(bodyText ?? ""), max));
      }
      throw new StepError("get takes text, value, count, attr, url or title");
    }
    case "screenshot": {
      const t = ctx.args.positional[0]
        ? parseTarget(ctx.args.positional[0].text)
        : undefined;
      let clip:
        | { x: number; y: number; width: number; height: number }
        | undefined;
      if (t) {
        const info = await driver.resolveTarget(serializeTarget(t), {
          scrollIntoView: true,
        });
        if (!info.found || !info.width || !info.height) {
          throw new StepError(`${t.source} isn't visible`);
        }
        clip = {
          x: Math.max(0, info.x! - info.width / 2),
          y: Math.max(0, info.y! - info.height / 2),
          width: info.width,
          height: info.height,
        };
      }
      const data = await driver.screenshot({
        fullPage: Boolean(ctx.args.flags.full),
        clip,
      });
      const size = jpegSize(data);
      ctx.image(data, "image/jpeg");
      if (size) ctx.note(`${size.width}×${size.height} JPEG`);
      if (typeof ctx.args.flags.path === "string") {
        const saved = await ctx.io.writeFile(ctx.args.flags.path, data);
        ctx.note(`saved to ${saved}`);
      }
      return;
    }
    case "pdf": {
      const buffer = await driver.pdf({
        landscape: Boolean(ctx.args.flags.landscape),
      });
      const title = await driver.title().catch(() => "");
      const pathFlag =
        typeof ctx.args.flags.path === "string"
          ? ctx.args.flags.path
          : undefined;
      const saved = await save(
        ctx,
        buffer,
        ctx.args.positional[0]?.text ?? pathFlag,
        `${safeFileName(title.replace(/\s+/g, " "), "page")}.pdf`,
      );
      ctx.note(`${formatBytes(buffer.length)}, saved to ${saved}`);
      return;
    }
    case "download": {
      const arg = pos(ctx, 0, "<url> or <target>");
      const pathFlag =
        typeof ctx.args.flags.path === "string"
          ? ctx.args.flags.path
          : undefined;
      const result = (await driver.downloadInPage(
        isUrlArgument(arg) ? arg : serializeTarget(parseTarget(arg)),
        DOWNLOAD_MAX_BYTES,
      )) as {
        ok: boolean;
        base64?: string;
        size?: number;
        type?: string;
        disposition?: string | null;
        url?: string;
        reason?: string;
        status?: number;
        text?: string;
        message?: string;
      };
      if (!result.ok) {
        if (result.reason === "status") {
          throw new StepError(
            `${result.url} answered ${result.status}${result.text ? ` ${result.text}` : ""}`,
          );
        }
        if (result.reason === "size") {
          throw new StepError(
            `${result.url} is over ${formatBytes(DOWNLOAD_MAX_BYTES)}`,
          );
        }
        throw new StepError(
          `The page couldn't fetch ${result.url}: ${result.message ?? "failed"}`,
        );
      }
      const data = Buffer.from(result.base64 ?? "", "base64");
      const fromUrl = result.url && !/^(blob|data):/i.test(result.url)
        ? decodeURIComponent(
            new URL(result.url).pathname.split("/").pop() ?? "",
          )
        : "";
      const name = withExtension(
        safeFileName(
          dispositionFileName(result.disposition ?? null) || fromUrl,
          "download",
        ),
        result.type ?? "application/octet-stream",
      );
      const saved = await save(ctx, data, pathFlag, name);
      ctx.note(`${formatBytes(data.length)}, saved to ${saved}`);
      return;
    }
    case "eval": {
      const src = pos(ctx, 0, '"<function>"');
      const element = ctx.args.positional[1]
        ? serializeTarget(parseTarget(ctx.args.positional[1].text))
        : undefined;
      const fnSource = element
        ? `(el) => { const __fn = (${src}); return typeof __fn === "function" ? __fn(el) : __fn; }`
        : `() => { const __fn = (${src}); return typeof __fn === "function" ? __fn() : __fn; }`;
      const result = await driver.evaluate(fnSource, element);
      ctx.print(
        cap(compactJson(result), readCap(ctx.args.flags.max), "return less"),
      );
      return;
    }
    case "console": {
      const entries = [...driver.consoleEntries, ...driver.uncaughtEntries]
        .filter(
          (entry) =>
            !ctx.args.flags.errors ||
            entry.type === "error" ||
            entry.type === "uncaught",
        )
        .sort((a, b) => a.seq - b.seq);
      ctx.print(
        entries.length
          ? capTail(
              entries
                .map(
                  (entry) =>
                    `[${entry.type}] ${entry.text}${entry.location ? ` (${entry.location})` : ""}`,
                )
                .join("\n"),
              readCap(ctx.args.flags.max),
            )
          : "(no messages)",
      );
      return;
    }
    case "requests": {
      const filter =
        typeof ctx.args.flags.filter === "string"
          ? ctx.args.flags.filter
          : undefined;
      const lines = driver.requests
        .filter(
          (req) =>
            (ctx.args.flags.static || !STATIC_TYPES.has(req.resourceType)) &&
            (!filter || req.url.includes(filter)),
        )
        .map((req) => {
          const status = req.status ?? req.failure ?? "pending";
          return `#${req.id} ${req.method} ${status} ${req.url}`;
        });
      ctx.print(
        lines.length
          ? capTail(lines.join("\n"), readCap(ctx.args.flags.max))
          : "(no requests)",
      );
      return;
    }
    case "request": {
      const id = Number(pos(ctx, 0, "<id>").replace(/^#/, ""));
      const entry = driver.requests.find((item) => item.id === id);
      if (!entry) throw new StepError(`No request #${id}. Run \`requests\``);
      const lines = [`${entry.method} ${entry.url}`];
      if (entry.failure) lines.push(`Failed: ${entry.failure}`);
      if (entry.status !== undefined) {
        lines.push(`Status: ${entry.status} ${entry.statusText ?? ""}`);
      }
      if (ctx.args.flags.body) {
        const body = await driver
          .getResponseBody(entry.requestId)
          .catch(() => "");
        lines.push(body ? `Body:\n${body}` : "Body: (not available)");
      }
      ctx.print(
        cap(lines.join("\n"), readCap(ctx.args.flags.max), "omit --body"),
      );
      return;
    }
    case "bidi": {
      await runBiDiProtocolCommand(ctx, driver);
      return;
    }
    default: {
      throw new StepError(
        `Command ${def.name} is not supported on Firefox BiDi tabs`,
      );
    }
  }
}
