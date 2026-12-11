import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";

const settingsModule = new URL("../src/main/settings.ts", import.meta.url).href;
const writer = `
  import fs from "node:fs/promises";
  import { syncBuiltinESMExports } from "node:module";
  const [module, file, operation] = process.argv.slice(1);
  if (operation === "desktop") {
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
  const { SettingsStore } = await import(module);
  const store = new SettingsStore(file);
  if (operation === "desktop") {
    await store.set({ theme: "dark", customInstructions: "saved in desktop", layout: { width: 42 } });
  } else {
    process.send("started");
    if (operation === "patch") {
      await store.set({ locale: "en-US", layout: { activePanel: "git" } });
    } else if (await store.importCustomInstructions("imported legacy instructions")) {
      throw new Error("import overwrote existing user instructions");
    }
  }
  process.disconnect();
`;

function startWriter(file: string, operation: "desktop" | "patch" | "import") {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval",
    writer, settingsModule, file, operation], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (text: string) => { stderr += text; });
  const closed = once(child, "close").then(([code]) => ({ code, stderr }));
  const ready = Promise.race([
    once(child, "message").then(([message]) => message),
    closed.then((result) => { throw new Error("settings writer closed before checkpoint: " + result.stderr); }),
  ]);
  return { child, ready, closed };
}

it.each(["patch", "import"] as const)("keeps both processes' settings during %s", async (operation) => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-settings-process-"));
  const file = join(dir, "settings.json");
  await writeFile(file, JSON.stringify({ unknownSetting: { count: 1 } }));
  const first = startWriter(file, "desktop");
  let second: ReturnType<typeof startWriter> | undefined;
  try {
    expect(await first.ready).toBe("staged");
    second = startWriter(file, operation);
    expect(await second.ready).toBe("started");
    await Promise.race([second.closed, delay(250)]);
    first.child.send("publish");
    for (const result of await Promise.all([first.closed, second.closed])) {
      expect(result.code, result.stderr).toBe(0);
    }
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      theme: "dark",
      customInstructions: "saved in desktop",
      layout: { width: 42, ...(operation === "patch" ? { activePanel: "git" } : {}) },
      ...(operation === "patch" ? { locale: "en-US" } : {}),
      unknownSetting: { count: 1 },
    });
  } finally {
    if (first.child.connected) first.child.kill();
    if (second?.child.connected) second.child.kill();
    await Promise.allSettled([first.closed, second?.closed]);
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
