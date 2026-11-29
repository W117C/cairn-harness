# Claude Desktop P1: Bilingual Shell, Sidebar, and Home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Cairn's centered title bar, six-row global rail, and hero-style new-session screen with the approved Claude Desktop 6.28899.6 shell/sidebar/home structure, while adding a real Chinese-default locale runtime and a real session-level Claude/Code surface mode.

**Architecture:** P1 keeps the existing Electron/React state architecture. A small external-store locale runtime translates the surfaces touched by P1 without forcing a repository-wide string rewrite; the existing `AppSettings.locale` remains the persistence source. Session surface mode is a sidecar preference, distinct from `PermissionMode` and `ViewMode`, and Claude mode maps to the existing read-only tool policy. The new session header replaces `TitleBar`; the sidebar owns Mode/Hide sidebar above the four official navigation rows; the home is a focused `NewSessionHome` composition of Recent environments and Next steps.

**Tech Stack:** Electron 44, React 18, TypeScript 5.9, Vite 8, Vitest 5, existing Radix dropdown primitives, existing session sidecar/IPC, P0 parity manifest/diff CLI.

**Spec:** `docs/superpowers/specs/2026-11-24-claude-desktop-full-parity-design.md`

## Global Constraints

- Reference baseline remains Claude Desktop `6.28899.6`, bundle ID `com.anthropic.claudefordesktop`, macOS, Code mode. Do not silently rebaseline when the installed app updates.
- Default locale is `zh-CN`; `en-US` is the required second locale. P1 must translate every user-visible string on the shell, sidebar, new-session home, Mode control, and locale selector.
- Cairn-only capabilities are removed from the primary rail, not deleted. P1 provides a temporary Settings > General capability hub; P3 replaces it with the official Customize/settings-window information architecture.
- `SessionSurfaceMode = "claude" | "code"` is not `PermissionMode` and not `ViewMode`. Claude mode uses the existing `read-only` permission policy; Code mode retains the user's selected permission mode.
- Mode changes affect later runs only. They do not copy/fork a session, rewrite history, or add an event kind.
- Native Settings remains P3. P1 Customize opens the existing Settings panel at General and must not be described as native-settings parity.
- Real Claude Code CLI import remains P4. P1 renders no Import row and no disabled placeholder because no real scanner exists yet.
- Preserve all P0 changes and unrelated dirty files. Do not reset, stash, delete, or commit them.
- Do not create commits unless the owner explicitly asks. Each task ends reviewed and uncommitted.
- Do not add dependencies. Do not hand-edit `apps/desktop/src/renderer/vendor/cds-official/tokens.css`; re-vendor the extracted 6.28899.6 file byte-for-byte.
- `outputs/` contains evidence only: JSON, PNG, logs, and Markdown. Never place TypeScript source copies there.
- Renderer layering remains `state/` → `derived/` → `components/`/`panes/` → `App.tsx`; every renderer source stays ≤1,200 lines and `App.tsx` ≤900.
- Source-text judges must read the whole app surface through `apps/desktop/tests/helpers/app-surface.ts`.
- Screenshot diff is diagnostic, not a substitute for DOM geometry, computed-style, keyboard, focus, or real Electron interaction checks.
- A skipped check is not a pass. Report actual test counts, concurrency, failures, skipped checks, and whether evidence covers the working tree or a commit.

## File Structure

- `src/surface-mode.ts` — dependency-free session surface-mode values, validation, and permission mapping.
- `src/main/session-preferences.ts` — sidecar read/write support for `surfaceMode`.
- `src/main/session-metadata.ts` — metadata-side `surfaceMode` validation and patching.
- `src/main/session-handlers.ts` — strict IPC patch validation for `model`, `thinking`, and `surfaceMode`.
- `src/main/ipc-protocol.ts` — v82 protocol signature/history and `SessionInfoPayload.surfaceMode`.
- `apps/desktop/src/renderer/state/locale.ts` — locale store, `useLocale`, `useStrings`, formatting, hydration, and cross-window updates.
- `apps/desktop/src/renderer/components/LocaleRuntime.tsx` — one hydration/broadcast subscription above main and popout renderers.
- `apps/desktop/src/renderer/strings-en-US.ts` — typed English overrides for the P1 catalog.
- `apps/desktop/src/renderer/state/workbench-preferences.ts` — permission/theme/text/UI/Ctrl+Tab/template bootstrap cluster extracted from `workbench.ts`.
- `apps/desktop/src/renderer/state/session-surface-mode.ts` — pending/per-session mode state, hydration, selection, and persistence.
- `apps/desktop/src/renderer/components/SessionHeader.tsx` — official left-aligned session/new-session header and tool seam.
- `apps/desktop/src/renderer/components/SurfaceModeControl.tsx` — Claude/Code segmented control and Hide sidebar action.
- `apps/desktop/src/renderer/components/NewSessionHome.tsx` — official home composition, brand placement, and two-card layout.
- `apps/desktop/src/renderer/components/ProjectLauncher.tsx` — Recent environments + Next steps; no branch row or standalone Add Project card.
- `apps/desktop/src/renderer/components/CapabilityLinks.tsx` — temporary P1 Settings > General links to Cairn-only secondary surfaces.
- `apps/desktop/src/renderer/components/AppRail.tsx` — exactly New / Search / Routines / Customize.
- `apps/desktop/src/renderer/components/TitleBar.tsx` — retired after `SessionHeader` and its tests replace it.
- `apps/desktop/src/renderer/state/empty-surface.ts` — retains only the composer transition measurement/animation; QuickStarts/branch IO leaves the home path.
- `apps/desktop/src/renderer/main.tsx` — locale runtime boot and removal of wallpaper from the primary window surface.
- `apps/desktop/src/main/index.ts` — primary window remains solid and `hiddenInset`; wallpaper/vibrancy no longer shapes the primary shell.
- `apps/desktop/src/renderer/styles.css`, `cds-components.css`, `cds-adapter.css` — official shell/sidebar/home geometry and token consumption; no private wallpaper/glass on the primary surface.
- `apps/desktop/scripts/parity/parity-p1-smoke.cjs` — deterministic Electron capture and semantic checks for P1.
- `apps/desktop/outputs/claude-parity-p1-2026-11-25/` — candidate PNGs, DOM/computed-style JSON, diff JSON/PNGs, classifications, and summary.
- Tests are migrated in place where product truth changed; behavior-preserving sidebar/session/search/routing tests remain unchanged.

## Follow-on Boundary

P0 listed Mode profiles under P4. P1 now implements the minimum real Mode contract required by the approved sidebar and §4.3. P4 must not duplicate it; P4 owns CLI import and any later mode-profile expansion. P2 owns Composer/conversation/menu/Context visuals and the post-send QuickStarts relocation. P3 owns native Settings, final Customize, and secondary-page shells. P5 owns the full cross-product screenshot matrix and final certification.

---

### Task 1: Pin the 6.28899.6 CDS baseline and measure P1 geometry

