// 同名任务补时间（2026-12-02 业主第 6 条后半）：
// 「同名任务在列表里显示相对时间或摘要以便区分。」
//
// 判据为什么是「只有重复才补」：时间恒显会让每一行右侧都多一截数字，标题与时间抢位置，
// 读起来反而更吵。所以补时间这件事必须是**条件**的 —— 重复才补、不重复保持干净。
// 这条判卷同时钉三件事：重复行带时间、非重复行不带、比较按 trim 后的标题（首尾空白不算不同名）。
import "./helpers/dom-host-install";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Sidebar } from "../src/renderer/components/Sidebar";

const noop = (): void => undefined;
const T0 = Date.parse("2026-12-02T10:00:00Z");

function render(sessions: Array<{ id: string; title: string; mtimeMs: number }>): string {
  return renderToStaticMarkup(
    <Sidebar
      projects={[]}
      sessions={sessions.map((s) => ({ ...s, workspace: "/tmp", lines: 1 }))}
      activeId={null}
      activeWorkspace={null}
      running={new Set<string>()}
      waitingIds={new Set<string>()}
      outcomes={new Map()}
      onOpen={noop}
      onNewTask={noop}
      onOpenPalette={noop}
      onSwitchWorkspace={noop}
      onAddProject={async () => undefined}
      onCloneProject={async () => undefined}
      onOpenNewProjectDialog={noop}
      onUpdateProject={async () => undefined}
      onRelocateProject={async () => undefined}
      onRemoveProject={async () => undefined}
      onRevealProject={noop}
      onPickDirectory={async () => null}
    />,
  );
}

describe("侧栏同名任务补时间（业主第 6 条）", () => {
  it("两个同名任务 ⇒ 两行都带相对时间", () => {
    const html = render([
      { id: "a", title: "修登录崩溃", mtimeMs: T0 },
      { id: "b", title: "修登录崩溃", mtimeMs: T0 - 86_400_000 },
    ]);
    // 每个重复行一枚 .s-dup-time；两行 ⇒ 两枚。
    expect(html.match(/s-dup-time/g) ?? []).toHaveLength(2);
  });

  it("标题互不相同 ⇒ 一枚都不加（补时间是有条件的，不是恒显）", () => {
    const html = render([
      { id: "a", title: "修登录崩溃", mtimeMs: T0 },
      { id: "b", title: "补权限档", mtimeMs: T0 },
    ]);
    expect(html).not.toContain("s-dup-time");
  });

  it("只有首尾空白不同也算同名（比较前 trim）", () => {
    const html = render([
      { id: "a", title: "修登录崩溃", mtimeMs: T0 },
      { id: "b", title: "  修登录崩溃  ", mtimeMs: T0 },
    ]);
    expect(html.match(/s-dup-time/g) ?? []).toHaveLength(2);
  });

  it("三个同名 ⇒ 三行都带（不是只给后来者补）", () => {
    const html = render([
      { id: "a", title: "同名", mtimeMs: T0 },
      { id: "b", title: "同名", mtimeMs: T0 },
      { id: "c", title: "同名", mtimeMs: T0 },
    ]);
    expect(html.match(/s-dup-time/g) ?? []).toHaveLength(3);
  });
});
