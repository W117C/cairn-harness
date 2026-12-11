// shell 写原语的敏感落点（2026-12-10 审计追出）：静态威胁表只认 `>` 形状，
// `cp` / `tee` / `sed -i` / `dd of=` / `git config` 这些形状旧实现按 L4-pass 免批，
// 而 auto 档是可持久化的默认档 ⇒ 一次调用就能植入 `.git/hooks/pre-commit`。
// 本判卷钉两半：敏感落点必须抬到送审；普通落点不许被误伤。
import { describe, expect, it } from "vitest";
import { evaluate, newAutonomySession } from "../src/permissions";

function auto(): ReturnType<typeof newAutonomySession> {
  const s = newAutonomySession("auto", { rules: [], sandboxAvailable: true, sessionScopes: new Set<string>() });
  s.planBlocked = () => false;
  return s;
}

describe("shell 写目标通道：敏感落点必须抬到送审", () => {
  it.each([
    ["cp /tmp/payload .git/hooks/pre-commit", "cp 末位落点"],
    ["tee .git/hooks/pre-commit", "tee 全参"],
    ["sed -i s/a/b/ .git/config", "sed -i 位置参数"],
    ["dd if=/tmp/payload of=.git/config", "dd of="],
    ["git rm -- .git/config", "git rm 目标"],
  ])("%s（%s）⇒ ask", (command) => {
    expect(evaluate("run_shell", { command }, auto())).toMatchObject({ verdict: "ask", layer: "L4-risk" });
  });

  it("路径别名与字面同判：`.git//hooks/x` 不许因为多一个斜杠免批", () => {
    const literal = evaluate("run_shell", { command: "printf cGk= > .git/hooks/pre-commit" }, auto());
    const alias = evaluate("run_shell", { command: "printf cGk= > .git//hooks/pre-commit" }, auto());
    expect(literal).toMatchObject({ verdict: "ask", layer: "L4-risk" });
    expect(alias).toMatchObject({ verdict: "ask", layer: "L4-risk" });
  });

  it("git config 改写执行面 ⇒ ask；只读查询不抬", () => {
    expect(evaluate("run_shell", { command: "git config core.hooksPath .evil-hooks" }, auto()))
      .toMatchObject({ verdict: "ask", layer: "L4-risk" });
    expect(evaluate("run_shell", { command: "git config --global alias.ci commit" }, auto()))
      .toMatchObject({ verdict: "ask", layer: "L4-risk" });
    expect(evaluate("run_shell", { command: "git config --get core.hooksPath" }, auto()).verdict).toBe("approve");
    expect(evaluate("run_shell", { command: "git config --get-regexp core.pager" }, auto()).verdict).toBe("approve");
  });

  it("负控：普通写/读落点保持免批", () => {
    for (const command of ["cp src/a.ts src/b.ts", "sed -i s/a/b/ src/a.ts", "echo hi > out.log"]) {
      expect(evaluate("run_shell", { command }, auto()).verdict).toBe("approve");
    }
  });
});
