import "./helpers/dom-host-install";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  formatLocaleDate,
  formatLocaleNumber,
  getLocale,
  getStrings,
  hydrateLocale,
  saveLocalePreference,
  setLocale,
  useLocale,
  useStrings,
} from "../src/renderer/state/locale";
import { DEFAULT_SETTINGS } from "../../../src/main/settings";
import { STR as STR_ZH } from "../src/renderer/strings";
import { STR_EN } from "../src/renderer/strings-en-US";

/** Every key Task 2 promises to later P1 shell/sidebar/home consumers. */
const P1_CORE_KEYS = [
  ["sessionHeader", "newSession"],
  ["sessionHeader", "rename"],
  ["sessionHeader", "renameAria"],
  ["sessionHeader", "terminal"],
  ["sessionHeader", "files"],
  ["sessionHeader", "changes"],
  ["sessionHeader", "tools"],
  ["sessionHeader", "details"],
  ["sessionHeader", "outline"],
  ["surfaceMode", "claude"],
  ["surfaceMode", "code"],
  ["surfaceMode", "claudeDescription"],
  ["surfaceMode", "codeDescription"],
  ["surfaceMode", "hideSidebar"],
  ["surfaceMode", "label"],
  ["surfaceMode", "saveFailed"],
  ["home", "title"],
  ["home", "recentEnvironments"],
  ["home", "nextSteps"],
  ["home", "chooseEnvironment"],
  ["home", "localEnvironment"],
  // 2026-12-06（第二批第 7 项）：autoEnabled / enableAuto / autoModeAria 三个死键已摘
  // （「开启自动模式」按钮在第一批删除），覆盖表同步摘掉。
  ["home", "projectsAria"],
  ["home", "environmentAria"],
  ["home", "addProjectAria"],
  ["sidebar", "newTask"],
  ["sidebar", "search"],
  ["sidebar", "searchPlaceholder"],
  ["sidebar", "rowSearch"],
  ["sidebar", "rowRoutines"],
  ["sidebar", "rowCustomize"],
  ["general", "language"],
  ["general", "languageChinese"],
  ["general", "languageEnglish"],
  ["capabilityLinks", "models"],
  ["capabilityLinks", "permissions"],
  ["capabilityLinks", "shortcuts"],
  ["capabilityLinks", "title"],
  ["capabilityLinks", "p3Note"],
  ["capabilityLinks", "skills"],
  ["capabilityLinks", "plugins"],
  ["capabilityLinks", "memory"],
  ["capabilityLinks", "automation"],
  ["capabilityLinks", "team"],
  ["capabilityLinks", "channels"],
  ["tools", "paneChanges"],
  ["tools", "panePlan"],
  ["tools", "paneTasks"],
  ["tools", "paneFile"],
  ["tools", "paneTerminal"],
  ["tools", "paneBrowser"],
  ["tools", "paneSidechat"],
  ["tools", "panePlugins"],
  ["tools", "paneSession"],
  ["tools", "paneTeam"],
  ["navigation", "sidebar"],
  ["navigation", "inspector"],
  ["navigation", "settings"],
  ["navigation", "close"],
  ["navigation", "railAria"],
  ["navigation", "pageWord"],
  ["navigation", "chat"],
  ["navigation", "plugins"],
  ["navigation", "memory"],
  ["navigation", "automation"],
  ["navigation", "contextAria"],
  ["navigation", "emptyChat"],
  ["navigation", "emptyPlugins"],
  ["navigation", "emptyMemory"],
  ["navigation", "emptyAutomation"],
  ["navigation", "filterAllCapabilities"],
  ["navigation", "filterFavorites"],
  ["navigation", "filterSkills"],
  ["navigation", "filterCommands"],
  ["navigation", "filterAgents"],
  ["navigation", "filterHooks"],
  ["navigation", "filterMcp"],
  ["navigation", "filterLsp"],
  ["navigation", "filterAll"],
  ["navigation", "filterEnabled"],
  ["navigation", "filterPaused"],
  ["navigation", "filterProject"],
  ["navigation", "filterGlobal"],
  ["navigation", "resizeAria"],
  ["navigation", "resizeTitle"],
  ["navigation", "badgeCount"],
  ["tools", "paneSwitchAria"],
  ["tools", "paneOpenAria"],
  ["tools", "paneViewAria"],
  ["tools", "panePopoutAria"],
  ["tools", "paneCloseAria"],
  ["tools", "paneSectionAria"],
  ["tools", "paneNavigationAria"],
  ["tools", "paneAddAria"],
  ["tools", "paneReorderTitle"],
  ["tools", "paneSwitchTitle"],
  ["tools", "panePopoutTitle"],
] as const;

const P1_SIDEBAR_GROUPS = [
  "surfaceMode", "capabilityLinks", "navigation", "sidebar", "sessionMenu", "sessionProject",
  "addProject", "projectMenu", "projectRename", "projectSettings", "removeProject", "newProject",
  "filter", "footer", "common", "permissionModes", "relativeTime", "sessionConfirm", "general",
] as const;

/** Task 6 expands the original P1 promise to every leaf reachable from the sidebar shell. */
const P1_ENGLISH_KEYS = [
  ...P1_CORE_KEYS,
  ...P1_SIDEBAR_GROUPS.flatMap((group) => leafPaths(valueAt(STR_ZH, [group]), [group])),
  ["team", "title"],
  ["team", "loading"],
  ["team", "emptyValue"],
  ["team", "readFailed"],
  ["team", "manageHint"],
] as const;