**Files:**
- Modify: `apps/desktop/src/renderer/vendor/cds-official/tokens.css`
- Modify: `apps/desktop/src/renderer/vendor/cds-official/components.css`
- Modify: `apps/desktop/src/renderer/vendor/cds-official/components.json`
- Modify: `apps/desktop/src/renderer/vendor/cds-official/component-map.json`
- Modify: `apps/desktop/src/renderer/vendor/cds-official/UPSTREAM.json`
- Modify: `apps/desktop/tests/cds-parity.test.ts`
- Modify: `apps/desktop/tests/cds-components.test.ts`
- Modify: `apps/desktop/tests/cds-upstream-drift.test.ts`
- Create: `apps/desktop/tests/cds-pinned-baseline.test.ts`
- Create: `apps/desktop/scripts/parity/privacy-mask.cjs`
- Create: `apps/desktop/outputs/claude-parity-p1-2026-11-25/reference-geometry.json`
- Create: `apps/desktop/outputs/claude-parity-p1-2026-11-25/official/home-geometry-en-light.png`

**Interfaces:**
- Consumes: P0 `reference-css.json`, sealed screenshots, and the exact 6.28899.6 extraction cache.
- Produces: vendored CDS facts pinned to 6.28899.6 and a geometry record consumed by Tasks 4, 6, 7, and 9.

- [ ] **Step 1: Write the failing pinned-baseline test**

```ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const vendor = fileURLToPath(new URL("../src/renderer/vendor/cds-official/", import.meta.url));
const reference = JSON.parse(readFileSync(fileURLToPath(new URL("../outputs/claude-parity-reference-2026-11-24/reference-css.json", import.meta.url)), "utf8")) as {
  shortVersion: string;
  tokensSha256: string;
  componentsSha256: string;
  componentCount: number;
};

describe("P1 pinned CDS baseline", () => {
  it("uses the sealed 6.28899.6 token sheet, not the auto-updated local app", () => {
    const bytes = readFileSync(`${vendor}tokens.css`);
    expect(reference.shortVersion).toBe("6.28899.6");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(reference.tokensSha256);
    expect(bytes.byteLength).toBe(35639);
  });

  it("uses the sealed 55-component extraction", () => {
    const bytes = readFileSync(`${vendor}components.json`);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(reference.componentsSha256);
    expect(reference.componentCount).toBe(55);
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/cds-pinned-baseline.test.ts --config vitest.config.ts`

Expected: FAIL because the vendored files still carry the 6.6395.1 hashes.

- [ ] **Step 3: Re-vendor only from the sealed extraction cache**

Run from the worktree root:

```bash
test "$(sha256sum apps/desktop/.cache/claude-parity-css/tokens.css | cut -d' ' -f1)" = "71894fde66a855514d8beeede76afa8e4f508ab42853bc64747c5748eaa561c6"
test "$(sha256sum apps/desktop/.cache/claude-parity-css/MainWindowPage.css | cut -d' ' -f1)" = "e86d7f2286cc17f33816a5f2a2012a69fa0921d112ad2d774ec31b1e94fdd140"
cp apps/desktop/.cache/claude-parity-css/tokens.css apps/desktop/src/renderer/vendor/cds-official/tokens.css
node apps/desktop/scripts/extract-cds-components.mjs \
  apps/desktop/.cache/claude-parity-css/MainWindowPage.css \
  apps/desktop/src/renderer/vendor/cds-official
```

Expected measured values:

```text
tokens.css      71894fde66a855514d8beeede76afa8e4f508ab42853bc64747c5748eaa561c6  35639 bytes
components.css  a36f7827b04b36bc2bd2bb311adc0b559d694ba2f7c77a973948917f7c7e963f  41515 bytes
components.json 4cc860f493144936f17c134c831ba90e378fc3ae978dbf767dbcecc474ba15cb  29176 bytes
component count 55; rules 146; declarations 445
```

Do not run `extract-cds-tokens.py --write` against the currently installed Claude app: it has auto-updated beyond the approved baseline.

- [ ] **Step 4: Update `UPSTREAM.json` and the component ledger from measured facts**

Set `extractedFrom.shortVersion` to `6.28899.6`, `asarSha256` to `4407fe8e7abe8452785b327ca68a6d0393c7c924391d94bccc73feef34e4c060`, and the renderer evidence member/hash/bytes to the P0 values. Replace the three generated-file records with the measured values above. Recompute `component-map.json`'s hash after classifying all 55 entries. Keep the existing licensing notes and explicitly state that live-app drift must not silently rebaseline this pinned corpus.

- [ ] **Step 5: Migrate the upstream-drift judge without weakening it**

Replace source-string assertions that describe the old extractor implementation with assertions on the current delimiter-aware behavior. The live-app comparison runs only when the installed short version equals `6.28899.6`. When the installed app differs, the test must assert that vendored tokens/components still match P0's sealed historical hashes and report the installed version as a newer, intentionally unpinned upstream. Do not convert this case to `skip` or a vacuous pass.

- [ ] **Step 6: Measure official P1 geometry and write the evidence record**

Use the sealed `home-en-light.png`, `sidebar-en-light.png`, and official CSS. First audit the P0 masks: `home.dynamic-environments` currently covers layout-critical card geometry. From the ignored raw 6.28899.6 capture, create `privacy-mask.cjs` using `nativeImage.createFromPath(raw).crop({rect}).resize({width:8,height:8}).resize({width:rect.width,height:rect.height})`, copy each pixelated mask's raw bitmap bytes into the source bitmap, then encode with `nativeImage.createFromBitmap(bitmap, source.getSize()).toPNG()`. Pixelate only the dynamic text rectangles. Write the privacy-safe result to `official/home-geometry-en-light.png`; record the raw source hash, output hash, exact rectangles, and a reviewer confirmation that no personal/dynamic text is readable. Never commit the raw capture. If a safe text-only mask cannot be produced, mark card pixel geometry unverified rather than hiding the whole card with a mask.

Record at least:

```json
{
  "schemaVersion": 1,
  "reference": { "shortVersion": "6.28899.6", "homeSha256": "a4a823a1b978f8f70ad9ec3cb49cc499417586f439b39f4c2e2144a508d506cb", "sidebarSha256": "fb8cb66a6d7cc0da5e680db89d2f0e96e3f101d1b4fca812709f27d0a416a37f" },
  "home": { "width": 1005, "height": 732, "sidebarWidth": 260, "headerHeight": 52 },
  "sidebar": { "defaultWidth": 260, "minWidth": 240, "maxWidth": 368 },
  "measurement": "sidebar default and header height are pixel-measured from sealed 1x PNGs; min/max retain Cairn's existing drag domain until an official drag capture is recorded"
}
```

If an official min/max drag capture is made under the owner's existing reference-capture authorization, replace the retained Cairn values with the measured values and record the capture hashes. Never guess a new limit.

- [ ] **Step 7: Run the focused CDS tests and typecheck**

```bash
pnpm --filter cairn-desktop exec vitest run tests/cds-pinned-baseline.test.ts tests/cds-parity.test.ts tests/cds-components.test.ts tests/cds-upstream-drift.test.ts --config vitest.config.ts
node --import tsx scripts/typecheck.ts
pnpm --filter cairn-desktop parity:reference
git diff --check
```

