#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { program } from "commander";

import { DEFAULT_FIREFOX_BIDI_PORT } from "@cobrowser/protocol";

import type { Capability } from "@/contracts";
import { runThin } from "@/thin/server";
import { VERSION } from "@/version";

const CAPABILITIES: Capability[] = ["cdp", "bidi"];

program
  .name("cobrowser")
  .version(VERSION)
  .option(
    "--caps <list>",
    `optional capabilities, comma-separated: ${CAPABILITIES.join(", ")}`,
  )
  .option(
    "--port <port>",
    "use the daemon on this port only (set the same port in the extension)",
  )
  .action(async (options: { caps?: string; port?: string }) => {
    const requested = (options.caps ?? "")
      .split(",")
      .map((cap) => cap.trim())
      .filter(Boolean);
    const unknown = requested.filter(
      (cap) => !CAPABILITIES.includes(cap as Capability),
    );
    if (unknown.length > 0) {
      console.error(
        `Unknown capabilities: ${unknown.join(", ")}. Available: ${CAPABILITIES.join(", ")}`,
      );
      process.exit(1);
    }
    const port = options.port ? Number.parseInt(options.port, 10) : undefined;
    if (port !== undefined && !(port > 0 && port < 65536)) {
      console.error(`Invalid port: ${options.port}`);
      process.exit(1);
    }
    await runThin({ capabilities: requested as Capability[], port });
  });

program
  .command("launch-firefox")
  .description(
    "Launch Mozilla Firefox with WebDriver BiDi enabled (--remote-debugging-port) for CoBrowser",
  )
  .option(
    "--port <port>",
    "WebDriver BiDi Remote Agent port",
    String(DEFAULT_FIREFOX_BIDI_PORT),
  )
  .option("--profile <name>", "Firefox profile name (-P)")
  .option("--binary <path>", "Path to Firefox executable")
  .action((options: { port: string; profile?: string; binary?: string }) => {
    const port = Number.parseInt(options.port, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error(`Invalid BiDi port: ${options.port}`);
      process.exit(1);
    }
    const binary = options.binary ?? findFirefoxBinary();
    const args = [`--remote-debugging-port=${port}`];
    if (options.profile) {
      args.push("-P", options.profile);
    }
    const child = spawn(binary, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    console.log(
      `Launched Firefox (${binary}) with ${args.join(" ")}.\nSet BiDi port to ${port} in CoBrowser Firefox extension settings if changed.`,
    );
  });

function findFirefoxBinary(): string {
  if (process.platform === "darwin") {
    const macApp = "/Applications/Firefox.app/Contents/MacOS/firefox";
    if (existsSync(macApp)) return macApp;
  } else if (process.platform === "win32") {
    const winExe = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
    if (existsSync(winExe)) return winExe;
  }
  return "firefox";
}

program.parse(process.argv);
