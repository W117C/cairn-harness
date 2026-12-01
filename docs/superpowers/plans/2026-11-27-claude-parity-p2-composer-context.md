# Claude Desktop P2 Composer / Conversation / Context Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring Cairn's Composer, conversation body, right-side pane, and post-send suggestions to the approved Claude Desktop 6.28899.6 structure without losing existing agent behavior.

**Architecture:** Keep behavior in the existing Composer controller and Workbench composition, but extract official Dock/Chin/Editor/Notices/Queue surfaces into focused components. Add namespaced official conversation primitives and a three-section Context pane backed by pure projections/state. Reuse the sealed 6.28899.6 CSS and P0 evidence pipeline; never invent geometry when the reference corpus lacks a state.

**Tech Stack:** Electron 44, React 18, TypeScript 5.9, Vite 8, Vitest 5, pnpm workspace, existing CDS adapter/tokens, Playwright-style Electron smoke helpers.

**Spec:** `docs/superpowers/specs/2026-11-24-claude-desktop-full-parity-design.md`

> **2026-11-29 baseline amendment:** the sealed 6.28899.6 PNG corpus was lost with the gitignored extraction cache. Current pixel evidence is re-pinned to the installed Claude Desktop 7.37095.0 corpus in `outputs/claude-parity-reference-2026-11-29/`; 6.28899.6 manifests remain historical. Missing official runtime states stay blocking and are not replaced by candidate-measured geometry.

> **2026-11-30 shell amendment:** the approved product direction supersedes the early four-row sidebar and split Claude/Code footer layouts in Task 2 examples. The sidebar now keeps only new session, search, session list, and account. Composer Chin keeps `add/tools/model/usage/send`; the tools popover owns Claude/Code plus environment, folder, worktree, and permissions. Workbench Terminal/File/Browser/Changes move behind one header tools menu. Preserve all underlying capabilities and evidence requirements.

## Global Constraints

- Reference baseline is Claude Desktop `7.37095.0` after the 2026-11-29 re-seal; `6.28899.6` and `6.6395.1` assets are historical only. Missing official states remain blocking.
- Cairn-only capabilities are preserved in secondary surfaces; no primary-shell capability is deleted or faked.
- Chinese is default; English uses the same official structure. Both languages must pass semantic and layout checks.
- Do not send messages, import/delete sessions, or alter session content while capturing the official app. Existing official sessions may be inspected read-only; private text must be masked while preserving bubble/control geometry.
- Do not hand-edit `apps/desktop/src/renderer/vendor/cds-official/tokens.css`; official assets remain byte-pinned. Re-extract from the sealed source and update provenance when required.
- No new event kind. Session history remains append-only and replay remains verbatim.
- Preserve project/workspace/session isolation, queueing, attachments, permissions, model/thinking selection, usage, approvals, Diff, Terminal, Browser, Team, and orchestration behavior.
- Renderer layering remains `state/` → `derived/` → `components/`/`panes/` → `App.tsx`; every renderer source stays ≤1,200 lines and `App.tsx` ≤900.
- Source-text judges must read `readAppSurface()`/`readAppShell()`, never one moved file.
- Required viewport matrix: `1440×900`, `1100×700`, `880×700`; light/dark; Chinese/English; sidebar and Context open/closed; short window; long title/branch.
- Required states: default, hover, menu open, loading, empty, error, running, approval, long content, queue, notice, attachment, @/slash, and IME.
- Fixed geometry must match the reference manifest exactly; unexplained layout differences block completion.
- No commits or pushes unless the owner explicitly requests them.

---

## File Structure

- `apps/desktop/outputs/claude-parity-p2-reference-2026-11-27/` — new read-only official reference corpus, manifest, masks, hashes, and gap register; P0 remains sealed.
- `apps/desktop/src/renderer/components/composer/` — official Dock, Chin, Editor, Notices, and QueuedMessages adapters.
- `apps/desktop/src/renderer/components/conversation/` — namespaced official message/tool/approval primitives.
- `apps/desktop/src/renderer/components/context/` — Environment, Context, and Connectors panes.
- `apps/desktop/src/renderer/state/context-pane.ts` — active section/tab and open/collapsed state.
- `apps/desktop/src/renderer/derived/context-pane.ts` — pure Environment/Context/Connectors projections.
- `apps/desktop/src/renderer/derived/post-send-suggestions.ts` — pure post-send suggestion eligibility.
- `apps/desktop/src/renderer/p2/QuickStarts.tsx` — retained Cairn suggestion content, restyled for the official post-send region.
- `apps/desktop/scripts/parity/parity-p2-smoke.cjs` — deterministic P2 Electron evidence.
- `apps/desktop/tests/helpers/render.tsx` — minimal mounted React helper shared by P2 component tests.
- `apps/desktop/tests/composer-*.test.tsx`, `tests/conversation-*.test.tsx`, `tests/context-pane.test.tsx`, `tests/post-send-suggestions.test.ts` — focused behavioral gates.

---

### Task 1: Close the P2 reference corpus and component-selector gaps

**Files:**
- Create: `apps/desktop/outputs/claude-parity-p2-reference-2026-11-27/reference-manifest.json`
- Create: `apps/desktop/outputs/claude-parity-p2-reference-2026-11-27/screenshots/*.png`
- Create: `apps/desktop/outputs/claude-parity-p2-reference-2026-11-27/masks/*.json`
- Create: `apps/desktop/outputs/claude-parity-p2-reference-2026-11-27/gaps.json`
- Test: `apps/desktop/tests/p2-reference-evidence.test.ts`

**Interfaces:**
- Consumes: P0 `reference-manifest.json`, sealed official CSS, `scripts/parity/reference-manifest.mjs`.
- Produces: `P2ReferenceManifest` with `version`, `bundleId`, `asarSha256`, `rendererCssSha256`, `artifacts[]`, and `gaps[]`; each artifact has `id`, `path`, `sha256`, `width`, `height`, `theme`, `language`, `state`, `masks`, `boxes`, and `computed`.

