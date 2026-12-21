import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const steps = [
  { name: "build:preload", args: ["run", "build:preload"] },
  { name: "vite build", args: ["exec", "vite", "build"] },
  { name: "tsc --noEmit", args: ["exec", "tsc", "-p", "tsconfig.json", "--noEmit"] },
];

function runStep(step) {
  return new Promise((resolve) => {
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({
        name: step.name,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        ...result,
      });
    };
    const child = spawn(pnpmCmd, step.args, {
      cwd: desktopDir,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => finish({ code: 1, signal: null, error }));
    child.on("close", (code, signal) => finish({ code: code ?? 1, signal, error: null }));
  });
}

const results = await Promise.all(steps.map(runStep));
let failed = false;
for (const r of results) {
  if (r.stdout.length > 0) process.stdout.write(r.stdout);
  if (r.stderr.length > 0) process.stderr.write(r.stderr);
  if (r.error !== null) {
    failed = true;
    process.stderr.write(`[build-parallel] ${r.name} failed to start: ${r.error.message}\n`);
  } else if (r.signal !== null) {
    failed = true;
    process.stderr.write(`[build-parallel] ${r.name} terminated by signal ${r.signal}\n`);
  } else if (r.code !== 0) {
    failed = true;
    process.stderr.write(`[build-parallel] ${r.name} exited with code ${String(r.code)}\n`);
  }
}
if (failed) process.exitCode = 1;