Expected: all focused tests pass; reference evidence remains `ok:true` with 22 artifacts; typecheck reports 0 errors.

---

### Task 2: Add the bilingual locale runtime and visible language selector

**Files:**
- Create: `apps/desktop/src/renderer/state/locale.ts`
- Create: `apps/desktop/src/renderer/components/LocaleRuntime.tsx`
- Create: `apps/desktop/src/renderer/strings-en-US.ts`
- Modify: `apps/desktop/src/renderer/strings.ts`
- Modify: `apps/desktop/src/renderer/main.tsx`
- Modify: `apps/desktop/src/renderer/components/RenderErrorBoundary.tsx`
- Modify: `apps/desktop/src/renderer/components/settings/GeneralSection.tsx`
- Modify: `apps/desktop/src/renderer/components/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/index.html`
- Create: `apps/desktop/tests/locale-runtime.test.ts`
- Create: `apps/desktop/tests/locale-selector.test.tsx`

**Interfaces:**
- Consumes: existing `AppSettings.locale: "zh-CN" | "en-US"`.
- Produces:
  - `type Locale = "zh-CN" | "en-US"`.
  - `getLocale(): Locale`.
  - `setLocale(next: Locale): void`.
  - `hydrateLocale(): Promise<Locale>`.
  - `useLocale(): Locale`.
  - `useStrings(): StringCatalog`.
  - `getStrings(locale?: Locale): StringCatalog`.
  - `formatLocaleDate(value: string | number | Date, locale?: Locale): string`.
  - `formatLocaleNumber(value: number, locale?: Locale): string`.

- [ ] **Step 1: Write failing locale-runtime tests**

```ts
import { beforeEach, describe, expect, it } from "vitest";
import { formatLocaleDate, formatLocaleNumber, getLocale, getStrings, setLocale } from "../src/renderer/state/locale";

describe("locale runtime", () => {
  beforeEach(() => setLocale("zh-CN"));

  it("defaults to Chinese and switches the P1 catalog to English", () => {
    expect(getLocale()).toBe("zh-CN");
    expect(getStrings().sidebar.newTask).toBe("新任务");
    setLocale("en-US");
    expect(getLocale()).toBe("en-US");
    expect(getStrings().sidebar.newTask).toBe("New");
  });

  it("formats numbers with the active locale", () => {
    expect(formatLocaleNumber(12345.6)).toBe("12,345.6");
    setLocale("en-US");
    expect(formatLocaleNumber(12345.6)).toBe("12,345.6");
  });

  it("formats dates with the requested locale", () => {
    const value = Date.UTC(2026, 10, 25);
    expect(formatLocaleDate(value, "zh-CN")).not.toBe(formatLocaleDate(value, "en-US"));
  });

  it("keeps untranslated legacy keys on Chinese until their surface batch", () => {
    setLocale("en-US");
    expect(getStrings().app.brand).toBe("Cairn");
    expect(typeof getStrings().composer.send).toBe("string");
  });
});
```

Add a test that every P1 key listed in `P1_ENGLISH_KEYS` exists in both catalogs. The list must cover `sessionHeader`, `surfaceMode`, `home`, `sidebar.newTask/search/rowSearch/rowRoutines/rowCustomize`, `general.language/languageChinese/languageEnglish`, `capabilityLinks`, and the ProjectLauncher labels/ARIA strings.

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/locale-runtime.test.ts --config vitest.config.ts`

Expected: FAIL because `state/locale.ts` does not exist.

- [ ] **Step 3: Implement the store and typed English overrides**

Add the P1 catalog groups to `STR` before deriving its type: `sessionHeader` (newSession, rename, renameAria, terminal, files, changes, tools, details, outline), `surfaceMode`, `home`, `capabilityLinks`, `tools`, `navigation`, and `general.language/languageChinese/languageEnglish`. Then add `export type StringCatalog = typeof STR`. In `strings-en-US.ts`:

```ts
import type { StringCatalog } from "./strings";

type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };

export const STR_EN: DeepPartial<StringCatalog> = {
  sidebar: {
    newTask: "New",
    search: "Search sessions",
    searchPlaceholder: "Search sessions…",
    rowSearch: "Search",
    rowRoutines: "Routines",
    rowCustomize: "Customize",
  },
  home: {
    title: "New session",
    recentEnvironments: "Recent environments",
    nextSteps: "Next steps",
    chooseEnvironment: "Choose environment",
    localEnvironment: "Local",
    autoEnabled: "Auto mode on",
    enableAuto: "Enable auto mode",
  },
  surfaceMode: {
    claude: "Claude",
    code: "Code",
    claudeDescription: "Chat with read-only tools",
    codeDescription: "Full workspace and developer tools",
    hideSidebar: "Hide sidebar",
  },
  general: {
    language: "Language",
    languageChinese: "简体中文",
    languageEnglish: "English",
  },
};
```

Implement a recursive string-only merge in `locale.ts`, cache the merged Chinese/English catalogs, and use `useSyncExternalStore(subscribe, getLocale, getLocale)` (with the server snapshot) for `useLocale`/`useStrings`. `setLocale` validates the value, writes `document.documentElement.lang` when a DOM exists, notifies subscribers, and posts `{type:"locale", locale}` on `BroadcastChannel("cairn.locale.v1")` when available. The channel listener calls the same local update path without echoing. `hydrateLocale` reads settings once and falls back to `zh-CN` on failure; it must not turn a settings-read failure into a blank window.

- [ ] **Step 4: Boot the runtime for main and popout windows**

In `main.tsx`, mount one `LocaleRuntime` component above both `App` and `PopoutApp`. It calls `hydrateLocale`, subscribes to the broadcast channel, and renders children only after the first hydration attempt. Keep the existing Chinese boot placeholder and `<html lang="zh-CN">` as the fail-closed default. Make `RenderErrorBoundary` subscribe to the locale store so crash/retry/reload/details labels change without remounting the application.

In `PopoutApp`, replace the theme-only settings read with the shared locale runtime; document title and pane labels use `getStrings()`/`formatLocaleDate` where applicable.

- [ ] **Step 5: Add the General language selector and immediate persistence**

Add a `SettingsRow` with `role="radiogroup"` and two native buttons (`aria-checked`, roving `tabIndex`, arrow-key handling through `applyRadioNavigation`). The selected value comes from `props.settings.locale`; `onLocaleChange` is a new required prop. In `SettingsPanel`, implement `saveLocale` as a direct `window.agent.setSettings({ locale: next })`, update local settings, call `setLocale(next)`, and show the existing save/error feedback. Do not add `locale` to `panelPatch`; the existing comment explains why that whitelist stays narrow.

- [ ] **Step 6: Write the failing selector test, then implement and verify it**

The test renders `GeneralSection` with `locale:"zh-CN"`, clicks English, and asserts the callback receives `"en-US"`, the radio checked state moves, and the group has an accessible Chinese/English name. Run:

```bash
pnpm --filter cairn-desktop exec vitest run tests/locale-runtime.test.ts tests/locale-selector.test.tsx tests/settings-sections.test.tsx tests/workbench-bootstrap.test.tsx --config vitest.config.ts
node --import tsx scripts/typecheck.ts
```

Expected: all focused tests pass. Every component touched by Tasks 4, 6, and 7 calls `useStrings()` (or `getStrings()` in a non-React callback) instead of reading the static Chinese `STR` binding. Module-level label arrays that capture `STR` must move inside render or become functions of the active catalog. Legacy components outside P1 may continue using `STR` until their own batch.

---

### Task 3: Extract the preferences state cluster before adding Mode state

**Files:**
- Create: `apps/desktop/src/renderer/state/workbench-preferences.ts`
- Modify: `apps/desktop/src/renderer/state/workbench.ts`
- Create: `apps/desktop/tests/workbench-preferences.test.tsx`

**Interfaces:**
- Consumes: `setLastError` and the existing `useWorkbenchBootstrap`.
- Produces:

```ts
interface WorkbenchPreferences {
  mode: PermissionMode;
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  modeRef: MutableRefObject<PermissionMode>;
  themePref: ThemePref;
  setThemePref: Dispatch<SetStateAction<ThemePref>>;
  changeTheme: (next: ThemePref) => void;
  textSize: TextSizeSetting;
  setTextSize: Dispatch<SetStateAction<TextSizeSetting>>;
  uiSize: UiSizeSetting;
  setUiSize: Dispatch<SetStateAction<UiSizeSetting>>;
  ctrlTabCycle: boolean;
  setCtrlTabCycle: Dispatch<SetStateAction<boolean>>;
  templates: { id: string; name: string; description: string; runKind: "static" | "vite" }[];
}
```

- [ ] **Step 1: Add characterization tests for the extracted cluster**

Test that initial settings hydrate `mode`, `theme`, `textSize`, `uiSize`, and `ctrlTabCycle`; that a settings read failure reaches `setLastError`; and that template failure returns an empty list rather than a fake template. These are behavior tests, not source-location assertions.

- [ ] **Step 2: Run the new tests against the current implementation**

Run: `pnpm --filter cairn-desktop exec vitest run tests/workbench-preferences.test.tsx tests/workbench-bootstrap.test.tsx --config vitest.config.ts`

Expected: the new tests fail because the module does not exist; the existing bootstrap tests establish the behavior to preserve.

- [ ] **Step 3: Move the existing declarations without changing behavior**

Move the current permission state/ref, Ctrl+Tab state, and `useWorkbenchBootstrap` call from `workbench.ts` into `useWorkbenchPreferences`. Keep theme/text/UI setters owned by `useChrome`; pass those setters into the bootstrap exactly as today. Replace the old declarations with one destructure and remove now-unused imports.

- [ ] **Step 4: Verify the cap and regression surface**

```bash
pnpm --filter cairn-desktop exec vitest run tests/workbench-preferences.test.tsx tests/workbench-bootstrap.test.tsx tests/permission-confirm.test.ts tests/settings-sections.test.tsx --config vitest.config.ts
node --import tsx scripts/typecheck.ts
pnpm renderer-layer-check
wc -l apps/desktop/src/renderer/state/workbench.ts apps/desktop/src/renderer/state/workbench-preferences.ts
```

Expected: focused tests pass; `workbench.ts` is below 1,200 lines with enough headroom for Task 5; layer check passes.

---

### Task 4: Replace the centered title bar with the official session header

**Files:**
- Create: `apps/desktop/src/renderer/components/SessionHeader.tsx`
- Create: `apps/desktop/src/renderer/components/session-header.css`
- Modify: `apps/desktop/src/renderer/panes/AppToolbar.tsx`
- Modify: `apps/desktop/src/renderer/components/WorkbenchTools.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`
- Modify: `apps/desktop/src/renderer/main.tsx`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/renderer/styles.css`
- Delete after migration: `apps/desktop/src/renderer/components/TitleBar.tsx`
- Replace: `apps/desktop/tests/titlebar.test.tsx` with `apps/desktop/tests/session-header.test.tsx`

**Interfaces:**
- Consumes: Task 3 preferences; existing rename/goal/outline/tool callbacks.
- Produces: `SessionHeader` with left-aligned title, new-session label, a `codeMode: boolean` tool seam, and an overflow/details seam for Cairn-only status controls. Task 5 replaces the temporary `codeMode` input with the real `surfaceMode === "code"` value.

- [ ] **Step 1: Write failing session-header tests**

Render `SessionHeader` and assert:

```ts
const html = renderToStaticMarkup(<SessionHeader
  title="修复登录"
  activeId="s1"
  codeMode
  onRename={() => undefined}
  onOpenTerminal={() => undefined}
  onOpenFiles={() => undefined}
/>);

expect(html).toContain('data-session-header="true"');
expect(html).toContain('data-header-title="true"');
expect(html).not.toContain("tb-center");
expect(html.indexOf("修复登录")).toBeLessThan(html.indexOf('data-header-tools="true"'));
expect(html).toContain('aria-label="打开终端"');
expect(html).toContain('aria-label="打开文件"');
```

Add `codeMode={false}` coverage asserting Terminal/Files/Changes controls are absent, F2 rename still works for an existing session, new-session mode has no rename button, and all interactive header children remain `-webkit-app-region:no-drag`.

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/session-header.test.tsx --config vitest.config.ts`

Expected: FAIL because `SessionHeader` does not exist.

- [ ] **Step 3: Implement the header and migrate toolbar content**

Build `SessionHeader` as a 52px `data-cds="Toolbar"` with three regions: native-control gutter, left title, right tools. Reuse the existing rename input/button behavior from `renderAppToolbar`, including bound-session rename, Enter/Escape/blur, IME-safe commit, and F2. New sessions show the localized `New session` label and Cairn mark in the official home position, not a centered `Cairn` title band.

Move GoalChip and WorkStatusPill into a header details popover so their pause/resume/clear/dismiss and process/todo behavior remains reachable without becoming a permanent private pill. Keep the outline control as a session tool. `WorkbenchTools` accepts `showCodeTools: boolean` and exposes Terminal and Files as the primary icon buttons when true; Changes, plugin sidebar, inspector, and focus mode move into its overflow menu. Every existing callback remains wired.

Replace `WorkbenchView`'s `<TitleBar …>` with `<SessionHeader … codeMode />`; Task 5 changes that literal to `codeMode={surfaceMode === "code"}`. Remove `TitleBar` imports and delete the component only after no source/test/smoke references remain.

- [ ] **Step 4: Retire wallpaper/vibrancy from the primary surface**

In `main.tsx`, remove `bootWallpaper`, `useWallpaperView`, and `WallpaperLayer` from the primary `App` branch. Keep the popout branch wallpaper-free. In `src/main/index.ts`, stop applying `windowVibrancy`/translucent background to the primary window; retain `titleBarStyle:"hiddenInset"`, `minWidth:880`, and a solid theme background. Settings storage and wallpaper modules remain until P3 removes/remaps them, but they must not affect the P1 primary shell.

Update `.app`, `.titlebar`/session-header, sidebar, and home backgrounds to consume official CDS surface tokens. Do not leave `backdrop-filter`, private shadows, or wallpaper variables on the primary shell.

- [ ] **Step 5: Verify structure, styles, and real renderer behavior**

```bash
pnpm --filter cairn-desktop exec vitest run tests/session-header.test.tsx tests/workbench-tools.test.tsx tests/render-structure.test.tsx tests/layout-motion.test.tsx --config vitest.config.ts
pnpm --filter cairn-desktop build
pnpm --filter cairn-desktop smoke:layout
node --import tsx scripts/typecheck.ts
pnpm renderer-layer-check
git diff --check
```

Expected: no centered-title assertions remain; header geometry reports height 52 at 1005×732; Code tools are visible only in Code mode; no wallpaper layer or primary glass surface is present; existing rename/focus/tool callbacks pass.

---

### Task 5: Implement real session-level Claude/Code surface mode

**Files:**
- Create: `src/surface-mode.ts`
- Modify: `src/main/session-preferences.ts`
- Modify: `src/main/session-metadata.ts`
- Modify: `src/main/session-handlers.ts`
- Modify: `src/main/ipc-protocol.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/renderer/state/session-prefs.ts`
- Create: `apps/desktop/src/renderer/state/session-surface-mode.ts`
- Modify: `apps/desktop/src/renderer/state/run-queue.ts`
- Modify: `apps/desktop/src/renderer/state/workbench.ts`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`
- Modify: `apps/desktop/src/renderer/components/Composer.tsx`
- Create: `tests/session-surface-mode.test.ts`
- Modify: `tests/session-prefs-handlers.test.ts`
- Modify: `tests/ipc-protocol-version.test.ts`
- Modify: `apps/desktop/tests/protocol-version.test.ts`
- Modify: `apps/desktop/tests/session-prefs.test.ts`
- Modify: `apps/desktop/tests/session-prefs-run-routing.test.ts`