- [ ] **Step 1: Write the failing evidence test**

```ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../outputs/claude-parity-p2-reference-2026-11-27/", import.meta.url));
const manifest = JSON.parse(readFileSync(`${root}reference-manifest.json`, "utf8")) as {
  version: string;
  artifacts: Array<{ id: string; path: string; sha256: string; width: number; height: number; state: string; theme: "light" | "dark"; language: "en-US" }>;
  gaps: Array<{ state: string; reason: string; blocking: string[] }>;
};

test("P2 reference corpus pins the official version and required readable states", () => {
  expect(manifest.version).toBe("6.28899.6");
  for (const id of ["composer-empty", "composer-running", "message-user", "message-assistant", "tool-step", "context-environment", "context-details", "connectors", "post-send-suggestions"]) {
    for (const theme of ["light", "dark"]) {
      expect(manifest.artifacts.some((artifact) => artifact.id === id && artifact.theme === theme), `${id}/${theme}`).toBe(true);
    }
  }
  for (const artifact of manifest.artifacts) {
    expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(artifact.width).toBeGreaterThan(0);
    expect(artifact.height).toBeGreaterThan(0);
  }
  expect(manifest.gaps.every((gap) => gap.reason.length >= 20)).toBe(true);
});
```

- [ ] **Step 2: Run the test and observe the missing-corpus failure**

Run: `pnpm --filter cairn-desktop exec vitest run tests/p2-reference-evidence.test.ts --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the P2 manifest/artifacts do not exist.

- [ ] **Step 3: Capture only read-only official states**

Use the Computer Use skill against `/Applications/Claude.app`. Confirm bundle `com.anthropic.claudefordesktop` and version `6.28899.6` before capture. Use existing sessions only; do not send a message. Capture English light/dark at 1005×732 for the states named in the test. For private transcript text, mask text runs only, not message bubbles, tool rows, controls, or spacing. If a state is not present, add a `gaps.json` entry naming the blocked P2 tasks instead of fabricating it.

- [ ] **Step 4: Measure and seal**

Record bounding boxes and computed font/line-height/color/background/border/radius/shadow for Composer rows, message bubbles, tool steps, approval controls, Context sections, and suggestion rows. Hash every PNG/mask and validate the manifest with the P0 schema helpers. Do not modify P0 files.

- [ ] **Step 5: Run the evidence test and reference gate**

Run: `pnpm --filter cairn-desktop exec vitest run tests/p2-reference-evidence.test.ts --config vitest.config.ts --maxWorkers=2`

Expected: PASS. Any `blocking` gap keeps the affected later task open.

---

### Task 2: Extract the official Composer Dock/Chin/Editor surface

**Files:**
- Create: `apps/desktop/src/renderer/components/composer/ComposerDock.tsx`
- Create: `apps/desktop/src/renderer/components/composer/ComposerEditor.tsx`
- Create: `apps/desktop/src/renderer/components/composer/ComposerChin.tsx`
- Create: `apps/desktop/src/renderer/components/composer/composer.css`
- Create: `apps/desktop/tests/helpers/render.tsx`
- Modify: `apps/desktop/src/renderer/components/Composer.tsx`
- Test: `apps/desktop/tests/composer-official-dock.test.tsx`

**Interfaces:**
- Consumes: existing `Composer` props and controller state.
- Produces:
  - `ComposerDockProps { children: React.ReactNode; notices?: React.ReactNode; queued?: React.ReactNode; running: boolean }`
  - `ComposerEditorProps { value: string; onChange(value: string): void; onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): void; placeholder: string; disabled: boolean; textareaRef: React.RefObject<HTMLTextAreaElement>; attachments: React.ReactNode }`
  - `ComposerChinProps { surfaceMode: SessionSurfaceMode; readOnlyNotice: string; add: React.ReactNode; environment: React.ReactNode; folder: React.ReactNode; worktree: React.ReactNode; model: React.ReactNode; permissions: React.ReactNode; usage: React.ReactNode; send: React.ReactNode }`

- [ ] **Step 1: Write the failing DOM-order test**

```tsx
import { render } from "./helpers/render";
import { ComposerDock } from "../src/renderer/components/composer/ComposerDock";
import { ComposerChin } from "../src/renderer/components/composer/ComposerChin";

test("Composer chin preserves the official fixed control order", () => {
  const host = document.createElement("div");
  render(<ComposerDock running={false}>
    <ComposerChin surfaceMode="code" readOnlyNotice="只读"
      add={<button>Add</button>} environment={<button>Environment</button>}
      folder={<button>Folder</button>} worktree={<button>Worktree</button>}
      model={<button>Model</button>} permissions={<button>Permissions</button>}
      usage={<button>Usage</button>} send={<button>Send</button>}
    />
  </ComposerDock>, host);
  expect([...host.querySelectorAll("[data-composer-control]")].map((node) => node.getAttribute("data-composer-control")))
    .toEqual(["add", "environment", "folder", "worktree", "model", "permissions", "usage", "send"]);
  expect(host.querySelector('[data-cds="ChatComposerDock"]')).not.toBeNull();
});
```

- [ ] **Step 2: Run the test and observe the missing-component failure**

Run: `pnpm --filter cairn-desktop exec vitest run tests/composer-official-dock.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the official Dock/Chin modules do not exist.

- [ ] **Step 3: Implement the three focused components**

```tsx
import "./dom-host-install";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

export function render(node: ReactNode, host: HTMLElement): Root {
  const root = createRoot(host);
  act(() => root.render(node));
  return root;
}
```

