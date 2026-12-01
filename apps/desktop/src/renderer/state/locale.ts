import { useSyncExternalStore } from "react";
import type { AppSettings } from "../../../../../src/main/ipc-protocol";
import { STR as STR_ZH, type StringCatalog } from "../strings";
import { STR_EN as STR } from "../strings-en-US";

export type Locale = "zh-CN" | "en-US";

const LOCALE_CHANNEL = "cairn.locale.v1";
const listeners = new Set<() => void>();
let locale: Locale = "zh-CN";
let revision = 0;

function isLocale(value: unknown): value is Locale {
  return value === "zh-CN" || value === "en-US";
}

/** 字符串-only 递归覆盖：数组与非字符串叶保持中文基线，不做结构化拼接。 */
function mergeStrings<T>(base: T, overrides: unknown): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return base;
  if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) return base;
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(result, key)) continue;
    const current = result[key];
    result[key] = typeof current === "string"
      ? (typeof value === "string" ? value : current)
      : mergeStrings(current, value);
  }
  return result as T;
}

// 逐组接入英文覆盖；新增 P1 面必须在这里登记，避免目录键悄悄失去运行时消费。
const englishOverrides = {
  crash: STR.crash,
  sessionHeader: STR.sessionHeader,
  contextPane: STR.contextPane,
  changeSummary: STR.changeSummary,
  timeline: STR.timeline,
  filePane: STR.filePane,
  terminalPane: STR.terminalPane,
  browserPane: STR.browserPane,
  browserHome: STR.browserHome,
  changesPane: STR.changesPane,
  changeLabels: STR.changeLabels,
  design: STR.design,
  inspector: STR.inspector,
  surfaceMode: STR.surfaceMode,
  home: STR.home,
  quickStarts: STR.quickStarts,
  capabilityLinks: STR.capabilityLinks,
  tools: STR.tools,
  navigation: STR.navigation,
  work: STR.work,
  goal: STR.goal,
  demoBanner: STR.demoBanner,
  composer: STR.composer,
  modelPicker: STR.modelPicker,
  sidebar: STR.sidebar,
  sessionMenu: STR.sessionMenu,
  sessionProject: STR.sessionProject,
  addProject: STR.addProject,
  projectMenu: STR.projectMenu,
  projectRename: STR.projectRename,
  projectSettings: STR.projectSettings,
  removeProject: STR.removeProject,
  newProject: STR.newProject,
  filter: STR.filter,
  sessionFilter: STR.sessionFilter,
  sessionConfirm: STR.sessionConfirm,
  relativeTime: STR.relativeTime,
  footer: STR.footer,
  common: STR.common,
  team: STR.team,
  permissionMenu: STR.permissionMenu,
  permissionModes: STR.permissionModes,
  gate: STR.gate,
  general: STR.general,
};

const catalogs: Readonly<Record<Locale, StringCatalog>> = {
  "zh-CN": STR_ZH,
  "en-US": mergeStrings(STR_ZH, englishOverrides),
};

let channel: BroadcastChannel | null = null;
let channelConstructor: typeof BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  if (channel === null || channelConstructor !== BroadcastChannel) {
    channel?.close();
    channel = new BroadcastChannel(LOCALE_CHANNEL);
    channelConstructor = BroadcastChannel;
  }
  return channel;
}

function applyLocale(next: Locale): void {
  locale = next;
  revision += 1;
  if (typeof document !== "undefined") document.documentElement.lang = next;
  for (const listener of listeners) listener();
}

export function getLocale(): Locale {
  return locale;
}

export function setLocale(next: Locale): void {
  if (!isLocale(next)) return;
  applyLocale(next);
  // 写盘由 SettingsPanel 负责；这里只同步当前窗口与其它窗口。
  getChannel()?.postMessage({ type: "locale", locale: next });
}

/** 语言偏好先落盘，成功后才切 runtime；失败由调用方保留原界面并显示错误。 */
export async function saveLocalePreference(next: Locale): Promise<AppSettings> {
  const updated = await window.agent.setSettings({ locale: next });
  setLocale(next);
  return updated;
}

export function getStrings(locale?: Locale): StringCatalog {
  return catalogs[locale ?? getLocale()];
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

export function useStrings(): StringCatalog {
  const active = useLocale();
  return getStrings(active);
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function hydrateLocale(): Promise<Locale> {
  const startedAt = revision;
  try {
    const settings = await window.agent.getSettings();
    const next = isLocale(settings.locale) ? settings.locale : "zh-CN";
    if (revision === startedAt) applyLocale(next);
  } catch {
    // 设置读取失败必须结束启动等待，回到中文默认，而不是留下空窗口。
    if (revision === startedAt) applyLocale("zh-CN");
  }
  return getLocale();
}

/** Runtime 的连接点；接收消息走本地路径但不回发，避免窗口间回声环。 */
export function connectLocaleBroadcast(): () => void {
  const current = getChannel();
  if (current === null) return () => undefined;
  const onMessage = (event: MessageEvent<unknown>): void => {
    const data = event.data as { type?: unknown; locale?: unknown } | null;
    if (data?.type === "locale" && isLocale(data.locale)) applyLocale(data.locale);
  };
  current.addEventListener("message", onMessage);
  return () => {
    current.removeEventListener("message", onMessage);
    current.close();
    if (channel === current) {
      channel = null;
      channelConstructor = null;
    }
  };
}

export function formatLocaleDate(value: string | number | Date, locale?: Locale): string {
  return new Intl.DateTimeFormat(locale ?? getLocale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

export function formatLocaleNumber(value: number, locale?: Locale): string {
  return new Intl.NumberFormat(locale ?? getLocale()).format(value);
}