**Interfaces:**
- Consumes: existing `sessionPrefsSet`, session list metadata, `runKey`, and `PermissionMode`.
- Produces:

```ts
export const SESSION_SURFACE_MODES = ["claude", "code"] as const;
export type SessionSurfaceMode = (typeof SESSION_SURFACE_MODES)[number];
export function isSessionSurfaceMode(value: unknown): value is SessionSurfaceMode;
export function permissionModeForSurface(mode: PermissionMode, surface: SessionSurfaceMode): PermissionMode;
```

`permissionModeForSurface("full-access", "claude")` returns `"read-only"`; Code returns the supplied mode.

- [ ] **Step 1: Write failing core and handler tests**

```ts
import { describe, expect, it } from "vitest";
import { isSessionSurfaceMode, permissionModeForSurface } from "../src/surface-mode";

describe("session surface mode", () => {
  it("accepts only claude/code", () => {
    expect(isSessionSurfaceMode("claude")).toBe(true);
    expect(isSessionSurfaceMode("code")).toBe(true);
    expect(isSessionSurfaceMode("verbose")).toBe(false);
    expect(isSessionSurfaceMode(null)).toBe(false);
  });

  it("clamps Claude mode to read-only without changing Code mode", () => {
    expect(permissionModeForSurface("full-access", "claude")).toBe("read-only");
    expect(permissionModeForSurface("auto", "code")).toBe("auto");
  });
});
```

Extend handler tests to accept `{surfaceMode:"claude"}`, reject unknown values and unknown keys, reject an empty patch, clear with `null`, and preserve model/thinking patches. Extend sidecar tests for read/write round-trip and legacy files without the field.

- [ ] **Step 2: Run tests and verify RED**

```bash
pnpm exec vitest run --config tests/vitest.config.ts tests/session-surface-mode.test.ts tests/session-prefs-handlers.test.ts --maxWorkers=2
pnpm --filter cairn-desktop exec vitest run tests/session-prefs.test.ts tests/session-prefs-run-routing.test.ts --config vitest.config.ts
```

Expected: FAIL because the mode module/field do not exist.

- [ ] **Step 3: Extend the existing sidecar and IPC contract**

Add the dep-free module above. Add optional `surfaceMode` to `SessionPreferences`, `SessionMetadataRecord`, `SessionInfoPayload`, and the `sessionPrefsSet` patch type. Read paths treat absence as `"code"`; invalid stored values fail closed to `"code"` rather than granting a broader policy. `setPrefs` validates with `isSessionSurfaceMode`; `null` deletes the override. The handler accepts exactly `model`, `thinking`, and `surfaceMode`.

Populate `SessionInfoPayload.surfaceMode` in the existing session-list projection from the same sidecar reader used for model/thinking; do not derive it from events. Bump `IPC_PROTOCOL_VERSION` from 81 to 82 and add the v82 history line. Update the two protocol-version tests and API member-count assertions only where the measured interface shape requires it; do not lower expected counts blindly.

- [ ] **Step 4: Add renderer mode state and persistence**

Extend `hydrateSessionPrefs` with a `surfaceModes` map and `SessionPrefsSource.surfaceMode`. Add `useSessionSurfaceMode` with:

```ts
interface SessionSurfaceModeState {
  activeSurfaceMode: SessionSurfaceMode;
  pendingSurfaceMode: SessionSurfaceMode;
  selectSurfaceMode: (next: SessionSurfaceMode) => void;
  surfaceModeBySession: MutableRefObject<Map<string, SessionSurfaceMode>>;
}
```

The active value is keyed by `runKey(activeWorkspace, activeId)`. Missing/legacy sessions use `code`. Selecting a mode updates memory immediately, persists through `saveSessionPrefs(sessionId, {surfaceMode:next}, workspace)`, and reports save failure through the existing session error surface without rolling back the visible selection. With no active session it updates `pendingSurfaceMode`.

- [ ] **Step 5: Apply the mode at dispatch time**

In `run-queue.ts`, compute the target key before `window.agent.run` and use:

```ts
const surface = surfaceModeBySession.current.get(key) ?? "code";
const effectiveMode = permissionModeForSurface(modeRef.current, surface);
const res = await window.agent.run({ message: msg.text, mode: effectiveMode, /* existing fields */ });
```

On first-session creation, seed the map from `pendingSurfaceMode` and persist non-default Claude mode before the first run. Queue drain reads the map for every message, so a mode change applies to the next message rather than being captured at queue creation. Existing in-flight runs are untouched.

Add required `surfaceMode: SessionSurfaceMode` to `Composer`'s props and pass it from `WorkbenchView`; the home receives the same value through `NewSessionHome`. Pass `codeMode={surfaceMode === "code"}` to `SessionHeader` and `showCodeTools={surfaceMode === "code"}` to `WorkbenchTools`. Claude mode hides Code-only environment/worktree/terminal/file/change controls and shows the localized read-only explanation; Code mode preserves the current workspace/permission behavior.

- [ ] **Step 6: Verify real routing and persistence**