```tsx
export function ComposerDock(props: ComposerDockProps): React.JSX.Element {
  return <div className="composer-dock" data-cds="ChatComposerDock" data-running={props.running}>
    <div className="composer-editor-slot">{props.children}</div>
    {props.notices}
    {props.queued}
  </div>;
}

export function ComposerChin(props: ComposerChinProps): React.JSX.Element {
  const controls = props.surfaceMode === "code"
    ? [
        ["add", props.add], ["environment", props.environment], ["folder", props.folder],
        ["worktree", props.worktree], ["model", props.model], ["permissions", props.permissions],
        ["usage", props.usage], ["send", props.send],
      ] as const
    : [["add", props.add], ["model", props.model], ["usage", props.usage], ["send", props.send]] as const;
  return <div className="composer-chin" data-cds="ChatComposerChin">
    {props.surfaceMode === "claude" && <span className="composer-readonly" role="status">{props.readOnlyNotice}</span>}
    {controls.map(([name, control]) => <span key={name} data-composer-control={name}>{control}</span>)}
  </div>;
}
```

Implement `ComposerEditor` as the controlled textarea/attachment shell with `data-cds="ChatComposerEditor"`; keep all mention/slash/IME handlers in `Composer.tsx` and pass them through unchanged.

- [ ] **Step 4: Adapt the existing controller without behavior changes**

Replace only the outer editor/footer JSX in `Composer.tsx` with `ComposerDock`, `ComposerEditor`, and `ComposerChin`. Keep draft buckets, attachment injection, send disposition, queue semantics, stop/cancel, model/thinking/permission callbacks, and usage data in the controller. Move official queue/error/notice markup into the dock slots.

- [ ] **Step 5: Run focused behavior and DOM tests**

Run: `pnpm --filter cairn-desktop exec vitest run tests/composer-official-dock.test.tsx tests/composer-attach.test.tsx tests/composer-rework.test.tsx tests/composer-steer.test.tsx tests/composer-running.test.tsx tests/composer-usage-ring.test.tsx tests/mention.test.ts tests/slash.test.ts tests/ime-enter-coverage.test.ts --config vitest.config.ts --maxWorkers=2`

Expected: all pass; `Composer.tsx` remains below 1,200 lines.

---

### Task 3: Wire official Composer controls, notices, and queued messages

**Files:**
- Create: `apps/desktop/src/renderer/components/composer/ComposerNotices.tsx`
- Create: `apps/desktop/src/renderer/components/composer/ComposerQueuedMessages.tsx`
- Create: `apps/desktop/src/renderer/components/composer/ComposerUsage.tsx`
- Create: `apps/desktop/src/renderer/components/composer/OfficialModelSelector.tsx`
- Create: `apps/desktop/src/renderer/components/composer/OfficialModelSelectorEffort.tsx`
- Modify: `apps/desktop/src/renderer/components/composer/ComposerChin.tsx`
- Modify: `apps/desktop/src/renderer/components/Composer.tsx`
- Modify: `apps/desktop/src/renderer/components/ModelPicker.tsx`
- Modify: `apps/desktop/src/renderer/components/UsageMeter.tsx`
- Test: `apps/desktop/tests/composer-official-controls.test.tsx`

**Interfaces:**
- Consumes: Task 2 Dock slots; existing model, thinking, permission, usage, queue, notice, and `surfaceMode` state.
- Produces:
  - `ComposerNoticesProps { items: readonly { id: string; tone: "info" | "warning" | "error"; text: string }[]>; onDismiss?(id: string): void }`
  - `ComposerQueuedMessagesProps { items: readonly { id: string; text: string }[]>; onCancel?(id: string): void }`
  - `ComposerUsageProps { usage: { inputTokens: number; outputTokens: number; usageCount: number; cacheReadTokens: number; lastInputTokens: number }; steps: number; events: readonly AgentEvent[]; ctxWindow?: number; open: boolean; onOpenChange(open: boolean): void; onCompact(): void }`
  - `OfficialModelSelectorProps { infos: readonly ProviderInfo[]; value: string | null; onChange(id: string | null): void; disabled?: boolean; running?: boolean; onOpenSettings?(): void; sessionOverride?: boolean; thinking?: string; thinkingSupported?: boolean; onThinkingChange?(level: string): void; configuredProviders?: ReadonlySet<string>; openSeq?: number; initialFocus?: "model" | "effort"; onUserOpen?(): void; open?: boolean; onOpenChange?(open: boolean): void }`
  - `OfficialModelSelectorEffortProps { value: string; options: readonly { id: string; label: string }[]; onChange(value: string): void; supported: boolean; disabled?: boolean }`
  - `ComposerChinProps` gains `surfaceMode: SessionSurfaceMode`; Claude omits Code-only Environment/Folder/Worktree/Permissions controls and renders the localized read-only explanation.

- [ ] **Step 1: Write failing adapter and mode tests**

