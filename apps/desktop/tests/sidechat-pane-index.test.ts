// 第 1164 页：SidechatPane 的 sessions/current 按快照与选择记忆。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readAppSurface();

describe("SidechatPane 会话索引", () => {
  it("sessions/current useMemo", () => {
    expect(src).toContain("const sessions = useMemo(() => snap?.sessions ?? [], [snap]);");
    expect(src).toContain("const current = useMemo(() => sessions.find((s) => s.id === active) ?? sessions[0] ?? null, [sessions, active]);");
  });

  it("在途回答提供停止按钮并调用 sidechatCancel", () => {
    expect(src).toContain('aria-label="停止旁路回答"');
    expect(src).toContain("window.agent.sidechatCancel(");
  });

  it("停止始终瞄准发问的那条 sidechat，且在途时不许切换会话", () => {
    expect(src).toContain("const [askingTarget, setAskingTarget] = useState<{ id: string; parentSessionId?: string; workspace?: string } | null>(null);");
    expect(src).toContain("setAskingTarget({ id: currentId, parentSessionId: props.sessionId ?? undefined, workspace });");
    expect(src).toContain("window.agent.sidechatCancel(target.id, target.parentSessionId, target.workspace)");
    expect(src).toMatch(/title=\{`\$\{s\.lines\} 行 · 独立于主会话存放`\}\s+disabled=\{busy\}\s+onClick=/);
  });

  it("切换工作区后不接受旧请求的快照或旧完成回调", () => {
    expect(src).toContain("const viewKey = `${props.sessionId ?? \"\"}\\0${workspace ?? \"\"}`;");
    expect(src).toContain("viewKeyRef.current = viewKey;");
    expect(src).toContain("if (viewKeyRef.current !== key || seq !== refreshSeq.current) return;");
    expect(src).toContain("if (viewKeyRef.current !== askViewKey) return;");
    expect(src).toContain("const targetViewKey = `${target.parentSessionId ?? \"\"}\\0${target.workspace ?? \"\"}`;");
    expect(src).toContain("if (viewKeyRef.current !== targetViewKey) { setNotice(null); return; }");
    expect(src).toMatch(/useEffect\(\(\) => \{\s*setActive\(null\);/);
    expect(src).toMatch(/setActive\(null\);[\s\S]*?setSnap\(null\);[\s\S]*?refresh\(\);/);
  });

  it("切到空工作区后在途停止按钮仍可达", () => {
    expect(src).toContain("{busy && currentId === null && (");
    expect(src).toMatch(/\{busy && currentId === null && \([\s\S]*?aria-label="停止旁路回答"/);
  });
});
