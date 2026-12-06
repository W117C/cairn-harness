import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Composer } from "../src/renderer/components/Composer";
import { setLocale } from "../src/renderer/state/locale";
import { STR } from "../src/renderer/strings";
import { readAppSurface } from "./helpers/app-surface";

const base = {
  mode: "full-access" as const,
  surfaceMode: "code" as "claude" | "code",
  onSurfaceModeChange: () => undefined,
  running: false,
  stopped: false,
  activeId: "s1",
  providerInfo: null,
  pickerValue: "model-a",
  events: [],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  elapsedSec: 0,
  steps: 0,
  workspacePath: "/workspace",
  onSend: () => undefined,
  onCancel: () => undefined,
  onModeChange: () => undefined,
  onModelChange: () => undefined,
  onCompact: () => undefined,
};

afterEach(() => setLocale("zh-CN"));

describe("Composer surface mode", () => {
  it("Claude keeps a readable read-only chip instead of hiding the selector", () => {
    const html = renderToStaticMarkup(<Composer {...base} surfaceMode="claude" mode="read-only" />);
    expect(html).toContain('data-surface-mode="claude"');
    // 2026-12-06 业主：对话模式不再整个消失——芯片写「只读 · 对话」并带锁。
    expect(html).toContain(STR.permissionMenu.chatChip);
    expect(html).toContain('data-perm-chip="true"');
    expect(html).not.toContain('data-mode="full-access"');
  });

  it("Claude keeps model/thinking and attachment affordances", () => {
    const html = renderToStaticMarkup(<Composer {...base} surfaceMode="claude" thinking="high" onThinkingChange={() => undefined} providerInfo={{
      kind: "custom", providers: [], provider: "custom", model: "model-a", modelId: "model-a", keyConfigured: true,
      models: [{ id: "model-a", provider: "custom", model: "model-a", tier: "strong", ctxWindow: 1000,
        capability: { modelId: "model-a", provider: "custom", availability: "unverified",
          thinking: { supported: true, values: ["off", "high"], default: "off" }, attachments: { text: true, image: false } } }],
    }} />);
    expect(html).toContain("model-a");
    expect(html).toContain("· 思考 high");
    expect(html).toContain('data-composer-input="true"');
    expect(html).toContain(STR.composer.attachTitle);
  });

  it("Code keeps the selected permission readable on the chin itself", () => {
    const html = renderToStaticMarkup(<Composer {...base} />);
    // 芯片不再藏在扳手弹层里：底行直接读得到当前档。
    expect(html).toContain('data-composer-control="permissions"');
    expect(html).toContain('data-perm-chip="true"');
    expect(html).toContain(STR.permissionModes.fullAccess);
    expect(html).toContain('data-surface-mode="code"');
  });

  it("exposes stable markers for the resident chin controls", () => {
    const html = renderToStaticMarkup(
      <Composer
        {...base}
        onSelectEnvironment={() => undefined}
        onPickDirectory={() => Promise.resolve(null)}
        onWorktreeAction={() => undefined}
      />,
    );
    // 2026-12-06（第二批第 1 项）：进入任务后项目芯片**只放顶栏**，底栏不再渲染；
    // 权限芯片仍底栏常驻。folder 已删（与「+」菜单重复）。base.activeId = "s1" ⇒ 任务态。
    expect(html).toContain('data-composer-control="permissions"');
    expect(html).not.toContain('data-composer-control="environment"');
    expect(html).not.toContain('data-composer-control="folder"');
    // 首页（无任务）项目芯片回到位——否则就没入口了。
    const home = renderToStaticMarkup(<Composer {...base} activeId={null} onSelectEnvironment={() => undefined} />);
    expect(home).toContain('data-composer-control="environment"');
  });

  it("applies a new injected text signal before the controlled editor commits", () => {
    const html = renderToStaticMarkup(<Composer {...base} injectedText="Explain this project" injectedTextSeq={1} />);
    expect(html).toContain('>Explain this project</textarea>');
  });

  it("uses the active locale for the Claude chip", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<Composer {...base} surfaceMode="claude" mode="read-only" />);
    expect(html).toContain("Read-only · Chat");
    expect(html).not.toContain(STR.permissionMenu.chatChip);
  });
});

describe("surface mode composition wiring", () => {
  it("threads the real mode into Composer while developer tools stay on demand", () => {
    const app = readAppSurface();
    expect(app).toContain("showCodeTools={false}");
    expect(app).not.toContain('codeMode={surfaceMode');
    expect(app).not.toContain("<ComposerDeveloperToolsMenu");
    expect(app).toContain("onSurfaceModeChange={deps.selectSurfaceMode}");
    expect(app).toContain("surfaceMode={surfaceMode}");
    expect(app).not.toContain("showCodeTools={surfaceMode === \"code\"}");
    expect(app).not.toContain("codeMode\n");
    const view = readFileSync(fileURLToPath(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url)), "utf8");
    expect(view).toContain("surfaceMode: SessionSurfaceMode");
  });

  it("keeps preload sessionPrefsSet on the generated INVOKE_CHANNELS bridge", () => {
    const preload = readFileSync(fileURLToPath(new URL("../src/preload/index.ts", import.meta.url)), "utf8");
    expect(preload).toContain("Object.entries(INVOKE_CHANNELS)");
    expect(preload).toContain("...invokeApi");
    expect(preload).not.toContain("sessionPrefsSet:");
  });
});