```tsx
import { fire, type ElementNode } from "./helpers/dom-host";
import { render } from "./helpers/render";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { ComposerChin } from "../src/renderer/components/composer/ComposerChin";
import { ComposerUsage } from "../src/renderer/components/composer/ComposerUsage";
import { OfficialModelSelector } from "../src/renderer/components/composer/OfficialModelSelector";

test("official Usage adapter owns one ring and forwards popup state/actions", () => {
  const host = document.createElement("div");
  const changes: boolean[] = [];
  let compacted = 0;
  const usage = { inputTokens: 500, outputTokens: 100, usageCount: 2, cacheReadTokens: 100, lastInputTokens: 500 };
  render(<ComposerUsage usage={usage} steps={3} events={[
    { type: "user_message", content: "x".repeat(100), ts: 1 },
    { type: "surface_account", baseSystemChars: 100, ts: 2 },
  ] as unknown as AgentEvent[]} ctxWindow={1000} open onOpenChange={(next) => changes.push(next)} onCompact={() => { compacted += 1; }} />, host);
  expect(host.querySelector('[data-cds="Usage"]')).not.toBeNull();
  expect(host.querySelectorAll(".usage-ring")).toHaveLength(1);
  expect(host.querySelector(".usage-ring")?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector(".ctx-cap-value")?.textContent).toContain("50%");
  expect((host.querySelector(".ctx-seg-messages") as HTMLElement).style.width).toBe("50%");
  expect((host.querySelector(".ctx-seg-system") as HTMLElement).style.width).toBe("50%");
  const compact = (host as unknown as { querySelector(selector: string): ElementNode }).querySelector(".menu-item");
  fire(compact, "onClick");
  expect(changes).toEqual([false]);
  expect(compacted).toBe(1);
});

test("model selector exposes official dialog semantics and a resolvable popup id", () => {
  const host = document.createElement("div");
  render(<OfficialModelSelector infos={[]} value="m1" onChange={() => {}} open onOpenChange={() => {}} />, host);
  const trigger = host.querySelector("[data-model-selector-trigger]");
  expect(trigger?.getAttribute("aria-haspopup")).toBe("dialog");
  expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  const controls = trigger?.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  expect(host.querySelector(`[id="${controls}"]`)?.getAttribute("role")).toBe("dialog");
});

test("Claude mode omits Code-only chin controls and explains read-only dispatch", () => {
  const host = document.createElement("div");
  render(<ComposerChin surfaceMode="claude" readOnlyNotice="只读"
    add={<button>Add</button>} environment={<button>Environment</button>}
    folder={<button>Folder</button>} worktree={<button>Worktree</button>}
    model={<button>Model</button>} permissions={<button>Permissions</button>}
    usage={<button>Usage</button>} send={<button>Send</button>}
  />, host);
  expect(host.querySelector('[data-composer-control="environment"]')).toBeNull();
  expect(host.querySelector('[data-composer-control="folder"]')).toBeNull();
  expect(host.querySelector('[data-composer-control="worktree"]')).toBeNull();
  expect(host.querySelector('[data-composer-control="permissions"]')).toBeNull();
  expect(host.textContent).toContain("只读");
});
```

- [ ] **Step 2: Run the test and observe the missing official adapters**

Run: `pnpm --filter cairn-desktop exec vitest run tests/composer-official-controls.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because `ComposerUsage` and `OfficialModelSelector` do not exist and `ComposerChin` lacks mode-aware omission.

- [ ] **Step 3: Implement notices, queue, usage, model, and effort adapters**

Use `data-cds="ChatComposerNotices"`, `data-cds="ChatComposerQueuedMessages"`, `data-cds="Usage"`, `data-cds="ModelSelector"`, and `data-cds="ModelSelectorEffort"` on the five roots. Notices render in one vertical slot with `role="status"` for info and `role="alert"` for errors. Queued messages preserve order and expose the existing cancel callback. `ComposerUsage` wraps the existing `UsageMeter` and owns the only ring. The model/effort wrappers delegate state and keyboard behavior to the existing ModelPicker but expose the official markers and a `data-model-selector-trigger` button with `aria-haspopup="dialog"`, `aria-expanded`, and `aria-controls` resolving to the mounted popup id. Modify `ModelPicker`'s trigger to generate that stable id; retain its controlled `open`/`onOpenChange` overlay slot and all existing provider/thinking/shortcut props.

- [ ] **Step 4: Connect the real controls without changing mode policy**

Map Add → existing attach menu; Code Environment/Folder/Worktree → existing real workspace/worktree actions; Model + Effort → `OfficialModelSelector`/`OfficialModelSelectorEffort`; Code Permissions → existing permission menu with Cairn guidance merged into its descriptions; Usage → `ComposerUsage`; Send/Stop → existing submit/cancel handlers. In Claude mode omit Code-only controls and show the existing localized read-only explanation. Do not render disabled fake rows.

- [ ] **Step 5: Run behavior and real Electron menu/IME coverage**

Run: `pnpm --filter cairn-desktop exec vitest run tests/composer-official-controls.test.tsx tests/composer-surface-mode.test.tsx tests/model-menu-interaction.test.tsx tests/thinking-selection.test.ts tests/permission-confirm.test.ts tests/send-queue.test.ts tests/composer-drafts.test.ts --config vitest.config.ts --maxWorkers=2`

Then run: `pnpm --filter cairn-desktop exec electron scripts/desktop-design-smoke.cjs`

Expected: all focused tests and real menu/IME/viewport checks pass, including Escape focus return and overlay exclusivity.

---

### Task 4: Port official conversation message, tool-step, and approval primitives

**Files:**
- Create: `apps/desktop/src/renderer/components/conversation/OfficialMessageActions.tsx`
- Create: `apps/desktop/src/renderer/components/conversation/OfficialTurnStatus.tsx`
- Create: `apps/desktop/src/renderer/components/conversation/OfficialAskUserQuestion.tsx`
- Create: `apps/desktop/src/renderer/components/conversation/conversation.css`
- Modify: `apps/desktop/src/renderer/components/Stream.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`
- Test: `apps/desktop/tests/conversation-official-surfaces.test.tsx`

**Interfaces:**
- Consumes: `StreamRow`, `StreamActions`, existing approval/clarify callbacks, existing tool results.
- Produces:
  - `OfficialMessageActionsProps { actions: React.ReactNode; label: string }`
  - `OfficialTurnStatusProps { steps: readonly { id: string; label: string; state: "pending" | "running" | "ok" | "error"; detail?: string }[]; expanded: boolean; onExpandedChange(next: boolean): void }`
  - `OfficialAskUserQuestionProps { question: string; choices: readonly { id: string; label: string; description?: string }[]; onSubmit(choiceId: string): void; onCancel?(): void; busy?: boolean }`

- [ ] **Step 1: Write failing semantic-surface tests**

```tsx
import { render } from "./helpers/render";
import { readAppSurface } from "./helpers/app-surface";
import { OfficialTurnStatus } from "../src/renderer/components/conversation/OfficialTurnStatus";