```bash
pnpm exec vitest run --config tests/vitest.config.ts tests/session-surface-mode.test.ts tests/session-prefs-handlers.test.ts tests/session-prefs-routing.test.ts tests/ipc-protocol-version.test.ts --maxWorkers=2
pnpm --filter cairn-desktop exec vitest run tests/session-prefs.test.ts tests/session-prefs-run-routing.test.ts tests/session-prefs-isolation.test.ts tests/protocol-version.test.ts --config vitest.config.ts
node --import tsx scripts/typecheck.ts
pnpm desktop-boundary-check
```

Expected: Claude dispatch is read-only even when the stored permission is full-access; Code dispatch preserves the selected mode; same session id in different workspaces does not share mode; restart hydration works; no event kind is added.

---

### Task 6: Rebuild the sidebar around Mode and the four official rows

**Files:**
- Create: `apps/desktop/src/renderer/components/SurfaceModeControl.tsx`
- Create: `apps/desktop/src/renderer/components/surface-mode-control.css`
- Create: `apps/desktop/src/renderer/components/CapabilityLinks.tsx`
- Modify: `apps/desktop/src/renderer/components/AppRail.tsx`
- Modify: `apps/desktop/src/renderer/components/Sidebar.tsx`
- Modify: `apps/desktop/src/renderer/components/AccountMenu.tsx`
- Modify: `apps/desktop/src/renderer/components/PageContextSidebar.tsx`
- Modify: `apps/desktop/src/renderer/components/AddProjectMenu.tsx`
- Modify: `apps/desktop/src/renderer/navigation.ts`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchSidebar.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchSidebarHost.tsx`
- Modify: `apps/desktop/src/renderer/components/settings/GeneralSection.tsx`
- Modify: `apps/desktop/src/renderer/components/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchOverlays.tsx`
- Modify: `apps/desktop/src/renderer/state/chrome.ts`
- Modify: `apps/desktop/tests/app-rail.test.tsx`
- Modify: `apps/desktop/tests/workbench-sidebar.test.tsx`
- Create: `apps/desktop/tests/surface-mode-control.test.tsx`
- Create: `apps/desktop/tests/capability-links.test.tsx`

**Interfaces:**
- Consumes: Task 5 `SessionSurfaceModeState`; existing sidebar callbacks and `AppDestination` routes.
- Produces: four primary navigation rows and a reachable secondary-capability hub without deleting routes.

- [ ] **Step 1: Write failing rail and Mode-control tests**

Assert the rail has exactly four `.app-rail-item` rows in this order: New, Search, Routines, Customize. Assert no `data-destination="plugins"` or `"memory"` row exists. Preserve assertions for New shortcut, search controlled expansion/focus, `aria-current`, badges on Routines when applicable, and real callbacks.

Render `SurfaceModeControl` and assert Claude/Code are native buttons in a `radiogroup`, the selected button has `aria-checked`, Hide sidebar has an accessible name and callback, and the control appears before the navigation rail in `WorkbenchSidebar`.

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/app-rail.test.tsx tests/surface-mode-control.test.tsx tests/workbench-sidebar.test.tsx --config vitest.config.ts`

Expected: FAIL because the rail still has six rows and the Mode control does not exist.

- [ ] **Step 3: Implement the official sidebar top**

Remove Skills/Memory from `DESTINATION_ROWS`; keep their route types and pages. Add `SurfaceModeControl` above `AppRail`, wired to Task 5 and `toggleSidebar`. The Hide sidebar button replaces the old TitleBar toggle. Keep focus behavior, search state, project/session list, pinned/archive groups, menus, account menu, and resize handle intact.

Set `SIDEBAR_DEFAULT` to the measured 260. Keep the measured/retained min/max from Task 1 and clamp legacy localStorage values into that domain.

- [ ] **Step 4: Translate the complete sidebar surface**

Replace static `STR` reads with `useStrings()` in `AppRail`, `Sidebar`, `AccountMenu`, `PageContextSidebar`, `AddProjectMenu`, and `SurfaceModeControl`. Move module-level translated label arrays inside render or derive them from the active catalog. Add a `navigation` catalog group for page/filter labels currently hardcoded in `navigation.ts`; keep route ids unchanged. Extend `P1_ENGLISH_KEYS` and `STR_EN` until every string reachable from these components has an English value, including project/session menus, empty/error states, account/theme/reduced-motion labels, search, pinned/archive groups, and picker actions.

- [ ] **Step 5: Keep every Cairn-only capability reachable**

Customize opens the existing Settings panel at General. Add `CapabilityLinks` to General with real links for Skills, Plugins, Memory, Automation, Team, and Channels. Define:

```ts
type CairnCapability = "skills" | "plugins" | "memory" | "automation" | "team" | "channels";
onOpenCapability: (capability: CairnCapability) => void;
```

`WorkbenchOverlays` routes page capabilities through `openDestination` and closes Settings first; section capabilities use `setSettingsSection` and keep Settings open. No link is disabled or fake. Add a visible note that P3 will move this hub into the official Customize/settings window.

- [ ] **Step 6: Verify sidebar behavior and accessibility**

```bash
pnpm --filter cairn-desktop exec vitest run tests/app-rail.test.tsx tests/surface-mode-control.test.tsx tests/workbench-sidebar.test.tsx tests/capability-links.test.tsx tests/sidebar-groups.test.ts tests/sidebar-session-search.test.ts tests/sessions-view.test.ts tests/destination-workspace.test.tsx --config vitest.config.ts
pnpm --filter cairn-desktop smoke:layout
node --import tsx scripts/typecheck.ts
pnpm renderer-layer-check
```

Expected: four primary rows; Mode/Hide sidebar precede them; default sidebar width is 260; all existing session/search/project/account behaviors and all six secondary capability links pass.

---

### Task 7: Rebuild the new-session home as Recent environments + Next steps

**Files:**
- Create: `apps/desktop/src/renderer/components/NewSessionHome.tsx`
- Create: `apps/desktop/src/renderer/components/new-session-home.css`
- Modify: `apps/desktop/src/renderer/components/ProjectLauncher.tsx`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`
- Modify: `apps/desktop/src/renderer/state/empty-surface.ts`
- Modify: `apps/desktop/src/renderer/state/workbench.ts`
- Modify: `apps/desktop/tests/project-launcher.test.tsx`
- Modify: `apps/desktop/tests/quick-starts-ui.test.tsx`
- Modify: `apps/desktop/tests/empty-context.test.tsx`
- Create: `apps/desktop/tests/new-session-home.test.tsx`

**Interfaces:**
- Consumes: `launcherProjects`, existing project picker/AddProjectMenu, `permissionGuard.cycle`, and Task 5 surface mode.
- Produces:

```ts
interface ProjectLauncherProps {
  projects: readonly ProjectRecord[];
  activeWorkspace: string | null;
  autoMode: boolean;
  surfaceMode: SessionSurfaceMode;
  onPickProject: (project: ProjectRecord) => void;
  onToggleAuto: () => void;
  onOpenProjectPicker: () => void;
  onPickerTrigger?: (trigger: HTMLButtonElement) => void;
  pickerTriggerRef?: React.Ref<HTMLButtonElement>;
  pickerOpen?: boolean;
  pickerDialogId?: string;
}
```

- [ ] **Step 1: Write failing home/launcher tests**

Assert:

```ts
setLocale("en-US");
const html = renderToStaticMarkup(<ProjectLauncher
  projects={[]}
  activeWorkspace="/tmp/active"
  autoMode={false}
  surfaceMode="code"
  onPickProject={() => undefined}
  onToggleAuto={() => undefined}
  onOpenProjectPicker={() => undefined}
/>);

