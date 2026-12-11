import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { TrustStore } from "../src/agent/plugins/trust";

const trustModule = new URL("../src/agent/plugins/trust.ts", import.meta.url).href;
const fingerprint = "6a8146bf60c8f5e8645bc326710c2f85";
const writer = `
  import { syncBuiltinESMExports } from "node:module";
  import fs from "node:fs/promises";
  const [module, file, root, fingerprint, pause] = process.argv.slice(1);
  if (pause === "yes") {
    const rename = fs.rename;
    fs.rename = async (source, target) => {
      if (target === file) {
        const resume = new Promise((resolve) => process.once("message", resolve));
        process.send("staged");
        await resume;
      }
      return rename(source, target);
    };
    syncBuiltinESMExports();
  }
  const { TrustStore } = await import(module);
  if (pause !== "yes") process.send("started");
  try {
    await new TrustStore(file).decide(root, true, fingerprint);
  } finally {
    process.disconnect();
  }
`;

function startWriter(file: string, plugin: string, pause = false) {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", writer, trustModule,
    file, plugin, fingerprint, pause ? "yes" : "no"], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  child.stderr?.setEncoding("utf8");
  let stderr = "";
  child.stderr?.on("data", (text: string) => { stderr += text; });
  const closed = once(child, "close").then(([code]) => ({ code, stderr }));
  const ready = Promise.race([
    once(child, "message").then(([message]) => message),
    closed.then((result) => { throw new Error("writer closed before its checkpoint: " + result.stderr); }),
  ]);
  return { child, closed, ready };
}

it("桌面和内核进程同时登记决定，两份决定都能写入", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-cross-process-trust-"));
  const file = join(root, "trust.json");
  const report = join(root, "report");
  const inventory = join(root, "inventory");
  const first = startWriter(file, report, true);
  let second: ReturnType<typeof startWriter> | undefined;
  try {
    expect(await first.ready).toBe("staged");
    second = startWriter(file, inventory);
    expect(await second.ready).toBe("started");
    await Promise.race([second.closed, delay(250)]);
    first.child.send("publish");
    for (const result of await Promise.all([first.closed, second.closed])) {
      expect(result.code, result.stderr).toBe(0);
    }
    const reader = new TrustStore(file);
    expect(await reader.status(report, fingerprint)).toBe("trusted");
    expect(await reader.status(inventory, fingerprint)).toBe("trusted");
  } finally {
    if (first.child.connected) first.child.kill();
    if (second?.child.connected) second.child.kill();
    await Promise.allSettled([first.closed, second?.closed]);
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