test("tool cluster renders official step semantics while retaining real output", () => {
  const host = document.createElement("div");
  render(<OfficialTurnStatus
    steps={[{ id: "read", label: "Read file", state: "ok", detail: "src/example.ts" }]}
    expanded onExpandedChange={() => {}}
  />, host);
  expect(host.querySelector('[data-cds="TurnStatus"]')).not.toBeNull();
  expect(host.querySelectorAll('[data-cds="TurnStatusStep"]')).toHaveLength(1);
  expect(host.textContent).toContain("Read file");
});

test("official message, attachment, action, and diff markers cover the app surface", () => {
  const surface = readAppSurface();
  for (const marker of ["UserMessage", "AssistantMessage", "Prose", "MessageActions", "MessageAttachments", "MessageAttachmentsImage", "MessageAttachmentsFile", "MessageAttachmentsQuote", "DiffIndicator", "FileDiff"]) {
    expect(surface, marker).toContain(`data-cds="${marker}"`);
  }
});
```

- [ ] **Step 2: Run the test and observe missing official primitives**

Run: `pnpm --filter cairn-desktop exec vitest run tests/conversation-official-surfaces.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the namespaced primitives do not exist.

- [ ] **Step 3: Implement the primitives**

`OfficialMessageActions` owns reveal timing only and adds no transform animation. `OfficialTurnStatus` maps each `ToolRow` to one `TurnStatusStep`, preserves the existing expanded body and real output, and keeps the stable group/row expansion state already owned by `Stream`. `OfficialAskUserQuestion` uses native buttons/radio semantics and the existing submit/cancel callbacks; it does not create a new approval store.

- [ ] **Step 4: Adapt Stream and approval composition**

Use `UserMessage`/`AssistantMessage`/`Prose` data markers and official right inset. Replace the tool-cluster summary chrome with `OfficialTurnStatus` while retaining Cairn's tool output/Diff body. Render approval/clarify UI through `OfficialAskUserQuestion` plus the existing Banner/Panel vocabulary. Move delivery summaries/change cards/timeline out of the main transcript into the Context task in Task 5.

- [ ] **Step 5: Run conversation and approval regressions**

Run: `pnpm --filter cairn-desktop exec vitest run tests/conversation-official-surfaces.test.tsx tests/stream-tool-memo.test.tsx tests/stream-process.test.tsx tests/process-fold.test.tsx tests/tool-disclosure.test.tsx tests/approval-card.test.tsx tests/r1-stream-surfaces.test.tsx tests/diff-split.test.tsx tests/tool-diff-payload.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: all pass, including the real-projection memo regression.

---

### Task 5: Rebuild the right pane as Environment / Context / Connectors

**Files:**
- Create: `apps/desktop/src/renderer/state/context-pane.ts`
- Create: `apps/desktop/src/renderer/derived/context-data.ts`
- Create: `apps/desktop/src/renderer/derived/context-pane.ts`
- Create: `apps/desktop/src/renderer/components/context/ContextPane.tsx`
- Create: `apps/desktop/src/renderer/components/context/ContextEnvironment.tsx`
- Create: `apps/desktop/src/renderer/components/context/ContextDetails.tsx`
- Create: `apps/desktop/src/renderer/components/context/ContextConnectors.tsx`
- Create: `apps/desktop/src/renderer/components/context/context.css`
- Modify: `apps/desktop/src/renderer/components/panes.ts`
- Modify: `apps/desktop/src/renderer/components/Inspector.tsx`
- Modify: `apps/desktop/src/renderer/components/PaneDock.tsx`
- Modify: `apps/desktop/src/renderer/components/WorkbenchInspector.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`
- Modify: `apps/desktop/tests/panes.test.ts`
- Modify: `apps/desktop/tests/inspector.test.tsx`
- Modify: `apps/desktop/tests/restore-drops-from-changes.test.ts`
- Test: `apps/desktop/tests/context-pane.test.tsx`

**Interfaces:**
- Consumes: existing Inspector projections, pane registry, MCP/channel/plugin connection state, workspace/worktree data.
- Produces:
  - `ContextSection = "environment" | "context" | "connectors"`
  - `ContextTab = "changes" | "files" | "timeline" | "plan" | "usage" | "terminal" | "browser"`
  - `ConnectionState = { id: string; kind: "mcp" | "channel" | "plugin"; name: string; status: "connected" | "disconnected" | "error"; detail?: string }`
  - `ContextPaneProps { open: boolean; title: string; loading: boolean; error: string | null; onRetry?(): void; onClose(): void; section: ContextSection; tab: ContextTab; onSectionChange(section: ContextSection): void; onTabChange(tab: ContextTab): void; children?: React.ReactNode }`
  - `ContextDetailsProps { tab: ContextTab; onTabChange(tab: ContextTab): void; children?: React.ReactNode }`
  - `ContextConnectorsProps { connections: readonly ConnectionState[]; loading: boolean; error: string | null; onRetry?(): void }`
  - `useContextPane()` returns `{ section, setSection, tab, setTab, open, setOpen }`
  - `projectContextPane(events, workspace, worktree, connections): ContextProjection` returns `{ environment, details, connectors }`

- [ ] **Step 1: Write failing IA and isolation tests**

```tsx
import { render } from "./helpers/render";
import { fire, type ElementNode } from "./helpers/dom-host";
import { ContextPane } from "../src/renderer/components/context/ContextPane";
import { ContextDetails } from "../src/renderer/components/context/ContextDetails";
import { ContextConnectors } from "../src/renderer/components/context/ContextConnectors";
import { projectContextPane, type ConnectionState } from "../src/renderer/derived/context-pane";

