import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gateToolSpecs } from "../src/agent/session-provider";
import { read_file } from "../src/tools/read_file";
import type { ToolContext } from "../src/tools/base";

let workspace = "";

afterEach(async () => {
  if (workspace !== "") await rm(workspace, { recursive: true, force: true });
  workspace = "";
});

async function context(): Promise<ToolContext> {
  workspace = await mkdtemp(join(tmpdir(), "read-file-focus-"));
  return { workspace };
}

describe("read_file focus_line", () => {
  it("真实读取单文件，只发送报错行前后各 3 行并标注真实行号", async () => {
    const ctx = await context();
    const lines = Array.from({ length: 20 }, (_, index) => `row-${String(index + 1)}`);
    lines[5] = "UNRELATED-BEFORE";
    lines[9] = "TARGET-ERROR";
    lines[13] = "UNRELATED-AFTER";
    await writeFile(join(workspace, "trace.log"), lines.join("\n") + "\n", "utf8");

    const result = await read_file.run({ path: "trace.log", focus_line: 10 }, ctx);

    expect(result.ok).toBe(true);
    expect(result.output.split("\n")[0]).toBe(
      "[focus: 第 7-13 行（共 20 行；前 6 行已省略、后 7 行已省略）]",
    );
    expect(result.output).toContain("7 | row-7");
    expect(result.output).toContain("10 | TARGET-ERROR");
    expect(result.output).toContain("13 | row-13");
    expect(result.output).not.toContain("UNRELATED-BEFORE");
    expect(result.output).not.toContain("UNRELATED-AFTER");
  });

  it("首行、末行和越界行都使用真实 1-based 边界", async () => {
    const ctx = await context();
    await writeFile(
      join(workspace, "edges.txt"),
      ["first", "second", "third", "fourth", "fifth", "sixth"].join("\n") + "\n",
      "utf8",
    );

    const first = await read_file.run({ path: "edges.txt", focus_line: 1 }, ctx);
    expect(first.output.split("\n")[0]).toBe(
      "[focus: 第 1-4 行（共 6 行；后 2 行已省略）]",
    );
    expect(first.output).toContain("1 | first");
    expect(first.output).not.toContain("5 | fifth");

    const last = await read_file.run({ path: "edges.txt", focus_line: 6 }, ctx);
    expect(last.output.split("\n")[0]).toBe(
      "[focus: 第 3-6 行（共 6 行；前 2 行已省略）]",
    );
    expect(last.output).toContain("6 | sixth");
    expect(last.output).not.toContain("2 | second");

    await expect(read_file.run({ path: "edges.txt", focus_line: 7 }, ctx))
      .rejects.toThrow(/focus_line 7 超出文件范围（共 6 行）/);
  });

  it("focus_line 与 offset/limit/paths 冲突时明确拒绝，非法行号不静默回退", async () => {
    const ctx = await context();
    await writeFile(join(workspace, "a.txt"), "one\ntwo\nthree\n", "utf8");

    await expect(read_file.run({ path: "a.txt", focus_line: 2, offset: 1 }, ctx))
      .rejects.toThrow(/focus_line 不能与 offset\/limit 同时使用/);
    await expect(read_file.run({ path: "a.txt", focus_line: 2, limit: 1 }, ctx))
      .rejects.toThrow(/focus_line 不能与 offset\/limit 同时使用/);
    await expect(read_file.run({ paths: ["a.txt"], focus_line: 2 }, ctx))
      .rejects.toThrow(/focus_line 只支持单文件 path/);
    for (const invalid of [0, -1, 1.5, "2", null]) {
      await expect(read_file.run({ path: "a.txt", focus_line: invalid }, ctx))
        .rejects.toThrow(/focus_line 必须是 1-based 正整数/);
    }
  });

  it("原 offset/limit 调用保持无行号前缀和原提示语义", async () => {
    const ctx = await context();
    await writeFile(join(workspace, "plain.txt"), "one\ntwo\nthree\nfour\n", "utf8");

    const result = await read_file.run({ path: "plain.txt", offset: 2, limit: 2 }, ctx);

    expect(result.output.split("\n").slice(0, 2)).toEqual(["two", "three"]);
    expect(result.output).not.toMatch(/^\d+ \| /m);
    expect(result.output).toContain("[truncated: 从第 2 行起共 4 行，仅显示 2 行；可用 offset/limit 继续读]");
  });

  it("聚焦读取仍拒绝二进制，也不能绕过工作区权限", async () => {
    const ctx = await context();
    const binary = Buffer.concat([
      Buffer.from("a\u0000b\nsecond\nthird\nfourth\nfifth\nsixth\n", "utf8"),
      Buffer.alloc(70 * 1024, 0x61),
    ]);
    await writeFile(join(workspace, "binary.bin"), binary);

    await expect(read_file.run({ path: "binary.bin", focus_line: 2 }, ctx))
      .rejects.toThrow(/二进制/);
    await expect(read_file.run({ path: "/etc/passwd", focus_line: 1 }, ctx))
      .rejects.toThrow(/只允许 workspace 相对路径/);
  });

  it("聚焦输出仍受单行和 50KB 总帽约束", async () => {
    const ctx = await context();
    const lines = Array.from({ length: 20 }, (_, index) =>
      index >= 6 && index <= 12 ? "汉".repeat(3000) : `row-${String(index + 1)}`,
    );
    await writeFile(join(workspace, "wide.txt"), lines.join("\n") + "\n", "utf8");

    const result = await read_file.run({ path: "wide.txt", focus_line: 10 }, ctx);

    expect(result.output).toContain("[行截断]");
    expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(50 * 1024);
  });

  it("大文件首部聚焦不误读后续，16 MB 外目标明确失败", async () => {
    const ctx = await context();
    const row = "row\n";
    const targetBytes = 16 * 1024 * 1024 + 1;
    await writeFile(
      join(workspace, "large.log"),
      Buffer.from(row.repeat(Math.ceil(targetBytes / row.length))),
    );

    const early = await read_file.run({ path: "large.log", focus_line: 2 }, ctx);
    expect(early.output.split("\n")[0]).toBe(
      "[focus: 第 1-5 行（后续未扫描）]",
    );
    expect(early.output).toContain("2 | row");

    await expect(read_file.run({ path: "large.log", focus_line: 5_000_000 }, ctx))
      .rejects.toThrow(/focus_line 5000000 超出前 16 MB 扫描范围/);
  });

  it("普通文件在第二块凑齐窗口后停读，不伪造总行数或 16 MB 状态", async () => {
    const ctx = await context();
    const prefix = "a".repeat(65_535) + "\n" +
      ["second", "third", "fourth", "fifth", "sixth"].join("\n") + "\n";
    const size = 128 * 1024;
    const marker = "SECOND-BLOCK-OMITTED-";
    const filler = marker.repeat(Math.ceil((size - Buffer.byteLength(prefix)) / marker.length))
      .slice(0, size - Buffer.byteLength(prefix));
    await writeFile(join(workspace, "two-blocks.txt"), prefix + filler, "utf8");

    const result = await read_file.run({ path: "two-blocks.txt", focus_line: 2 }, ctx);

    expect(result.output.split("\n")[0]).toBe("[focus: 第 1-5 行（后续未扫描）]");
    expect(result.output).toContain("2 | second");
    expect(result.output).not.toContain("SECOND-BLOCK-OMITTED");
    expect(result.output).not.toContain("文件超过 16 MB");
    expect(result.output).not.toMatch(/共 \d+ 行/);
  });

  it("UTF-8 字符跨 64 KiB 读取块时仍正确解码", async () => {
    const ctx = await context();
    const firstLine = "a".repeat(65_535) + "\n";
    const content = firstLine +
      ["中UTF8-EDGE", "third", "fourth", "fifth", "sixth"].join("\n") + "\n" +
      "SECOND-BLOCK-OMITTED";
    await writeFile(join(workspace, "utf8-boundary.txt"), content, "utf8");

    const result = await read_file.run({ path: "utf8-boundary.txt", focus_line: 2 }, ctx);

    expect(result.output.split("\n")[0]).toBe("[focus: 第 1-5 行（后续未扫描）]");
    expect(result.output).toContain("2 | 中UTF8-EDGE");
    expect(result.output).not.toContain("�");
    expect(result.output).not.toContain("SECOND-BLOCK-OMITTED");
  });

  it("模型可见定义包含简短、可执行的 focus_line 契约", () => {
    const spec = gateToolSpecs().find((candidate) => candidate.function.name === "read_file");
    const schema = spec?.function.parameters as {
      properties?: Record<string, { type?: string; minimum?: number; description?: string }>;
    };
    const focus = schema?.properties?.focus_line;

    expect(spec?.function.description).toContain("focus_line");
    expect(focus).toMatchObject({ type: "integer", minimum: 1 });
    expect(focus?.description).toContain("前后各 3 行");
    expect(focus?.description).toContain("不能与 offset/limit 或 paths");
  });
});
