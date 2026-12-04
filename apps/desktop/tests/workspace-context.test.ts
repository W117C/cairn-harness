// 2026-10-17 真机实证：冷启动（本进程没跑过 run）打开旧会话，检查器「改动」报
// 「没有已知的工作区（本进程还没跑过 run）」；切项目后还会拿上一个 run 的根解析路径。
// 修法 = 渲染层上报活动工作区，主进程工作区类操作优先用它。这里钉住 override 真生效 + 接线。
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { handleWorkspaceListDir, handleWorkspaceReadText } from "../../../src/main/session-handlers";
import { memorySnapshot } from "../../../src/main/memory-handlers";
import { projectMemoryDir } from "../../../src/agent/memory/store";
import { readAppSurface } from "./helpers/app-surface";

const dir = mkdtempSync(join(tmpdir(), "cairn-wsctx-"));
mkdirSync(join(dir, "src"), { recursive: true });
writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n", "utf8");

describe("活动工作区上下文（override）", () => {
  it("override 生效：冷进程也能列目录 / 读文件（不靠最近一次 run）", async () => {
    const list = await handleWorkspaceListDir("", dir);
    expect(list.ok).toBe(true);
    expect(list.ok && list.entries.some((e) => e.name === "src")).toBe(true);

    const text = await handleWorkspaceReadText("src/a.ts", dir);
    expect(text.ok).toBe(true);
    expect(text.ok && text.text).toContain("export const a = 1;");
  });

  it("接线：协议/通道/主进程/渲染层四处都在", () => {
    const root = new URL("../../../", import.meta.url);
    const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, root)), "utf8");
    expect(read("src/main/ipc-protocol.ts")).toContain("setWorkspaceContext(path: string)");
    expect(read("apps/desktop/src/main/channels.ts")).toContain('setWorkspaceContext: "agent:set-workspace-context"');
    const main = read("apps/desktop/src/main/index.ts");
    expect(main).toContain("new WindowWorkspaceContext<WebContents>(canonicalKnownProjectPath)");
    expect(main).toContain("windowWorkspaces.run(event.sender");
    expect(main).toContain("windowWorkspaces.inherit(win.webContents)");
    expect(main).toContain("handleChangeDiff(req as never, resolveWorkspace())");
    // 自定义 provider 也必须跟窗口工作区走：保存/预填若用进程启动时的 workspace，
    // 切项目后会把新项目的模型写进旧项目的 .agent/providers.json，选择器也继续挂着旧家。
    expect(main).toContain("prepareCustomProvider(resolveWorkspace(),");
    expect(main).toContain("loadCustomProviders(resolveWorkspace())");
    expect(main).toContain("const current = workspaceContext();");
    expect(main).toContain("const loaded = current === null ? null : loadCustomProviders(current);");
    expect(main).toContain('installCustomProviders(loaded?.kind === "ok" ? loaded.derived : []);');
    // 切项目时配置坏掉不许静默：日志带工作区/路径/message；getProviderInfo 失败带原始错误。
    expect(main).toContain("console.warn(`[custom-providers] ${loaded.path} 配置有问题：${loaded.message}`)");
    expect(main).toContain("[provider-info] 读取失败：workspace=");
    expect(main).toContain("providers=${JSON.stringify(customProvidersPath(ws))}");
    expect(main).toContain("错误=${err instanceof Error ? err.message : String(err)}");
    const app = readAppSurface();
    // 切换工作区与上报必须同拍：effect 会晚于子组件的挂载读，切项目后的第一屏仍读旧根。
    expect(app).toMatch(/const setActiveWorkspace = useCallback\(\(workspace: string \| null\): void => \{[\s\S]{0,80}?applyWorkspaceContext\(workspace\);/);
    expect(app).not.toContain("useEffect(() => { applyWorkspaceContext(activeWorkspace); }");
    expect(app).toContain("if (sessionWs !== null) setActiveWorkspace(sessionWs);");
    expect(app).toContain("else applyWorkspaceContext(null);");
    // 空屏默认工作区：createSession 回包带回实际归属，渲染层采纳它（否则 activeWorkspace 恒 null，
    // 文件/终端/diff/回滚整路「工作区未知」，侧栏也不高亮新会话）。
    expect(read("src/main/ipc-protocol.ts")).toContain("createSession(name?: string): Promise<{ id: string; workspace: string }>");
    expect(app).toContain("if (activeWorkspace === null) setActiveWorkspace(created.workspace);");
    // 选择被拒时不许沿用旧根：显式清空并把原因说出来。
    expect(app).toContain("void noteWorkspaceContext(window.agent.setWorkspaceContext(\"\"))");
  });
});


describe("记忆快照的工作区层取活动工作区", () => {
  it("memorySnapshot(override) 的项目层路径 = 该工作区的 .agent/memory（不是 cwd）", async () => {
    const snap = await memorySnapshot(dir);
    expect(snap.project.path).toBe(projectMemoryDir(dir));
    expect(snap.project.path).not.toBe(projectMemoryDir(process.cwd()));
  });
});
