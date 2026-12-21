// 随包运行时判卷：DMG 安装后不应依赖本机 Node / pnpm / python3。
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ptyCommand } from "../src/main/terminal-host";
// @ts-expect-error -- package.mjs is plain ESM without a declaration file.
import { resolveBundledRuntimeInputs } from "../scripts/package.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");
const temporary: string[] = [];
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("随包运行时与原生 PTY 助手", () => {
  it("打包输入从构建机的 node 与 pnpm 解析，可显式覆盖", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-runtime-"));
    temporary.push(dir);
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "pnpm.mjs"), "");
    expect(resolveBundledRuntimeInputs({ CAIRN_NODE_BIN: process.execPath, CAIRN_PNPM_DIR: dir }))
      .toEqual({ nodeBin: process.execPath, pnpmDir: dir });
    expect(() => resolveBundledRuntimeInputs({ CAIRN_NODE_BIN: process.execPath, CAIRN_PNPM_DIR: tmpdir() }))
      .toThrow(/bin\/pnpm\.mjs/);
    expect(() => resolveBundledRuntimeInputs({ CAIRN_NODE_BIN: join(dir, "missing-node"), CAIRN_PNPM_DIR: dir }))
      .toThrow(/CAIRN_NODE_BIN/);
  });

  it("PTY 命令优先用 CAIRN_PTY_HELPER 覆盖，否则开发态回退 python3 桥", () => {
    expect(ptyCommand({ CAIRN_PTY_HELPER: "/tmp/cairn-pty" })).toEqual({ command: "/tmp/cairn-pty", args: [] });
    const fallback = ptyCommand({});
    expect(fallback.command).toBe("python3");
    expect(fallback.args[0]).toBe("-c");
  });

  it("打包脚本内置运行时、编译 PTY 助手，主进程把随包 PATH 前置", () => {
    const pkg = read("scripts/package.mjs");
    for (const needle of ["bundleRuntime", "verifyBundledRuntime", "CAIRN_NODE_BIN", "CAIRN_PNPM_DIR", "cairn-pty"]) {
      expect(pkg, needle).toContain(needle);
    }
    expect(existsSync(join(root, "src/main/cairn-pty.c"))).toBe(true);
    expect(read("src/main/index.ts")).toContain("augmentBundledRuntimePath");
    expect(read("src/main/terminal-host.ts")).toContain("\"runtime\", \"bin\", \"cairn-pty\"");
  });
});
