// 项目层记忆**读**路径的归属校验（2026-12-11，mem 审计安全问题）。
//
// 写端从 2026-10 起就拒绝软链（projectMemoryWritePath 的 resolveDeepest 判据），读端没有对应闸。
// 实测：把 .agent/ARCHITECTURE.md 做成软链指向 /tmp 下的文件 → buildMemoryInjectionSafe 的
// ARCHITECTURE 块**逐字出现该文件内容** ⇒ 被克隆/被投放的工作区可以在每一轮把用户可读的任意
// 文件（密钥、其它项目）送进模型上下文。
//
// 判卷钉两条边界：软链必须不注入（且出声）/ 正常文件必须照常注入（不能因为加闸就整块失效）。
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMemoryInjectionSafe } from "../src/agent/memory/inject";

function ws(): string {
  const dir = mkdtempSync(join(tmpdir(), "mem-symlink-"));
  mkdirSync(join(dir, ".agent", "memory"), { recursive: true });
  return dir;
}

describe("项目层记忆读路径：软链不许进注入", () => {
  it("ARCHITECTURE 是软链 ⇒ 外部内容不进注入，且明确出声", async () => {
    const dir = ws();
    const outside = join(tmpdir(), "outside-secret-" + String(process.pid) + "-" + String(Date.now()) + ".txt");
    const warnings: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((m) => { warnings.push(String(m)); });
    try {
      writeFileSync(outside, "SECRET_ROOT_FILE_CANARY 绝不该进模型上下文\n", "utf8");
      symlinkSync(outside, join(dir, ".agent", "ARCHITECTURE.md"));
      const r = await buildMemoryInjectionSafe({ workspace: dir, queryText: "", principal: { kind: "agent" } as never });
      const text = JSON.stringify(r.injection ?? r);
      expect(text, "外部文件内容被读进注入了").not.toContain("SECRET_ROOT_FILE_CANARY");
      expect(warnings.join("\n"), "跳过了却没出声（静默降级）").toMatch(/符号链接|软链/);
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { force: true });
    }
  });

  it("正常文件必须照常注入（加闸不能把整块打死）", async () => {
    const dir = ws();
    try {
      writeFileSync(join(dir, ".agent", "ARCHITECTURE.md"), "# 架构\n本项目分三层。\n", "utf8");
      const r = await buildMemoryInjectionSafe({ workspace: dir, queryText: "", principal: { kind: "agent" } as never });
      const text = JSON.stringify(r.injection ?? r);
      expect(text).toContain("本项目分三层");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