function valueAt(catalog: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], catalog);
}

function leafPaths(value: unknown, prefix: readonly string[] = []): readonly (readonly string[])[] {
  if (typeof value === "string") return [prefix];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, child]) => leafPaths(child, [...prefix, key]));
}

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  readonly name: string;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage = vi.fn();
  close = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }
}

const originalBroadcastChannel = globalThis.BroadcastChannel;

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  setLocale("zh-CN");
});

afterEach(() => {
  setLocale("zh-CN");
  vi.unstubAllGlobals();
  if (originalBroadcastChannel === undefined) {
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
  } else {
    vi.stubGlobal("BroadcastChannel", originalBroadcastChannel);
    vi.unstubAllGlobals();
  }
});

describe("locale runtime", () => {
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

  it("has a non-empty Chinese and English value for every P1 key", () => {
    expect(P1_ENGLISH_KEYS.length).toBeGreaterThan(429);
    const zh = getStrings("zh-CN");
    const en = getStrings("en-US");
    for (const path of P1_ENGLISH_KEYS) {
      expect(valueAt(zh, path), `zh-CN ${path.join(".")}`).toEqual(expect.any(String));
      expect(valueAt(en, path), `en-US ${path.join(".")}`).toEqual(expect.any(String));
      expect(String(valueAt(en, path)).trim(), `en-US ${path.join(".")}`).not.toBe("");
    }
  });

  it("has an explicit English override for every sidebar catalog leaf", () => {
    for (const group of P1_SIDEBAR_GROUPS) {
      const leaves = leafPaths(valueAt(STR_ZH, [group]), [group]);
      expect(leaves.length, group).toBeGreaterThan(0);
      for (const path of leaves) {
        expect(valueAt(STR_EN, path), `en-US ${path.join(".")}`).toEqual(expect.any(String));
        expect(String(valueAt(STR_EN, path)).trim(), `en-US ${path.join(".")}`).not.toBe("");
      }
    }
  });

  it("validates locale values and updates the document language", () => {
    setLocale("fr-FR" as "en-US");
    expect(getLocale()).toBe("zh-CN");
    setLocale("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("broadcasts local changes without requiring a settings write", () => {
    setLocale("en-US");
    const channel = FakeBroadcastChannel.instances.at(-1);
    expect(channel?.name).toBe("cairn.locale.v1");
    expect(channel?.postMessage).toHaveBeenCalledWith({ type: "locale", locale: "en-US" });
  });

  it("hydrates the persisted locale exactly once", async () => {
    const getSettings = vi.fn(async () => ({ locale: "en-US" }));
    (globalThis.window as unknown as { agent: unknown }).agent = { getSettings };
    expect(await hydrateLocale()).toBe("en-US");
    expect(getSettings).toHaveBeenCalledTimes(1);
    expect(getLocale()).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("falls back to Chinese when settings hydration fails", async () => {
    setLocale("en-US");
    (globalThis.window as unknown as { agent: unknown }).agent = {
      getSettings: vi.fn(async () => { throw new Error("settings unavailable"); }),
    };
    expect(await hydrateLocale()).toBe("zh-CN");
    expect(getStrings().sidebar.newTask).toBe("新任务");
  });

  it("does not let a delayed hydration overwrite a newer local choice", async () => {
    let resolveSettings!: (value: { locale: "en-US" }) => void;
    (globalThis.window as unknown as { agent: unknown }).agent = {
      getSettings: () => new Promise<{ locale: "en-US" }>((resolve) => { resolveSettings = resolve; }),
    };
    const hydrating = hydrateLocale();
    setLocale("en-US");
    resolveSettings({ locale: "zh-CN" as unknown as "en-US" });
    expect(await hydrating).toBe("en-US");
    expect(getLocale()).toBe("en-US");
  });

  it("exposes React snapshots for locale and strings", () => {
    function Probe(): React.JSX.Element {
      return createElement("span", null, `${useLocale()}:${useStrings().home.title}`);
    }
    expect(renderToStaticMarkup(createElement(Probe))).toContain("zh-CN:新任务");
  });

  it("persists exactly the locale patch before updating the runtime", async () => {
    const setSettings = vi.fn(async (patch: Partial<typeof DEFAULT_SETTINGS>) => ({ ...DEFAULT_SETTINGS, ...patch }));
    (globalThis.window as unknown as { agent: unknown }).agent = { setSettings };
    const updated = await saveLocalePreference("en-US");
    expect(setSettings).toHaveBeenCalledTimes(1);
    expect(setSettings).toHaveBeenCalledWith({ locale: "en-US" });
    expect(updated.locale).toBe("en-US");
    expect(getLocale()).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("does not update the runtime when locale persistence fails", async () => {
    const failure = new Error("disk full");
    const setSettings = vi.fn(async () => { throw failure; });
    (globalThis.window as unknown as { agent: unknown }).agent = { setSettings };
    await expect(saveLocalePreference("en-US")).rejects.toBe(failure);
    expect(setSettings).toHaveBeenCalledWith({ locale: "en-US" });
    expect(getLocale()).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it("types string leaves as mutable strings rather than Chinese literals", () => {
    const catalog: import("../src/renderer/strings").StringCatalog = structuredClone(getStrings("zh-CN"));
    catalog.tools.paneTerminal = "Terminal";
    catalog.home.title = "New session";
    expect(catalog.tools.paneTerminal).toBe("Terminal");
    expect(catalog.home.title).toBe("New session");
  });
});
