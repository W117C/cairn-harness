#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const DESKTOP = resolve(__dirname, "../..");
const ROOT = resolve(DESKTOP, "../..");
const OUTPUT = join(DESKTOP, "outputs/claude-parity-p2-2026-11-27");
const LOGS = join(OUTPUT, "logs");
const SUMMARY = join(OUTPUT, "summary.json");
mkdirSync(LOGS, { recursive: true });

// p2-evidence runs after finalizedAt and verification are written below.
const focusedFiles = [
  "tests/composer-official-dock.test.tsx",
  "tests/composer-attach.test.tsx",
  "tests/approval-card.test.tsx",
  "tests/model-picker-axis.test.tsx",
  "tests/queue-key.test.ts",
  "tests/context-pane.test.tsx",
  "tests/post-send-suggestions.test.tsx",
  "tests/quick-starts-ui.test.tsx",
  "tests/composer-rework.test.tsx",
  "tests/gallery-fixture-parity.test.ts",
  "tests/locale-runtime.test.ts",
  "tests/locale-selector.test.tsx",
  "tests/sidebar-locale.test.tsx",
];
const commands = [
  { id: "parityReference", cwd: DESKTOP, args: ["pnpm", "parity:reference"] },
  { id: "focused", cwd: DESKTOP, args: ["pnpm", "exec", "vitest", "run", ...focusedFiles, "--config", "vitest.config.ts", "--maxWorkers=2"] },
  { id: "desktop", cwd: DESKTOP, args: ["pnpm", "exec", "vitest", "run", "--config", "vitest.config.ts", "--maxWorkers=2", "--exclude", "tests/p2-evidence.test.ts"] },
  { id: "core", cwd: ROOT, args: ["pnpm", "test:capped"] },
  { id: "typecheck", cwd: ROOT, args: ["node", "--import", "tsx", "scripts/typecheck.ts"] },
  { id: "desktopBoundary", cwd: ROOT, args: ["pnpm", "desktop-boundary-check"] },
  { id: "rendererLayer", cwd: ROOT, args: ["pnpm", "renderer-layer-check"] },
  { id: "docsCheck", cwd: ROOT, args: ["pnpm", "docs-check"] },
  { id: "diffCheck", cwd: ROOT, args: ["git", "diff", "--check"] },
];

function countLog(text) {
  const files = text.match(/Test Files\s+([^\n]+)\((\d+)\)/);
  const tests = text.match(/Tests\s+([^\n]+)\((\d+)\)/);
  return {
    status: files !== null && tests !== null && !/\bfailed\b/.test(files[1]) && !/\bfailed\b/.test(tests[1]) ? "pass" : "fail",
    files: files ? Number(files[2]) : null,
    tests: tests ? Number(tests[2]) : null,
    failed: tests ? Number(tests[1].match(/(\d+) failed/)?.[1] ?? 0) : null,
    skipped: tests ? Number(tests[1].match(/(\d+) skipped/)?.[1] ?? 0) : null,
    concurrency: tests ? "--maxWorkers=2" : null,
  };
}

