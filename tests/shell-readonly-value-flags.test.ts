// 只读 shell 白名单里的**取值型长 flag**（2026-12-10）。
//
// 动因是实测：`git log --since=2026-12-05 --pretty='%h %ad %s' | head -50` 是纯只读查询，
// 却被 `--xxx=yyy 一律拒绝` 判成写面 ⇒ `mayHaveWrittenDisk` 回 true ⇒ `wroteThisRun` 被误置
// ⇒ 跑完一次只读查询就白跑一拍 auto-verify（typecheck + lint + test）。真实会话命中过两次。
//
// 这组判卷的**另一半更重要**：放行不能顺带把危险面打开。`--output=`（写任意路径）、
// `--ext-diff`（外部 diff 驱动）、`--exec-path=`（换可执行目录）、`-ccore.fsmonitor=`（配置注入）
// 必须继续被拒——它们是这条白名单当初存在的理由。
import { describe, expect, it } from "vitest";
import { isReadOnlyShellCommand } from "../src/agent/worker-shell-tools";
import { mayHaveWrittenDisk } from "../src/agent/write-face";

describe("只读 shell 的取值型长 flag", () => {
  it("放行：值只影响筛选/排版的 flag（实测误判的那条是第一条）", () => {
    for (const cmd of [
      "git log --since=2026-12-05 --pretty=%h | head -50",
      "git log --until=2026-12-10 --oneline",
      "git log --author=me --max-count=5",
      "git log --grep=fix --date=iso --format=%s",
      "git show --stat-width=80 --diff-filter=M",
    ]) {
      const g = isReadOnlyShellCommand(cmd);
      expect(g.ok, cmd + " 应判只读，却被拒：" + String(g.why)).toBe(true);
      expect(mayHaveWrittenDisk("run_shell", { command: cmd }), cmd + " 不该被当成写盘").toBe(false);
    }
  });

  it("危险面一个都不许被顺带放行", () => {
    for (const cmd of [
      "git log --output=/tmp/x",
      "git log --ext-diff",
      "git --exec-path=/tmp log",
      "git -ccore.fsmonitor=/tmp/x log",
      "rg --pre=/tmp/x foo",
      "rg --hostname-bin=/tmp/x foo",
    ]) {
      const g = isReadOnlyShellCommand(cmd);
      expect(g.ok, cmd + " 必须仍被拒（放行面没有被扩大）").toBe(false);
    }
  });

  it("名单外的长 flag 仍然一票否决（默认拒是这条规则的价值）", () => {
    const g = isReadOnlyShellCommand("git log --unknown-flag=1");
    expect(g.ok).toBe(false);
    expect(String(g.why)).toContain("长 flag 赋值形式");
  });

  it("判据只看 flag 名：值里带路径/引号也不改变判定", () => {
    // 值里出现 / 或 % 不影响 —— 值不参与执行面选择
    expect(isReadOnlyShellCommand("git log --pretty=/etc/passwd").ok).toBe(true);
    expect(isReadOnlyShellCommand("git log --author=a@b.c").ok).toBe(true);
  });
});
