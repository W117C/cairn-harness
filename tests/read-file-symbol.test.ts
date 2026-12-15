import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { __resetLangCache, __setWts } from "../src/agent/map/parse";
import { planSurfaceBudget } from "../src/agent/model-surface";
import { gateToolSpecs, sessionToolSpecs } from "../src/agent/session-provider";
import { sidechatToolSpecs } from "../src/agent/sidechat";
import type { GlmToolSpec } from "../src/providers/glm";
import { read_file } from "../src/tools/read_file";
import type { ToolContext } from "../src/tools/base";

let workspace = "";

afterEach(async () => {
  if (workspace !== "") await rm(workspace, { recursive: true, force: true });
  workspace = "";
});

async function context(): Promise<ToolContext> {
  workspace = await mkdtemp(join(tmpdir(), "read-file-symbol-"));
  return { workspace };
}

function focusSymbolSchema(specs: readonly GlmToolSpec[]): Record<string, unknown> | undefined {
  const readSpec = specs.find((spec) => spec.function.name === "read_file");
  const parameters = readSpec?.function.parameters as {
    properties?: Record<string, Record<string, unknown>>;
  } | undefined;
  return parameters?.properties?.focus_symbol;
}

describe("read_file focus_symbol", () => {
  it("Python 文件按导入后的真实定义定位，只返回定义前后各 3 行", async () => {
    const ctx = await context();
    const source = [
      "from package import imported_name",
      "",
      "def target():",
      "    return imported_name()",
      "",
      "def next_function():",
      "    return None",
      "",
      "TAIL_SENTINEL = \"must not be returned\"",
    ].join("\n") + "\n";
    await writeFile(join(workspace, "importer.py"), source, "utf8");

    const result = await read_file.run({ path: "importer.py", focus_symbol: "target" }, ctx);

    expect(result.ok).toBe(true);
    expect(result.output).toContain("定义于第 3 行；显示第 1-6 行");
    expect(result.output).toContain("1 | from package import imported_name");
    expect(result.output).toContain("3 | def target():");
    expect(result.output).toContain("6 | def next_function():");
    expect(result.output).not.toContain("TAIL_SENTINEL");
  });

  it("TypeScript 同名引用不算定义，精确匹配唯一 def 后返回真实行号", async () => {
    const ctx = await context();
    const source = [
      "const before = target();",
      "export function target() {",
      "  return 1;",
      "}",
      "const after = target();",
      "",
      "",
      "export const tail = \"outside-window\";",
    ].join("\n") + "\n";
    await writeFile(join(workspace, "same-name.ts"), source, "utf8");

    const result = await read_file.run({ path: "same-name.ts", focus_symbol: "target" }, ctx);

    expect(result.output).toContain("定义于第 2 行；显示第 1-5 行");
    expect(result.output).toContain("2 | export function target() {");
    expect(result.output).not.toContain("outside-window");
  });

  it("大小写必须精确；无匹配时明确提示 grep 或 focus_line，不回退全文", async () => {
    const ctx = await context();
    await writeFile(
      join(workspace, "case.ts"),
      "export function Target() { return 1; }\nSECRET_BODY_SENTINEL\n",
      "utf8",
    );

    const error = await read_file.run({ path: "case.ts", focus_symbol: "target" }, ctx)
      .catch((caught: Error) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("仅匹配 kind=def，大小写敏感");
    expect((error as Error).message).toMatch(/grep.*focus_line/);
    expect((error as Error).message).not.toContain("SECRET_BODY_SENTINEL");
  });

  it("多条同名定义不任选一条，列出有限候选行并要求 focus_line", async () => {
    const ctx = await context();
    await writeFile(
      join(workspace, "duplicate.ts"),
      [
        "export function duplicate() { return 1; }",
        "export const duplicate = () => 2;",
      ].join("\n") + "\n",
      "utf8",
    );

    await expect(read_file.run({ path: "duplicate.ts", focus_symbol: "duplicate" }, ctx))
      .rejects.toThrow(/多个定义（第 1 行、第 2 行）；请用 focus_line 指定位置/);
  });

  it("非法名称、行参数冲突和批量路径冲突都在读取前拒绝", async () => {
    const ctx = await context();
    await writeFile(join(workspace, "args.ts"), "export function target() {}\n", "utf8");

    for (const invalid of [42, null, "", "   ", "line\nbreak", "tab\tname", "x".repeat(257)]) {
      await expect(read_file.run({ path: "args.ts", focus_symbol: invalid }, ctx))
        .rejects.toThrow(/focus_symbol/);
    }
    await expect(read_file.run({ focus_symbol: "target" }, ctx))
      .rejects.toThrow(/需要非空单文件 path/);
    await expect(read_file.run({ path: 42, focus_symbol: "target" }, ctx))
      .rejects.toThrow(/需要非空单文件 path/);
    await expect(read_file.run({ path: "   ", focus_symbol: "target" }, ctx))
      .rejects.toThrow(/需要非空单文件 path/);
    await expect(read_file.run({ path: "args.ts", focus_symbol: "target", focus_line: 1 }, ctx))
      .rejects.toThrow(/不能与 focus_line 同时使用/);
    await expect(read_file.run({ path: "args.ts", focus_symbol: "target", offset: 1 }, ctx))
      .rejects.toThrow(/不能与 offset\/limit 同时使用/);
    await expect(read_file.run({ path: "args.ts", focus_symbol: "target", limit: 1 }, ctx))
      .rejects.toThrow(/不能与 offset\/limit 同时使用/);
    await expect(read_file.run({ path: "args.ts", paths: ["args.ts"], focus_symbol: "target" }, ctx))
      .rejects.toThrow(/不能与 paths 同时使用/);
    await expect(read_file.run({ path: "args.ts", paths: [42], focus_symbol: "target" }, ctx))
      .rejects.toThrow(/不能与 paths 同时使用/);
  });

  it("目录、二进制、超大源码和未获批准的项目外路径均 fail closed", async () => {
    const ctx = await context();
    await mkdir(join(workspace, "src"));
    await expect(read_file.run({ path: "src", focus_symbol: "target" }, ctx))
      .rejects.toThrow(/仅支持常规文件/);

    await writeFile(
      join(workspace, "binary.ts"),
      Buffer.from([0x65, 0x78, 0x00, 0x70, 0x6f, 0x72, 0x74]),
    );
    await expect(read_file.run({ path: "binary.ts", focus_symbol: "target" }, ctx))
      .rejects.toThrow(/二进制/);

    await writeFile(join(workspace, "huge.ts"), Buffer.alloc(512 * 1024 + 1, 0x61));
    await expect(read_file.run({ path: "huge.ts", focus_symbol: "target" }, ctx))
      .rejects.toThrow(/不超过 512 KiB.*当前 524289 字节/);

    await expect(read_file.run({ path: "/etc/passwd", focus_symbol: "target" }, ctx))
      .rejects.toThrow(/只允许 workspace 相对路径/);
  });

  it("解析器失败只给稳定提示，不泄露本机路径或底层异常", async () => {
    const ctx = await context();
    await writeFile(join(workspace, "broken.ts"), "export function target() {}\n", "utf8");

    __setWts({} as never);
    __resetLangCache();
    try {
      const error = await read_file.run({ path: "broken.ts", focus_symbol: "target" }, ctx)
        .catch((caught: Error) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("解析失败（语法或解析器不可用）");
      expect((error as Error).message).toMatch(/grep.*focus_line/);
      expect((error as Error).message).not.toContain(workspace);
      expect((error as Error).message).not.toMatch(/tree-sitter|wasm|\/Users\//i);
    } finally {
      __setWts(null);
      __resetLangCache();
    }
  });
});

describe("read_file focus_symbol 模型面", () => {
  it("live、只读、sidechat 与预算降配后的 schema 都保留参数和长度约束", () => {
    const expected = {
      type: "string",
      minLength: 1,
      maxLength: 256,
    };
    const live = gateToolSpecs();
    const readOnly = gateToolSpecs("read-only");
    const sessionReadOnly = sessionToolSpecs({ mode: "read-only" }).specs;
    const sidechat = sidechatToolSpecs();
    const coreNames = new Set(live.map((spec) => spec.function.name));
    const budgeted = planSurfaceBudget({
      specs: readOnly,
      systemChars: 0,
      coreNames,
      limitChars: 1,
    }).specs;

    for (const specs of [live, readOnly, sessionReadOnly, sidechat, budgeted]) {
      expect(focusSymbolSchema(specs)).toMatchObject(expected);
    }
    expect(focusSymbolSchema(budgeted)?.description).toContain("≤256 字符");
  });

  it("工具说明要引导批量读取和 focus_symbol，并保留只读、路径与已读不重读约定，序列化总长不增加", () => {
    const specs = gateToolSpecs();
    const readSpec = specs.find((spec) => spec.function.name === "read_file");
    const description = readSpec?.function.description ?? "";

    expect(description).toContain("只读指定文件");
    expect(description).toContain("workspace 相对路径");
    expect(description).toContain("项目外附件");
    expect(description).toContain("要一次看多份小文件");
    expect(description).toContain("看函数定义用 focus_symbol");
    expect(description).toContain("已读内容勿重读");
    expect(JSON.stringify(specs).length).toBeLessThanOrEqual(19_718);
  });
});