const paneProps = { open: true, title: "Context", loading: false, error: null, onClose: () => {}, onRetry: () => {} };

test("Context pane exposes exactly three official primary sections", () => {
  const host = document.createElement("div");
  render(<ContextPane {...paneProps} section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}}>
    <div>details</div>
  </ContextPane>, host);
  expect([...(host as unknown as { querySelectorAll(selector: string): Element[] }).querySelectorAll("[data-context-section]")].map((node) => node.getAttribute("data-context-section")))
    .toEqual(["environment", "context", "connectors"]);
  expect(host.querySelector('[data-context-tab="changes"]')).not.toBeNull();
  expect(host.querySelector('[data-cds="Panel"]')).not.toBeNull();
  expect(host.querySelector('[data-cds="Surface"]')).not.toBeNull();
});

test("Context section selection and close emit real callbacks", () => {
  const host = document.createElement("div");
  let selected = "environment";
  let closed = false;
  render(<ContextPane {...paneProps} onClose={() => { closed = true; }} section="environment" tab="changes" onSectionChange={(next) => { selected = next; }} onTabChange={() => {}} />, host);
  const query = (host as unknown as { querySelector(selector: string): ElementNode }).querySelector.bind(host);
  fire(query('[data-context-section="connectors"]'), "onClick");
  fire(query('[data-context-close]'), "onClick");
  expect(selected).toBe("connectors");
  expect(closed).toBe(true);
});

test("Context details exposes all seven official secondary tabs", () => {
  const host = document.createElement("div");
  render(<ContextDetails tab="changes" onTabChange={() => {}} />, host);
  expect([...(host as unknown as { querySelectorAll(selector: string): Element[] }).querySelectorAll("[data-context-tab]")].map((node) => node.getAttribute("data-context-tab")))
    .toEqual(["changes", "files", "timeline", "plan", "usage", "terminal", "browser"]);
});

test("Context details emits tab changes", () => {
  const host = document.createElement("div");
  let selected = "changes";
  render(<ContextDetails tab="changes" onTabChange={(next) => { selected = next; }} />, host);
  const files = (host as unknown as { querySelector(selector: string): ElementNode }).querySelector('[data-context-tab="files"]');
  fire(files, "onClick");
  expect(selected).toBe("files");
});

test("closed Context pane is inert and hidden from accessibility", () => {
  const host = document.createElement("div");
  render(<ContextPane {...paneProps} open={false} section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, host);
  expect(host.querySelector("[data-context-root]")?.getAttribute("data-open")).toBe("false");
  expect(host.querySelector("[data-context-root]")?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector("[data-context-root]")?.hasAttribute("inert")).toBe(true);
});

test("Context pane renders loading/error/retry and restores opener focus on close", () => {
  const wrapper = document.createElement("div");
  const opener = document.createElement("button");
  const host = document.createElement("div");
  wrapper.appendChild(opener);
  wrapper.appendChild(host);
  opener.focus();
  let retried = false;
  render(<ContextPane {...paneProps} error="offline" onRetry={() => { retried = true; }} section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, host);
  expect(host.textContent).toContain("offline");
  const retry = (host as unknown as { querySelector(selector: string): ElementNode }).querySelector("[data-context-retry]");
  fire(retry, "onClick");
  expect(retried).toBe(true);
  const close = (host as unknown as { querySelector(selector: string): ElementNode }).querySelector("[data-context-close]");
  fire(close, "onClick");
  expect(document.activeElement).toBe(opener);
  const loading = document.createElement("div");
  render(<ContextPane {...paneProps} loading section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, loading);
  expect(loading.querySelector("[data-context-loading]")).not.toBeNull();
});

test("Context projection keeps workspace and connector state isolated", () => {
  const connections: ConnectionState[] = [{ id: "mcp-1", kind: "mcp", name: "Files", status: "connected" }];
  const projection = projectContextPane([], "/workspace/a", "/workspace/a-worktree", connections);
  expect(projection.environment).toEqual({ computer: true, workspace: "/workspace/a", worktree: "/workspace/a-worktree" });
  expect(projection.connectors).toEqual(connections);
});

test("Connectors renders honest empty and error states", () => {
  const empty = document.createElement("div");
  render(<ContextConnectors connections={[]} loading={false} error={null} />, empty);
  expect(empty.textContent).toContain("No connectors");
  const failed = document.createElement("div");
  render(<ContextConnectors connections={[]} loading={false} error="offline" />, failed);
  expect(failed.textContent).toContain("offline");
  expect(failed.querySelector('[data-cds="Banner"]')).not.toBeNull();
});
```

- [ ] **Step 2: Run the test and observe the missing Context IA**

Run: `pnpm --filter cairn-desktop exec vitest run tests/context-pane.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the three-section Context components do not exist.

- [ ] **Step 3: Implement pure projections and state**

First move `PlanPaneItem`/`projectPlans` and `changedFilesOf` from `components/panes.ts` into `derived/context-data.ts`. Change `changedFilesOf`'s `turnChanges` import to the pure `./trail` module; do not import the top-level `../projections` facade from `derived/`. Update `PaneDock.tsx`, `Inspector.tsx`, `tests/panes.test.ts`, `tests/inspector.test.tsx`, and `tests/restore-drops-from-changes.test.ts` to import from the derived module; do not leave a components-layer re-export. `timelineItems` already lives in `derived/timeline.ts`.

