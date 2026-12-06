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
  it("Claude replaces the permission selector with a localized read-only explanation", () => {
    const html = renderToStaticMarkup(<Composer {...base} surfaceMode="claude" />);
    expect(html).toContain('data-surface-mode="claude"');
    expect(html).toContain(STR.surfaceMode.claudeDescription);
    expect(html).not.toContain('data-mode="full-access"');
    expect(html).not.toContain('class="ctl"');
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

  it("Code retains the selected permission UI inside contextual developer tools", () => {
    const html = renderToStaticMarkup(<Composer {...base} />);
    expect(html).toContain('data-mode="full-access"');
    expect(html).toContain('data-surface-mode="code"');
    expect(html).toContain('aria-checked="true"');
  });

  it("exposes stable markers for contextual developer controls", () => {
    const html = renderToStaticMarkup(
      <Composer
        {...base}
        onSelectEnvironment={() => undefined}
        onPickDirectory={() => Promise.resolve(null)}
        onWorktreeAction={() => undefined}
      />,
    );
    for (const name of ["environment", "folder", "worktree", "permissions"]) {
      expect(html).toContain(`data-composer-control="${name}"`);
    }
  });

  it("applies a new injected text signal before the controlled editor commits", () => {
    const html = renderToStaticMarkup(<Composer {...base} injectedText="Explain this project" injectedTextSeq={1} />);
    expect(html).toContain('>Explain this project</textarea>');
  });

  it("uses the active locale for the Claude explanation", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<Composer {...base} surfaceMode="claude" />);
    expect(html).toContain("Chat with read-only tools");
    expect(html).not.toContain(STR.surfaceMode.claudeDescription);
  });
});

describe("surface mode composition wiring", () => {
  it("threads the real mode into Composer while developer tools stay on demand", () => {
    const app = readAppSurface();
    expect(app).toContain("showCodeTools={false}");
    expect(app).not.toContain('codeMode={surfaceMode');
    expect(app).toContain("<ComposerDeveloperToolsMenu");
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