expect(html).toContain("Recent environments");
expect(html).toContain("Next steps");
expect(html.match(/class="launch-card/g)).toHaveLength(2);
expect(html).not.toContain("launch-branch");
expect(html).not.toContain("Add project");
expect(html).toContain("Choose environment");
```

Also assert: maximum three recent projects; active project uses `aria-current`; Choose environment opens the real picker; no standalone Add Project card exists; Auto mode calls the supplied callback; Claude mode omits the Code-only Recent environments card; Import is absent until P4; and `NewSessionHome` contains no greeting, QuickStarts, EmptyContext, recent-session list, or decorative status row.

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/project-launcher.test.tsx tests/new-session-home.test.tsx --config vitest.config.ts`

Expected: FAIL because the current launcher has three cards/branch/Add Project and the home still renders QuickStarts/EmptyContext.

- [ ] **Step 3: Implement the two-card launcher**

Keep `launcherProjects` and its recent-first/top-three behavior. Render Recent environments as the first card with real project rows plus Choose environment. Render Next steps as the second card with the real Auto mode toggle. Remove the branch prop/row and standalone Add Project card. Adding a project remains available inside `AddProjectMenu` launched by Choose environment or the existing system directory picker.

Wire `onToggleAuto` to `permissionGuard.cycle("auto")`; the existing dangerous-permission confirmation remains mandatory. Do not call `setSettings` directly from the card. Keep all picker ARIA (`aria-haspopup`, `aria-expanded`, `aria-controls`) and focus return behavior.

- [ ] **Step 4: Compose the official home and remove old empty-surface IO**

Create `NewSessionHome` with the Cairn mark in the approved brand position and the two cards. Replace the `WorkbenchView` empty branch's greeting/ProjectLauncher/QuickStarts/EmptyContext/recent-session composition with this component. The Composer dock stays in place.

In `empty-surface.ts`, delete QuickStarts/branch/git/package/README IO and caching. Retain only `composerZoneRef`/`prevEmptyRect` measurement and the reduced-motion-aware empty→conversation transition. Remove `emptyData`, `emptyCache`, related types, and WorkbenchView props. Keep `QuickStarts` and its pure builder tests for P2's post-send relocation; do not claim that relocation is complete in P1.

- [ ] **Step 5: Verify project behavior and home regressions**

```bash
pnpm --filter cairn-desktop exec vitest run tests/project-launcher.test.tsx tests/project-launcher-list.test.ts tests/new-session-home.test.tsx tests/quick-starts-ui.test.tsx tests/empty-context.test.tsx tests/workspace-routing.test.ts tests/render-structure.test.tsx --config vitest.config.ts
pnpm --filter cairn-desktop smoke:layout
node --import tsx scripts/typecheck.ts
pnpm renderer-layer-check
wc -l apps/desktop/src/renderer/panes/WorkbenchView.tsx apps/desktop/src/renderer/components/NewSessionHome.tsx apps/desktop/src/renderer/components/ProjectLauncher.tsx
```

Expected: two cards only; no greeting/quick-start/recent-session/branch/Add Project card on the home; project select/add/switch and Auto confirmation still work; WorkbenchView remains below 1,200 lines.

---

### Task 8: Migrate stale judges and smokes to the new product truth

**Files:**
- Modify: `apps/desktop/tests/settings-sections.test.tsx`
- Modify: `apps/desktop/tests/render-structure.test.tsx`
- Modify: `apps/desktop/scripts/layout-smoke.cjs`
- Modify: `apps/desktop/scripts/app-shell-smoke.cjs`
- Modify: `apps/desktop/scripts/inert-hidden-face-smoke.cjs`
- Modify: `apps/desktop/scripts/interaction-smoke.cjs`
- Modify: `apps/desktop/scripts/desktop-design-smoke.cjs` only where header/tool selectors changed
- Modify: `apps/desktop/tests/helpers/app-surface.ts` only to include any newly created renderer source file

**Interfaces:**
- Consumes: Tasks 2–7 components and semantics.
- Produces: one coherent regression surface; no test asserts the retired centered title, six-row rail, branch row, Add Project card, or home QuickStarts.

- [ ] **Step 1: Inventory stale selectors and assertions**

Search the listed files for `TitleBar`, `tb-center`, `tb-lead`, `data-destination="plugins"`, `data-destination="memory"`, `QuickStarts`, `EmptyContext`, `launch-branch`, `action-row`, and old header heights. Record each replacement in the task report. Do not edit frozen fixtures or unrelated judges.

- [ ] **Step 2: Replace source judges with whole-surface semantic judges**

Use `readAppSurface()` for any source-text assertion. Prefer rendered roles/ARIA/state over text position. New assertions must fail if the old structure returns: exactly four rail rows, no centered band, two home cards, no home QuickStarts/EmptyContext, no branch/Add Project card, and no wallpaper layer on the primary shell.

- [ ] **Step 3: Migrate real Electron smoke paths**

In `layout-smoke.cjs`, replace the old QuickStarts/branch/Add Project checks with checks for the two cards, Choose environment, project selection, Auto confirmation, four-row rail, Mode control, and 260px default sidebar. In shell/inert/interaction smokes, query `[data-session-header]`, `[data-surface-mode-control]`, and `[data-new-session-home]`. Preserve focus-return, Esc, outside-click, inert, sidebar-search, rename, and tool-menu checks; only selectors and expected structure change.

- [ ] **Step 4: Run the complete focused regression set**

```bash
pnpm --filter cairn-desktop exec vitest run tests/session-header.test.tsx tests/app-rail.test.tsx tests/surface-mode-control.test.tsx tests/project-launcher.test.tsx tests/new-session-home.test.tsx tests/locale-runtime.test.ts tests/locale-selector.test.tsx tests/settings-sections.test.tsx tests/render-structure.test.tsx tests/sidebar-groups.test.ts tests/sidebar-session-search.test.ts tests/workbench-sidebar.test.tsx tests/destination-workspace.test.tsx tests/workspace-routing.test.ts tests/command-palette.test.tsx --config vitest.config.ts
pnpm --filter cairn-desktop build
pnpm --filter cairn-desktop smoke:layout
pnpm --filter cairn-desktop exec electron scripts/app-shell-smoke.cjs
pnpm --filter cairn-desktop exec electron scripts/inert-hidden-face-smoke.cjs
pnpm --filter cairn-desktop exec electron scripts/interaction-smoke.cjs
node --import tsx scripts/typecheck.ts
pnpm renderer-layer-check
pnpm desktop-boundary-check
git diff --check
```

Expected: every migrated assertion passes for the new behavior; no old selector remains; no unrelated test is deleted to make the run green.

---

### Task 9: Capture P1 evidence, classify diffs, and run the handoff gates

**Files:**
- Create: `apps/desktop/scripts/parity/privacy-mask.cjs`
- Create: `apps/desktop/scripts/parity/parity-p1-smoke.cjs`
- Create: `apps/desktop/outputs/claude-parity-p1-2026-11-25/official/home-geometry-en-light.png`
- Modify: `apps/desktop/package.json`
- Create: `apps/desktop/outputs/claude-parity-p1-2026-11-25/summary.json`
- Create: `apps/desktop/outputs/claude-parity-p1-2026-11-25/diff-classification.json`
- Modify: `STATE.md`

**Interfaces:**
- Consumes: P0 `parity:diff`, Task 1 geometry, and the completed P1 renderer.
- Produces: deterministic candidate captures, semantic/computed-style checks, diff artifacts, explicit classifications, and a one-page machine summary.

- [ ] **Step 1: Add the P1 capture script and package command**

Add `"parity:p1": "pnpm run build && electron scripts/parity/parity-p1-smoke.cjs"` so every evidence run starts from a fresh renderer. Reuse the isolated-profile/`ui-gallery-preload.cjs` pattern from `layout-smoke.cjs`; do not read or mutate product user data. The script must:
1. Use deterministic project/session fixtures and no provider calls.
2. Set locale through the existing settings API, then exercise the visible selector in at least one case.
3. Capture `home` and `sidebar` for zh/en × light/dark at the reference-comparable 1005×732 size.
4. Exercise Code and Claude modes, Hide/Show sidebar, New, Search, Routines, Customize, Choose environment, project selection, Auto confirmation, and header rename.
5. Capture 1440×900, 1100×700, and 880×700 structural checks for overflow, clipped titles, sidebar behavior, and Tab order.
6. Write DOM bounding boxes, computed styles, ARIA/focus checks, PNGs, and structured `checks[]`; exit nonzero on any failed check or renderer console error.

- [ ] **Step 2: Compare against the sealed official references**

Run the P0 CLI for each comparable capture. Example:

```bash
pnpm --filter cairn-desktop parity:p1
pnpm --filter cairn-desktop parity:diff -- \
  outputs/claude-parity-reference-2026-11-24/screenshots/home-en-light.png \
  outputs/claude-parity-p1-2026-11-25/candidate/home-en-light.png \
  outputs/claude-parity-p1-2026-11-25/diff/home-en-light \
  outputs/claude-parity-p1-2026-11-25/masks/native-chrome.json
```

For home-card geometry, also compare the English candidate against Task 1's privacy-safe `official/home-geometry-en-light.png`; do not use P0's whole-card dynamic mask as proof of card parity. The native-chrome mask may cover only OS-drawn traffic-light/window-control regions. Do not mask header title geometry, sidebar seam, card borders, navigation rows, or Composer dock merely to reduce the ratio. Preserve P0's privacy masks and add only documented brand/proprietary-font/dynamic-data masks.

- [ ] **Step 3: Classify every unmasked difference**

Review the actual PNGs and diff regions. `diff-classification.json` must contain one entry per diff with `surface`, `theme`, `language`, `bounds`, `category` (`fixed`, `brand`, `proprietary-asset`, `dynamic-content`, `environment`), `reason`, and `followUp`. P1 shell/sidebar/home layout differences must be fixed; an unexplained layout difference blocks completion. Font anti-aliasing may be classified as `environment` only with the exact font stack and measured reason.

- [ ] **Step 4: Run the handoff verification matrix**

```bash
pnpm --filter cairn-desktop parity:reference
pnpm --filter cairn-desktop parity:p1
pnpm --filter cairn-desktop test
pnpm test:capped
node --import tsx scripts/typecheck.ts
pnpm desktop-boundary-check
pnpm renderer-layer-check
pnpm docs-check
git diff --check
```

Record real counts and the `--maxWorkers=2` concurrency next to the core-suite count. If the full desktop suite still contains the two pre-existing upstream-drift failures, Task 1 must have migrated them honestly; any remaining failure is reported, not relabeled as a baseline pass. Do not run `mutate-verify` or `head-cert-check` as working-tree evidence because P1 is uncommitted; both measure HEAD.

- [ ] **Step 5: Write the evidence summary and current state**

`summary.json` records commit `d99944674d6617f5e90005a0a6ffae26e4f1733b` as the base, `working-tree` coverage, exact commands, counts, failures/skips, capture dimensions/hashes, geometry results, and classification counts. Rewrite the relevant `STATE.md` note with a short pointer to this plan and the P1 evidence directory, keeping the file within its 6,000-byte budget; do not append a new section. Do not append a PROGRESS page until P1 is committed or the owner explicitly requests a ledger entry.

---

## P1 Completion Definition

P1 is complete only when:

1. The renderer defaults to Chinese, persists English, updates `document.lang`, and applies the locale to main and popout surfaces without a reload.
2. The primary shell has one left-aligned 52px session header, no centered TitleBar, no primary wallpaper/glass, and real Terminal/Files tools only in Code mode.
3. The sidebar has Mode + Hide sidebar, then exactly New / Search / Routines / Customize, with all Cairn-only capabilities reachable through the temporary General hub.
4. Claude/Code is a persisted per-session sidecar preference; Claude dispatches read-only tools, Code preserves the selected permission mode, and no session/history/event semantics change.
5. The new-session home has Recent environments + Next steps only, with no greeting, QuickStarts, EmptyContext, branch row, standalone Add Project card, or fake Import row.
6. Project selection/add/switch, Auto confirmation, session rename/search/menus/account/settings, queueing, attachments, permissions, and model/thinking behavior do not regress.
7. P1 captures, computed-style/geometry checks, semantic Electron checks, and classified diffs exist under `apps/desktop/outputs/claude-parity-p1-2026-11-25/`.
8. Desktop tests, core capped tests, root typecheck, boundary, renderer-layer, docs-check, and diff check are green or every exception is explicitly reported as unverified/failed.
9. No commit or push is created without the owner's explicit request.

## Self-Review

- **Spec coverage:** §4.1/§4.2/§4.3 map to Tasks 4–6; §5.1 maps to Task 7; §9 primary-surface material retirement maps to Task 4; §11.3 behavior preservation maps to Tasks 5–8; §12 responsive/accessibility maps to Tasks 6, 8, and 9; §13 evidence maps to Task 9; §14 retirement maps to Tasks 4, 6, and 7.
- **Intentional follow-on work:** Composer/conversation/Context remain P2; native Settings/final Customize remain P3; real CLI Import remains P4; the full all-surface matrix and HEAD certification remain P5.
- **Type consistency:** `SessionSurfaceMode`, `Locale`, `StringCatalog`, `WorkbenchPreferences`, `SessionSurfaceModeState`, `ProjectLauncherProps`, and `CairnCapability` are defined once and consumed under the same names.
- **No fake completion:** P1 does not claim native Settings, CLI import, post-send QuickStarts, full Composer parity, or HEAD certification.