```ts
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import { changedFilesOf, projectPlans } from "./context-data";
import { timelineItems } from "./timeline";

export type ContextSection = "environment" | "context" | "connectors";
export type ContextTab = "changes" | "files" | "timeline" | "plan" | "usage" | "terminal" | "browser";

export type ConnectionState = { id: string; kind: "mcp" | "channel" | "plugin"; name: string; status: "connected" | "disconnected" | "error"; detail?: string };

export interface ContextProjection {
  environment: { computer: true; workspace: string | null; worktree: string | null };
  details: {
    changes: ReturnType<typeof changedFilesOf>;
    plans: ReturnType<typeof projectPlans>;
    timeline: ReturnType<typeof timelineItems>;
  };
  connectors: readonly ConnectionState[];
}

export function projectContextPane(events: readonly AgentEvent[], workspace: string | null, worktree: string | null, connections: readonly ConnectionState[]): ContextProjection {
  return {
    environment: { computer: true, workspace, worktree },
    details: { changes: changedFilesOf(events), plans: projectPlans(events), timeline: timelineItems(events) },
    connectors: connections,
  };
}
```

Keep `useContextPane` free of IO. Persist only the existing inspector width/open preference; do not add a second incompatible preference key.

- [ ] **Step 4: Implement the three official sections**

`ContextEnvironment` shows This computer, project directory, and Worktree. `ContextDetails` keeps Changes / Files / Timeline / Plan / Usage / Terminal / Browser as secondary tabs and mounts the existing pane components. `ContextConnectors` lists real MCP, Channels, and plugin connection state; empty/error states must be explicit. `ContextPane` supplies the official Panel/Surface/Banner shell, title, empty/loading/error slots, close behavior, and focus return. Its root carries `data-context-root`, `data-open`, `aria-hidden`, and `inert` when closed; loading uses `data-context-loading`, retry uses `data-context-retry`, and close uses `data-context-close`. On close, focus returns to the stored opener.

- [ ] **Step 5: Replace WorkbenchInspector internals and run pane regressions**

Keep the outer resizable `Panel` in `WorkbenchView`; replace only `WorkbenchInspector` content with `ContextPane`. Preserve `PaneKind`, popout, Terminal, Browser, and all existing open/close commands. If `PaneDock.tsx` would exceed 1,200 lines, extract its embedded BrowserPane into `components/context/BrowserPane.tsx` before adding tabs.

Run: `pnpm --filter cairn-desktop exec vitest run tests/context-pane.test.tsx tests/pane-disclosure.test.tsx tests/pane-shortcuts.test.ts tests/terminal-host.test.ts tests/terminal-size.test.ts tests/browser-frame-gate.test.ts tests/session-stream-isolation.test.ts --config vitest.config.ts --maxWorkers=2`

Expected: all pass.

---

### Task 6: Relocate QuickStarts into the official post-send suggestion region

**Files:**
- Create: `apps/desktop/src/renderer/derived/post-send-suggestions.ts`
- Create: `apps/desktop/src/renderer/components/conversation/PostSendSuggestions.tsx`
- Modify: `apps/desktop/src/renderer/p2/QuickStarts.tsx`
- Modify: `apps/desktop/src/renderer/components/Stream.tsx`
- Modify: `apps/desktop/tests/quick-starts-ui.test.tsx`
- Test: `apps/desktop/tests/post-send-suggestions.test.tsx`

**Interfaces:**
- Consumes: `buildQuickStarts`, existing `injectedText`/`injectedTextSeq`, `StreamRow[]`.
- Produces: `projectPostSendSuggestions(rows, candidates)` returning `{ visible: boolean; items: readonly string[] }`; `PostSendSuggestionsProps { items: readonly string[]; onPick(text: string): void }`.

- [x] **Step 1: Write failing eligibility and placement tests**

```tsx
import { projectPostSendSuggestions } from "../src/renderer/derived/post-send-suggestions";
import type { StreamRow } from "../src/renderer/derived/stream";

test("suggestions appear only after a completed assistant response and never on new-session home", () => {
  expect(projectPostSendSuggestions([], ["继续", "解释"]).visible).toBe(false);
  expect(projectPostSendSuggestions([{ kind: "user", text: "任务" } as StreamRow], ["继续"]).visible).toBe(false);
  expect(projectPostSendSuggestions([
    { kind: "user", text: "任务" } as StreamRow,
    { kind: "assistant", text: "完成", live: true } as StreamRow,
  ], ["继续"]).visible).toBe(false);
  expect(projectPostSendSuggestions([
    { kind: "user", text: "任务" } as StreamRow,
    { kind: "assistant", text: "完成", live: false } as StreamRow,
  ], ["继续"]).visible).toBe(true);
});
```

- [x] **Step 2: Run the test and observe missing post-send projection**

Run: `pnpm --filter cairn-desktop exec vitest run tests/post-send-suggestions.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the projection does not exist.

- [x] **Step 3: Implement the pure projection and official region**

```ts
export function projectPostSendSuggestions(rows: readonly StreamRow[], candidates: readonly string[]) {
  const last = rows.at(-1);
  const visible = candidates.length > 0 && last?.kind === "assistant" && last.live === false;
  return { visible, items: visible ? candidates.slice(0, 4) : [] };
}
```

`PostSendSuggestions` uses the official suggestion-row geometry captured in Task 1. `QuickStarts` remains the Cairn content/icon adapter but loses the old `.empty-below`/`.starts` home layout and receives the official class names.

- [x] **Step 4: Wire selection without auto-send**

Render the region after the final assistant row in `Stream`. `onPick` calls the existing `injectedText` path and focuses the Composer; it must not send. Preserve the existing no-home-mount assertion in `quick-starts-ui.test.tsx` and add an explicit post-send placement assertion.

- [x] **Step 5: Run suggestion, stream, and composer tests**

Run: `pnpm --filter cairn-desktop exec vitest run tests/post-send-suggestions.test.tsx tests/quick-starts-ui.test.tsx tests/stream-process.test.tsx tests/composer-rework.test.tsx --config vitest.config.ts --maxWorkers=2`

Expected: all pass; no suggestion appears on the new-session home or during a live response.

---

### Task 7: Integrate responsive behavior, capture P2 evidence, and close the batch

**Status:** implementation and evidence tooling are complete; final visual sign-off remains blocked by the official session-state/runtime gaps recorded in the P2 summary.

**Files:**
- Create: `apps/desktop/scripts/parity/parity-p2-smoke.cjs`
- Create: `apps/desktop/outputs/claude-parity-p2-2026-11-27/summary.json`
- Create: `apps/desktop/outputs/claude-parity-p2-2026-11-27/diff-classification.json`
- Modify: `apps/desktop/package.json`
- Modify: `STATE.md`
- Test: `apps/desktop/tests/p2-evidence.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6 outputs and the P0 diff CLI.
- Produces: deterministic `candidate/*.png`, `checks[]`, geometry/computed-style readings, per-diff classifications, and a working-tree summary.

