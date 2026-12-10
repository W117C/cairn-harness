// 技能信任链路的三处接线（2026-10-18 真机抓到的三个「静默失效」）：
//   ① 设置页的开关传的是 name 不是 invoke（/demo 在 trustDecide 里永远找不到目标）；
//   ② 插件面板快照按工作区缓存（在 A 项目的空快照不许让 B 项目显示「还没有技能」）；
//   ③ 信任决议后斜杠菜单要刷新（设置关闭时重取，否则一直标「待批准」）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readWorkbenchStyles, readAppPageSurface, readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("技能信任接线", () => {
  it("设置页开关传 name（不是 invoke）", () => {
    const pane = readAppPageSurface();
    expect(pane).toContain("window.agent.pluginDecide(selected.name, next, props.workspace ?? undefined)");
    // 否定断言读整个应用面：只看 AppPage 面，把信任开关搬进 settings/ 再改成 invoke 会空过。
    expect(readAppSurface()).not.toContain("pluginDecide(selected.invoke");
  });

  it("主进程 decide 收工作区参数；快照按工作区缓存并在决议后作废", () => {
    const sh = read("../../../src/main/state-handlers.ts");
    expect(sh).toContain("handlePluginDecide(pluginName: string, trusted: boolean, workspaceOverride: string | null = null)");
    expect(sh).toContain("pluginSnapshotWorkspace === ws");
    expect(sh).toContain("if (pluginSnapshotWorkspace === ws) pluginSnapshot = null");
    expect(read("../../../src/main/ipc-protocol.ts")).toContain("pluginDecide(plugin: string, trusted: boolean, workspace?: string)");
    // 2026-10-21 批 133：workspace 参数不再任意直通——先过已登记根闸，再交给运行时。
    const main = [read("../src/main/index.ts"), read("../src/main/plugin-ipc.ts")].join("\n");
    expect(main).toContain("resolveProvidedWorkspace(workspace, await knownProjectRoots(), workspaceContext())");
    expect(main).toContain("handlePluginDecide(plugin as string, trusted as boolean, gate.workspace)");
    expect(main).not.toContain('String(workspace ?? "") || workspaceContext');
  });

  it("run 收束时快照带上 run 的工作区", () => {
    expect(read("../../../src/main/agent-runner.ts")).toContain(
      "finalizeRunPluginRuntime(rtNow, injectedToolNames, (snap) => setPluginSnapshot(snap, getLastWorkspace()))",
    );
    expect(read("../../../src/main/tool-gates.ts")).toContain("if (rtNow) saveSnapshot(rtNow.snapshot());");
  });

  it("技能抽屉按名字读正文，不再摆「待接」", () => {
    const pane = read("../src/renderer/components/SkillsPane.tsx");
    expect(pane).toContain("window.agent.skillBody(selectedName, props.workspace ?? undefined)");
    expect(pane).toContain('className="skill-body"');
    // 旧「快照不含正文」提示若搬进别的组件，读单文件会空过——读整个应用面。
    expect(readAppSurface()).not.toContain("快照不含正文");
    expect(readWorkbenchStyles()).toMatch(/\.skill-body\s*{/);
    expect(read("../../../src/main/ipc-protocol.ts")).toContain("skillBody(name: string, workspace?: string)");
    expect(read("../src/main/channels.ts")).toContain('skillBody: "agent:skill-body"');
  });

  it("插件技能行可读正文（按 /plugin:skill 拉，展开/收起）", () => {
    const pane = read("../src/renderer/components/PluginsPane.tsx");
    expect(pane).toContain("window.agent.skillBody(invoke, props.workspace ?? undefined)");
    expect(pane).toContain('className="plugin-skill"');
    expect(pane).toContain("读正文");
    expect(readWorkbenchStyles()).toMatch(/\.plugin-skill \.skill-body/);
  });

  it("插件命令与技能同进斜杠补全", () => {
    expect(readAppSurface()).toContain("setSkills([...r.skills, ...r.commands])");
    expect(read("../../../src/main/state-handlers.ts")).toContain("commands: snap.plugins.flatMap((p) => p.commands");
  });

  it("设置关闭后刷新斜杠技能清单", () => {
    const app = readAppSurface();
    expect(app).toContain("if (settingsOpen) return;");
    expect(app).toContain("}, [activeWorkspace, settingsOpen]);");
  });
});