const summary = JSON.parse(readFileSync(SUMMARY, "utf8"));
const p1Summary = JSON.parse(readFileSync(join(DESKTOP, "outputs/claude-parity-p1-2026-11-25/summary.json"), "utf8"));
if (summary.rendererDigest !== p1Summary.rendererDigest || summary.head !== p1Summary.head) {
  throw new Error("P1 baseline is stale; refresh P1 evidence before finalizing P2 verification.");
}
summary.p1Baseline = {
  commit: null,
  rendererDigest: p1Summary.rendererDigest,
  evidencePath: "outputs/claude-parity-p1-2026-11-25/summary.json",
};
summary.p1BaselineRefreshedAt = new Date().toISOString();
const verification = {};
const commandRecords = [];
let failed = false;
for (const command of commands) {
  const printable = [command.args[0], ...command.args.slice(1)].join(" ");
  console.log(`[p2-verify] ${command.id}: ${printable}`);
  let status = "pass";
  let output = "";
  try {
    output = execFileSync(command.args[0], command.args.slice(1), {
      cwd: command.cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    status = "fail";
    failed = true;
    output = `${error.stdout ?? ""}${error.stderr ?? ""}${error.message ?? ""}`;
  }
  writeFileSync(join(LOGS, `${command.id}.log`), output);
  const counted = command.id === "focused" || command.id === "desktop" || command.id === "core" ? countLog(output) : {};
  verification[command.id] = { status, command: printable, cwd: command.cwd, log: `logs/${command.id}.log`, ...counted };
  commandRecords.push({ id: command.id, command: printable, cwd: command.cwd, status, log: `logs/${command.id}.log` });
  console.log(`[p2-verify] ${command.id}: ${status}${counted.tests === null ? "" : ` (${counted.files} files / ${counted.tests} tests, ${counted.skipped} skipped)`}`);
}

summary.finalizedAt = new Date().toISOString();
summary.commands = [
  "pnpm --filter cairn-desktop parity:p2",
  ...commandRecords.map((entry) => {
    if (entry.cwd === ROOT) return entry.command;
    return entry.command.startsWith("pnpm exec ")
      ? entry.command.replace("pnpm exec ", "pnpm --filter cairn-desktop exec ")
      : entry.command.replace("pnpm ", "pnpm --filter cairn-desktop ");
  }),
];
summary.verification = verification;
summary.verificationLogs = commandRecords;
summary.failures = [
  ...summary.checks.filter((entry) => entry.ok !== true),
  ...commandRecords.filter((entry) => entry.status !== "pass").map((entry) => ({ name: entry.id, ok: false, detail: entry.log })),
];
writeFileSync(SUMMARY, `${JSON.stringify(summary, null, 2)}\n`);

const evidenceArgs = ["pnpm", "exec", "vitest", "run", "tests/p2-evidence.test.ts", "--config", "vitest.config.ts", "--maxWorkers=2"];
let evidenceStatus = "pass";
let evidenceOutput = "";
try {
  evidenceOutput = execFileSync(evidenceArgs[0], evidenceArgs.slice(1), {
    cwd: DESKTOP,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (error) {
  evidenceStatus = "fail";
  failed = true;
  evidenceOutput = `${error.stdout ?? ""}${error.stderr ?? ""}${error.message ?? ""}`;
}
writeFileSync(join(LOGS, "evidenceJudge.log"), evidenceOutput);
const evidenceCounted = countLog(evidenceOutput);
const evidencePrintable = "pnpm --filter cairn-desktop exec vitest run tests/p2-evidence.test.ts --config vitest.config.ts --maxWorkers=2";
verification.evidenceJudge = { status: evidenceStatus, command: evidencePrintable, cwd: DESKTOP, log: "logs/evidenceJudge.log", ...evidenceCounted };
commandRecords.push({ id: "evidenceJudge", command: evidencePrintable, cwd: DESKTOP, status: evidenceStatus, log: "logs/evidenceJudge.log" });
summary.commands.push(evidencePrintable);
summary.verification = verification;
summary.verificationLogs = commandRecords;
summary.failures = [
  ...summary.checks.filter((entry) => entry.ok !== true),
  ...commandRecords.filter((entry) => entry.status !== "pass").map((entry) => ({ name: entry.id, ok: false, detail: entry.log })),
];
writeFileSync(SUMMARY, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`[p2-verify] evidenceJudge: ${evidenceStatus}${evidenceCounted.tests === null ? "" : ` (${evidenceCounted.files} files / ${evidenceCounted.tests} tests, ${evidenceCounted.skipped} skipped)`}`);
console.log(`[p2-verify] ${failed ? "FAIL" : "PASS"}; evidence=${summary.status}; summary=${SUMMARY}`);
process.exit(failed ? 1 : 0);