- [x] **Step 1: Write the failing P2 evidence test**

```ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const summary = JSON.parse(readFileSync(fileURLToPath(new URL("../outputs/claude-parity-p2-2026-11-27/summary.json", import.meta.url)), "utf8")) as {
  coverage: string; head: string; p1Baseline: { commit: string | null; rendererDigest: string; evidencePath: string }; viewports: string[]; languages: string[]; themes: string[]; failedChecks: number; skippedChecks: number;
};

test("P2 evidence covers the full required matrix and has no silent skips", () => {
  expect(summary.coverage).toBe("working-tree");
  expect(summary.head).toMatch(/^[a-f0-9]{40}$/);
  expect(summary.p1Baseline.rendererDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(summary.p1Baseline.evidencePath).toContain("claude-parity-p1-2026-11-25");
  expect(summary.p1Baseline.commit === null || /^[a-f0-9]{40}$/.test(summary.p1Baseline.commit)).toBe(true);
  expect(summary.viewports).toEqual(["1440x900", "1100x700", "880x700"]);
  expect(summary.languages).toEqual(["zh-CN", "en-US"]);
  expect(summary.themes).toEqual(["light", "dark"]);
  expect(summary.failedChecks).toBe(0);
  expect(summary.skippedChecks).toBe(0);
});
```

- [x] **Step 2: Run the test and observe missing P2 evidence**

Run: `pnpm --filter cairn-desktop exec vitest run tests/p2-evidence.test.ts --config vitest.config.ts --maxWorkers=2`

Expected: FAIL because the P2 summary does not exist.

- [x] **Step 3: Implement the deterministic Electron smoke**

Add `"parity:p2": "pnpm run build && electron scripts/parity/parity-p2-smoke.cjs"`. Reuse the isolated-profile and fixture preload pattern. Exercise real pointer/keyboard/renderer menu-command paths for Add, Environment, Folder, Worktree, Model + Effort, Permissions, Usage, Send/Stop, queue, notices, approvals, Context sections/tabs, Connectors, suggestion pick/focus, sidebar Hide/Show, and 880px overlay behavior. Capture every required viewport/language/theme/state and fail on renderer console errors.

- [x] **Step 4: Compare and classify**

Run the P0 comparator for every English light/dark capture with a state-matched official reference. The 7.37095.0 add/model/permissions captures are new-session home states, so session-menu pixel parity remains a registered gap rather than a forced comparison. Geometry equality is a separate gate and never auto-classifies arbitrary pixel differences as `fixed`; without an approved pixel-level mask or runtime computed-style evidence, changed pixels remain `unexplained` and block visual sign-off. Chinese captures require semantic/computed-style checks and must not be diffed against English text references.

- [ ] **Step 5: Run the complete verification matrix**

```bash
pnpm --filter cairn-desktop parity:reference
pnpm --filter cairn-desktop parity:p2
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2
pnpm test:capped
node --import tsx scripts/typecheck.ts
pnpm desktop-boundary-check
pnpm renderer-layer-check
pnpm docs-check
git diff --check
```

Record real counts, failures, skips, and concurrency. Do not run `mutate-verify` or `head-cert-check` as working-tree evidence.

- [ ] **Step 6: Write the summary and current state**

`summary.json` records the actual `git rev-parse HEAD` captured at execution start, `working-tree` coverage, exact commands/counts, artifact hashes, geometry results, classifications, and every unverified item. Record the P1 baseline as `{ commit: string | null, rendererDigest, evidencePath }`; when P1 is uncommitted, `commit` is null and the digest/evidence path are mandatory. Never hard-code a stale commit or claim ancestry that does not exist. Rewrite the relevant `STATE.md` note within its 6,000-byte budget. Do not append a PROGRESS page until the owner requests a commit or ledger entry.

---

## Self-Review

- **Spec coverage:** §5.2 maps to Tasks 2–3; §5.3 maps to Task 4; §5.4 maps to Task 5; post-send QuickStarts maps to Task 6; §12–§13 map to Tasks 1 and 7; §11.3 behavior preservation is gated by every focused regression set.
- **Reference honesty:** Task 1 blocks affected visual sign-off when an official state cannot be captured under the read-only constraint. Missing evidence is not replaced with guessed pixels.
- **File-cap safety:** Composer is split into focused children; Context state/projections live in their proper layers; PaneDock extraction is mandatory before it crosses 1,200 lines.
- **Type consistency:** `ContextSection`, `ContextTab`, `ComposerDockProps`, `ComposerChinProps`, `OfficialTurnStatusProps`, and `projectPostSendSuggestions` are defined once and consumed under the same names.
- **No fake completion:** P2 does not claim native Settings/final Customize (P3), CLI Import/mode-profile expansion (P4), or full all-surface/HEAD certification (P5).
