// 设置页（批 6 换壳 · 总纲阶段 2-3 + 改动清单阶段 6）：
//   壳只留三件事：左导航（settings-nav 是唯一事实源，渲染锚不动）+ 状态管理（settings/status/cap/回执）+
//   工作台四分区接线（AppPageBody；导航元数据已抽到轻量 settings-nav，避免命令面板拉入整页）。
//   正文四段全在 settings-sections.tsx（通用 / 模型与 Provider / 权限与安全 / 关于与更新），
//   公共件走 settings-ui（SettingsPage/SettingsSection/SettingsRow）。
//   「修改即保存」静态行 → 右下「已保存 ✓」短暂指示（清单阶段 6）；
//   字段级保存（无全局保存键，SettingsStore patch 语义）；校验失败行内红字，不静默。
// 纯函数资产（panelPatch / providerStatusLabel / …）随迁 settings-sections，
// 本文件重导出保旧 import 面（settings-panel.test 判卷锚不动）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Search, X } from "lucide-react";
import type { AgentApi, AppSettings, CapabilityReadout, ProviderInfo } from "../../../../../src/main/ipc-protocol";
import type { SettingsLoadIssue, TextSizeSetting, UiSizeSetting } from "../../../../../src/main/settings";
import { SettingsPage, SettingsRow, SettingsSection } from "./settings-ui";
import { ErrorBanner } from "./ui";
import {
  AboutSection,
  AdvancedSection,
  GeneralSection,
  HooksSection,
  McpSection,
  PermissionsSection,
  ProviderSection,
  SettingsIssueBanner,
  ShortcutsSection,
  defaultKeyProvider,
  panelPatch,
} from "./settings-sections";
import { ModalSurface } from "./ModalSurface";
import { menuNavIndex } from "./popover-keys";
import { ConfirmDialog } from "./ConfirmDialog";
import { isCompositionEnter } from "../ime";
import { readOrError } from "../read-result";
import { useWallpaperFailed } from "../state/wallpaper";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { NetworkSection } from "./settings/NetworkSection";
import { MigrationSection } from "./settings/MigrationSection";
import { PersonalizationSection } from "./settings/PersonalizationSection";
import { SubagentsSection } from "./settings/SubagentsSection";
import { TeamSection } from "./settings/TeamSection";
import { ChannelsSection } from "./settings/ChannelsSection";
import { NAV_GROUPS, SECTIONS, filterSectionRows, filterSections, navGroupLabel, sectionById, sectionLabel, type SectionId } from "./settings-nav";
import { destinationForSection } from "../navigation";
import { STR } from "../strings";
import { getLocale, getStrings, saveLocalePreference, useLocale } from "../state/locale";
import "./settings-refinement.css";

export { SECTIONS, type SectionId };

// 纯函数资产重导出（原在壳内定义；判卷 import 面不动）。
export {
  PANEL_PATCH_KEYS,
  panelPatch,
  PANEL_PROVIDER_KINDS,
  providerNeedsKey,
  defaultKeyProvider,
  providerStatusLabel,
  searchCapabilityLabel,
  SEARCH_CONFIG_HINT,
} from "./settings-sections";

/** 三档模板：内容少的分区（Hooks/Migration/Skills/Worktrees）给紧凑双列；表格式分区保留宽列；
    其余单组分区回标准内容列。模板只改版式，不新增数据、不改分区归属。 */
const SETTINGS_DENSITY: Readonly<Record<SectionId, "single" | "table" | "compact">> = {
  general: "single",
  personalization: "single",
  subagents: "compact",
  team: "single",
  channels: "single",
  mcp: "table",
  hooks: "compact",
  network: "single",
  usage: "table",
  evolve: "table",
  permissions: "single",
  advanced: "single",
  shortcuts: "table",
  provider: "table",
  migration: "compact",
  about: "single",
  plugins: "table",
  automation: "table",
  memory: "table",
  skills: "compact",
  worktrees: "compact",
};

/* ── 更新区（P1 修复 · 2026-10-22）：「发现新版本」不能是一句死胡同 ────────────────
   实测缺陷：旧实现只把检查结果的 version 拼成「发现新版本 X」⇒ manifest 里的下载页
   URL 与更新说明被静默丢掉；渲染层对 openExternal 零调用点 ⇒ 用户看到"有新版"却无处可去。
   现在：available 态带出版本 + 更新说明 + 一个可点动作，动作**只**走主进程通道
   agent.openExternal（http(s) 白名单在主进程，manifest 注入协议进不来）。 */

/** 主进程检查结果（从 AgentApi 派生——渲染层不直接引 updater 模块）。 */
type UpdateCheckResult = Awaited<ReturnType<AgentApi["checkUpdate"]>>;

/** 顶部横幅的错误。**分成两层**：summary 给人看，detail 给查问题看。
 *  以前是一个拼好的字符串（`前缀 + r.error`），导致：
 *    · 只想显示人话时拿不到（原文焊在后面）
 *    · 想按页面隐藏时也做不到（同一个 state 被所有页面共用）
 *  所以拆开。`scope` 是“这个错只属于哪页”，未设 = 全局。
 *  注：这不是新功能，只是把已有的错误信息按展示需要分层。 */
type PanelError = {
  summary: string;
  detail?: string;
  scope?: "provider" | "general" | "capability";
  onRetry?: () => void;
  action?: { label: string; run: () => void };
};

/** 更新区读数。available 变体必须带 url/notes：丢掉它们＝把"有新版"变成死胡同。 */
export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "unconfigured" }
  | { kind: "error"; message: string }
  | { kind: "up-to-date" }
  | { kind: "available"; version: string; url: string; notes?: string; openError: string | null };

/** 检查结果 → 读数（url/notes 原样带出，不在这一步丢）。 */
export function updateStateOf(r: UpdateCheckResult): UpdateState {
  if (r.state === "available") return { kind: "available", version: r.version, url: r.url, notes: r.notes, openError: null };
  if (r.state === "error") return { kind: "error", message: r.message };
  if (r.state === "unconfigured") return { kind: "unconfigured" };
  return { kind: "up-to-date" };
}

/** 「检查更新」→ 读数（网络失败也是显式态，绝不静默）。 */
export async function checkUpdateState(): Promise<UpdateState> {
  try {
    return updateStateOf(await window.agent.checkUpdate());
  } catch (err) {
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/** 主进程拒绝打开时把原因并进读数（错误面要看得见，不能吞）。 */
export function withOpenError(state: UpdateState, message: string): UpdateState {
  return state.kind === "available" ? { ...state, openError: message } : state;
}

/** 打开下载页：只走主进程通道 agent.openExternal（http(s) 白名单在主进程）。
 *  外链不经渲染层——渲染层不自己开浏览器、也不改地址栏。 */
export async function openUpdateUrl(url: string, onError: (message: string) => void): Promise<void> {
  let message: string | null = null;
  try {
    const r = await window.agent.openExternal(url);
    if (!r.ok) message = r.error ?? STR.settingsPanel.openPageFail;
  } catch (err) {
    message = STR.settingsPanel.openPageFailPrefix + (err instanceof Error ? err.message : String(err));
  }
  if (message !== null) onError(message);
}

/** 「发现新版本」卡：版本 + 更新说明 + 一个可点动作（打开下载页）。 */
export function UpdateOffer(props: {
  version: string;
  url: string;
  notes?: string;
  /** 主进程拒绝时的错误文案；null = 无。 */
  error: string | null;
  /** 打开失败回调（面板接自己的读数）。 */
  onError: (message: string) => void;
}): React.JSX.Element {
  return (
    <SettingsSection title={STR.settingsPanel.newVersionTitle}>
      <SettingsRow label={STR.settingsPanel.foundNewVersion.replace("{v}", props.version)} desc={props.notes}>
        <button type="button" className="mini-btn" title={props.url} onClick={() => openUpdateUrl(props.url, props.onError)}>
          {STR.settingsPanel.openDownloadPage}
        </button>
      </SettingsRow>
      {props.error !== null && <div className="sp-note err" role="alert">{props.error}</div>}
    </SettingsSection>
  );
}

/** 分区 id → 错误 scope。**为什么需要映射而不是把 scope 存成 section id**：
 *  一个错误可能属于多页（密钥状态在「模型与 Provider」和「用量统计」都要看），
 *  而 section 是单一值。scope 表达的是「哪一类信息」，比 section 稳定。 */
function currentScope(section: string): PanelError["scope"] {
  if (section === "provider") return "provider";
  if (section === "capabilities" || section === "subagents") return "capability";
  return "general";
}

/** 这条错误该不该出现在这一页（2026-12-03 业主第 2 条）。
 *  抽成纯函数是为了能被判卷直接钉住：`scope` 未设的错误是全局的（读盘失败等），
 *  设了 scope 的就只属于那一类页面——供应商列表读取失败**只许出现在「模型与 Provider」**。
 *  同一条判据此前内联在 JSX 里，只有源码哨兵能看，测不到行为。 */
export function errorVisibleOn(errorScope: PanelError["scope"], section: string): boolean {
  return errorScope === undefined || errorScope === currentScope(section);
}

export function SettingsPanel(props: {
  onClose: () => void;
  initialSection?: SectionId;
  onSettingsSaved?: () => void;
}): React.JSX.Element {
  // 语言选择跟随共享 runtime：跨窗广播直接更新已打开面板，不另起状态、不触发设置读写。
  const activeLocale = useLocale();
  // 壁纸降级态（设计规格 §7）：媒体读不出时壁纸行点名「文件不可用」。订阅与壁纸视图同一份。
  const wallpaperUnavailable = useWallpaperFailed();
  const [section, setSection] = useState<SectionId>(() =>
    props.initialSection !== undefined && destinationForSection(props.initialSection) === null
      ? props.initialSection
      : "general",
  );
  const previousSection = useRef(section);
  const [settings, setS] = useState<AppSettings | null>(null);
  const lastRequestedSection = useRef(props.initialSection);
  const pendingSectionFocus = useRef<SectionId | null>(null);
  // An already-open panel must follow capability navigation from General. The
  // initial section is a request, not a second source of truth for local tabs.
  useEffect(() => {
    const requested = props.initialSection;
    if (lastRequestedSection.current === requested) return;
    lastRequestedSection.current = requested;
    if (requested !== undefined && destinationForSection(requested) === null) {
      pendingSectionFocus.current = requested;
      setSection(requested);
    }
  }, [props.initialSection]);
  const [instructionsDraft, setInstructionsDraft] = useState<string | null>(null);
  const [instructionsSaving, setInstructionsSaving] = useState(false);
  const [confirmDiscardInstructions, setConfirmDiscardInstructions] = useState(false);
  const [status, setStatus] = useState<{ available: boolean; stored: string[]; envActive: boolean }>({ available: true, stored: [], envActive: false });
  const [about, setAbout] = useState<{ version: string; build?: import("../../../../../src/main/build-info").BuildInfo } | null>(null);
  const [license, setLicense] = useState<import("../../../../../src/main/license").LicenseState | null>(null);
  // v26：设置文件首读失败（坏 JSON / 读不了）。null = 没有文件或读得动，不摆横幅。
  const [settingsIssue, setSettingsIssue] = useState<SettingsLoadIssue | null>(null);
  /** 「重新读取」进行中：按钮禁用（重读是串行进写队列的，连点没有第二份收益）。 */
  const [reloadingSettings, setReloadingSettings] = useState(false);
  // 能力在场性读数（搜索端点配没配）。null = 还没问到 / 问失败——那一格显示「读不到」，
  // 不显示「已配」：把读不到当成配好，正是这个面板要修的那类假象。
  const [cap, setCap] = useState<CapabilityReadout | null>(null);
  const [capError, setCapError] = useState<string | null>(null);
  // 供应商清单（内置 + 已装自定义）与全量模型——供应商管理列表的数据面（参照 Codex 供应商页）。
  const [pvInfo, setPvInfo] = useState<ProviderInfo | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: "idle" });
  const [keyProvider, setKeyProvider] = useState(defaultKeyProvider);
  // 「检查连接」的三态回执：保存成功 ≠ 服务可用，两件事分开显示（主进程只 GET 模型清单，不耗额度）。
  const [checkMsg, setCheckMsg] = useState<{ tone: "wait" | "ok" | "err"; text: string; hint?: string } | null>(null);
  // 右下保存状态指示（替换原「修改即保存」静态行）：短暂显示后淡出，不占版式。
  const [flash, setFlash] = useState<string | null>(null);
  const [flashClosing, setFlashClosing] = useState(false);
  const flashTimer = useRef<number | null>(null);
  const flashCloseTimer = useRef<number | null>(null);
  // 顶部错误横幅：**结构化**而非拼好的字符串（2026-12-02 业主第 1 条）。
  // 理由：拼字符串时「人话」和「技术原文」焊死在一起，既不能只显示人话，
  // 也不能把原文收进详情；还不能按页面决定显不显示。
  //   summary  —— 一句人话（如「供应商列表读取失败」）
  //   detail   —— 原始错误（默认收起）
  //   scope    —— 只在哪个页面显示；undefined = 全局
  //   onRetry  —— 「重试」按钮要重跑什么
  //   action   —— 可选的跳转入口（如「去选择供应商」）
  const [error, setError] = useState<PanelError | null>(null);
  /** 报错统一入口。**前缀只在这里拼一次**：以前 20 多处各写 `前缀 + r.error`，
   *  想改展示方式要改 20 处，且人话与原文永远粘在一起。
   *  @param summary 一句人话（会显示）
   *  @param detail  技术原文（默认收起）
   *  @param scope   只在哪个页面显示；不传 = 全局
   *  @param onRetry 重试按钮要重跑的函数 */
  const fail = (
    summary: string,
    detail?: unknown,
    opts?: { scope?: PanelError["scope"]; onRetry?: () => void; action?: PanelError["action"] },
  ): void => {
    const raw = detail instanceof Error ? detail.message : detail === undefined || detail === null ? "" : String(detail);
    setError({ summary, detail: raw === "" ? undefined : raw, scope: opts?.scope, onRetry: opts?.onRetry, action: opts?.action });
  };
  const [busy, setBusy] = useState(false);
  // key 明文零进 React state：输入框非受控，用 ref 取值（与旧实现同一条纪律）。
  const keyInput = useRef<HTMLInputElement | null>(null);
  // 字号档（2026-10-18）：与 App 的 live state 同源，但设置页自己持一份初值，
  // 保存后立刻回灌（不等 App 的 getSettings 回流）——点下去就要看见变化。
  const [textSize, setTextSize] = useState<TextSizeSetting>("md");
  const [uiSize, setUiSize] = useState<UiSizeSetting>("2");
  // 分区搜索（2026-10-18）：收窄左栏九个分区；Esc 两级（有字先清空，空着才失焦）。
  const [navQuery, setNavQuery] = useState("");
  const navSearchRef = useRef<HTMLInputElement | null>(null);
  const navSectionsRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const visibleSections = useMemo(() => filterSections(navQuery), [navQuery, activeLocale]);
  // 行级命中（2026-11-17）：分区搜索打到「行」这一级——命中显示「分区 › 行」，点击跳分区。
  const rowHits = useMemo(() => filterSectionRows(navQuery), [navQuery, activeLocale]);
  // 2026-11-17（批6·审计第 12 条）：切分区 / 清空搜索后，把导航选中项拉回可视区（block:nearest 瞬时，
  // 无动画——reduce-motion 下也不产生 JS 平滑滚动；scroll-behavior 判卷钉的是 App 的两处 smooth 面，与此无关）。
  useEffect(() => {
    navSectionsRef.current?.querySelector<HTMLElement>(".sp-nav-item.on")?.scrollIntoView?.({ block: "nearest" });
  }, [section, navQuery]);
  useEffect(() => {
    if (previousSection.current === section) return;
    previousSection.current = section;
    navSectionsRef.current?.querySelector<HTMLElement>(".sp-nav-item.on")?.focus({ preventScroll: true });
  }, [section]);
  // 第 1167 页：导航分区一次分好；设置页局部状态变化不重跑 filter。
  // 2026-12-01 规范 §6：左侧导航分**四组**（基础 / 模型与工具 / Agent 与协作 / 安全与高级）。
  // 分组与组内顺序的唯一事实源是 settings-nav 的 NAV_GROUPS；这里只按可见性过滤。
  const navGroups = useMemo(() => NAV_GROUPS.map((group) => ({
    group: group.id,
    ids: group.sections.filter((id) => visibleSections.includes(id)),
  })), [visibleSections]);

  useLayoutEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.scrollTop = 0;
  }, [section]);

  // Capability links unmount when General is replaced. Move focus only for an
  // already-mounted panel's external section request; initial modal activation
  // remains owned by ModalSurface.
  useLayoutEffect(() => {
    const requested = pendingSectionFocus.current;
    if (requested === null) return;
    pendingSectionFocus.current = null;
    const navItem = navSectionsRef.current?.querySelector<HTMLElement>(`[data-settings-section="${requested}"]`);
    const heading = bodyRef.current?.querySelector<HTMLElement>("h1");
    const target = navItem ?? heading;
    if (target === null || target === undefined) return;
    if (navItem === null || navItem === undefined) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }, [section]);

  const handleSettingsEscape = (event: KeyboardEvent) => {
    if (isCompositionEnter(event, null)) { event.preventDefault(); return; }
    if (document.activeElement !== navSearchRef.current) return;
    event.preventDefault();
    if (navQuery !== "") setNavQuery("");
    else navSearchRef.current?.blur();
  };

  const pulse = (msg: string) => {
    setFlash(msg);
    setFlashClosing(false);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    // 退场拍（2026-11-17）：2.2s 后先落 data-closing 播 150ms 淡出再卸载——此前瞬间消失，
    // 与弹层退场（ModalSurface data-closing）不对称。
    flashTimer.current = window.setTimeout(() => {
      setFlashClosing(true);
      if (flashCloseTimer.current !== null) window.clearTimeout(flashCloseTimer.current);
      flashCloseTimer.current = window.setTimeout(() => setFlash(null), 150);
    }, 2200);
  };

  useEffect(() => () => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    if (flashCloseTimer.current !== null) window.clearTimeout(flashCloseTimer.current);
  }, []);

  const refresh = () => {
    void window.agent.getSettings().then((s) => {
      // locale 的唯一活动源是共享 runtime；迟到的设置读不能覆盖更新的本地/跨窗选择。
      setS({ ...s, locale: getLocale() });
      setTextSize(s.textSize);
      setUiSize(s.uiSize);
    }).catch((err: unknown) => {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    });
    void readOrError(() => window.agent.providerKeyStatus()).then((r) => {
      if (r.ok) setStatus({ available: r.value.available, stored: r.value.stored, envActive: r.value.envActive });
      else fail(STR.settingsPanel.keyStatusReadFailedPrefix.replace(/[：:]$/, ""), r.error, { scope: "provider", onRetry: refresh });
    });
    void readOrError(() => window.agent.getProviderInfo()).then((r) => {
      if (r.ok) setPvInfo(r.value);
      else fail(STR.settingsPanel.providerInfoReadFailedPrefix.replace(/[：:]$/, ""), r.error, { scope: "provider", onRetry: refresh });
    });
  };

  /** getState 面（关于/许可证/设置首读问题）——横幅上的「重新检查」也走这一条。 */
  const loadState = () => {
    void readOrError(() => window.agent.getState()).then((r) => {
      if (!r.ok) {
        fail(STR.settingsPanel.stateReadFailedPrefix.replace(/[：:]$/, ""), r.error, { onRetry: loadState });
        return;
      }
      const s = r.value;
      setAbout(s.about ?? null);
      setLicense(s.license ?? null);
      setSettingsIssue(s.settingsIssue ?? null);
    });
  };
  const refreshCapabilities = () => {
    void readOrError(() => window.agent.capabilities()).then((r) => {
      if (r.ok) { setCap(r.value); setCapError(null); }
      else {
        setCap(null);
        setCapError(r.error);
        fail(STR.settingsPanel.capabilitiesReadFailedPrefix.replace(/[：:]$/, ""), r.error, { scope: "capability", onRetry: refreshCapabilities });
      }
    });
  };

  useEffect(() => {
    refresh();
    loadState();
    refreshCapabilities();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 关闭设置前先提交正在编辑的输入（v33 真机实测：数字框未失焦时按 Esc，值会随卸载丢掉）。
   *  blur() 同步触发 React onBlur（失焦即存），再调 props.onClose 卸载面板。
   *  返回按钮/遮罩/键盘三条关闭路径都走这里。 */
  const finishClose = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".sp-page") !== null) active.blur();
    props.onClose();
  };
  const closeSettings = () => {
    if (instructionsSaving) { pulse(STR.settingsPanel.savingInstructionsWait); return; }
    if (instructionsDraft !== null && instructionsDraft !== (settings?.customInstructions ?? "")) {
      setConfirmDiscardInstructions(true);
      return;
    }
    finishClose();
  };

  /** 「重新读取」：真重读盘（主进程 SettingsStore.reload）——修好文件后不重启即可恢复。
   *  重读成功后把盘上值回灌面板与 App 的 live state（主题/档位/字号…），并清掉横幅。 */
  const reloadFromDisk = async () => {
    setError(null);
    setReloadingSettings(true);
    try {
      const r = await window.agent.reloadSettings();
      if (!r.ok) { fail(STR.settingsPanel.reloadFailedPrefix.replace(/[：:]$/, ""), r.error ?? STR.settingsPanel.unknownError, { onRetry: reloadFromDisk }); return; }
      refresh();
      loadState();
      props.onSettingsSaved?.();
      pulse(STR.settingsPanel.reloaded);
    } catch (err) {
      fail(STR.settingsPanel.reloadFailedPrefix.replace(/[：:]$/, ""), err, { onRetry: reloadFromDisk });
    } finally {
      setReloadingSettings(false);
    }
  };

  const save = async (patch: Record<string, unknown>) => {
    setError(null);
    try {
      const next = await window.agent.setSettings(panelPatch(patch));
      setS(next);
      pulse(STR.settingsPanel.savedCheck);
      props.onSettingsSaved?.();
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  const saveInstructions = async (value: string): Promise<void> => {
    setInstructionsSaving(true);
    setError(null);
    try {
      setS(await window.agent.setSettings({ customInstructions: value }));
      setInstructionsDraft(null);
      pulse(STR.settingsPanel.savedNextRun);
      props.onSettingsSaved?.();
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    } finally {
      setInstructionsSaving(false);
    }
  };

  /** 语言是即时偏好：直写主进程、回灌本面板，再切换共享 runtime；panelPatch 白名单不动。 */
  const saveLocale = async (next: AppSettings["locale"]): Promise<void> => {
    setError(null);
    try {
      const updated = await saveLocalePreference(next);
      setS(updated);
      pulse(getStrings().settingsPanel.savedCheck);
      props.onSettingsSaved?.();
    } catch (err) {
      fail(getStrings().settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  /** Ctrl+Tab 会话循环（§3.6/§7.3.3）：不走 panelPatch（那份白名单与其判卷口径保持原样），单键直调同一条通道。 */
  const saveCtrlTab = (next: boolean) => {
    setError(null);
    void window.agent.setSettings({ ctrlTabCycle: next }).then((updated) => {
      setS(updated);
      pulse(STR.settingsPanel.savedCheck);
      props.onSettingsSaved?.();
    }, (err: unknown) => {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    });
  };

  /** 单键直写（2026-10-18 高级段用）：与 saveCtrlTab 同一条路——不进 panelPatch 白名单。
   *  为什么不开白名单：那份白名单被判卷钉成六键，且它存在的理由（locale 曾被静默丢成 {}）
   *  仍然成立；把新键塞进去等于改判据来迁就实现。单键直调是仓里已有的正解。
   *  校验在调用方（AdvancedSection 的 parseBudgetField）——后端对非法值静默回退默认，
   *  界面必须先拦住并说清，否则「已保存」与实际存的值不符。 */
  const saveSettingKey = async (key: string, value: boolean | number | string): Promise<void> => {
    setError(null);
    try {
      const next = await window.agent.setSettings({ [key]: value });
      setS(next);
      pulse(STR.settingsPanel.savedCheck);
      props.onSettingsSaved?.();
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  /** 选壁纸（2026-11-14 · 设计规格 §3.3）：主进程弹窗选文件，返回 kind + 绝对路径；
   *  path 只落 settings.json，媒体经 cairn-wallpaper:// 取（渲染层不碰文件系统）。 */
  // P1：路径仍持久化给 P3；主壳不刷新壁纸层。
  const applyWallpaperPath = async (path: string): Promise<void> => {
    setError(null);
    try {
      const r = await window.agent.wallpaperApplyPath(path);
      if (r.ok !== true) { fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), r.error); return; }
      if (r.path === undefined || r.kind === undefined || settings === null) return;
      const next = await window.agent.setSettings({
        wallpaper: { ...settings.wallpaper, kind: r.kind, path: r.path, revision: settings.wallpaper.revision + 1 },
      });
      setS(next);
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  const pickWallpaper = async (): Promise<void> => {
    setError(null);
    try {
      const r = await window.agent.wallpaperPick();
      // 用户自己取消 = 不是错误（canceled 是显式形状，不拿错误文案做判断）。
      if (r.canceled === true) return;
      if (!r.ok) {
        fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), r.error);
        return;
      }
      if (r.path === undefined || r.kind === undefined || settings === null) return;
      const next = await window.agent.setSettings({
        wallpaper: {
          ...settings.wallpaper,
          kind: r.kind,
          path: r.path,
          revision: settings.wallpaper.revision + 1,
        },
      });
      setS(next);
      pulse(STR.settingsPanel.savedCheck);
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  /** 改壁纸的一个字段（滑杆）：走单键直调，不进 panelPatch 白名单。
   *  revision **只在 path 变了时自增**——滑杆每动一下都自增会让 URL 变、媒体重载、视频闪断。
   *  壁纸与系统 vibrancy 同开时 vibrancy 被完全遮住 ⇒ 一起关掉（规格 §5.5）。 */
  const saveWallpaper = async (patch: Partial<AppSettings["wallpaper"]>): Promise<void> => {
    setError(null);
    if (settings === null) return;
    try {
      const turningOn = (patch.kind ?? settings.wallpaper.kind) !== "none";
      const next = await window.agent.setSettings({
        wallpaper: {
          ...settings.wallpaper,
          ...patch,
          revision: patch.path !== undefined ? settings.wallpaper.revision + 1 : settings.wallpaper.revision,
        },
        ...(turningOn && settings.windowVibrancy === true ? { windowVibrancy: false } : {}),
      });
      setS(next);
      pulse(STR.settingsPanel.savedCheck);
    } catch (err) {
      fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  const saveKey = async () => {
    setError(null);
    setBusy(true);
    try {
      const value = keyInput.current?.value ?? "";
      if (value.trim() === "") { fail(STR.settingsPanel.keyEmpty); return; }
      const r = await window.agent.providerKeySet(keyProvider, value);
      if (!r.ok) { fail(STR.settingsPanel.keySaveFailedPrefix.replace(/[：:]$/, ""), r.error ?? STR.settingsPanel.unknownError); return; }
      if (keyInput.current) keyInput.current.value = "";
      const st = await window.agent.providerKeyStatus();
      setStatus({ available: st.available, stored: st.stored, envActive: st.envActive });
      pulse(STR.settingsPanel.keyStored.replace("{p}", keyProvider));
      props.onSettingsSaved?.();
    } catch (err) {
      fail(STR.settingsPanel.keySaveFailedPrefix.replace(/[：:]$/, ""), err);
    } finally {
      setBusy(false);
    }
  };

  const deleteKey = async (provider: string) => {
    setError(null);
    try {
      const r = await window.agent.providerKeyDelete(provider);
      if (!r.ok) { fail(STR.settingsPanel.keyDeleteFailedPrefix.replace(/[：:]$/, ""), r.error ?? STR.settingsPanel.unknownError); return; }
      const st = await window.agent.providerKeyStatus();
      setStatus({ available: st.available, stored: st.stored, envActive: st.envActive });
      pulse(STR.settingsPanel.keyDeleted.replace("{p}", provider));
      props.onSettingsSaved?.();
    } catch (err) {
      fail(STR.settingsPanel.keyDeleteFailedPrefix.replace(/[：:]$/, ""), err);
    }
  };

  const runCheck = () => {
    setCheckMsg({ tone: "wait", text: STR.settingsPanel.checkingConnection.replace("{p}", keyProvider) });
    void window.agent.providerCheck(keyProvider).then((r) => {
      if (r.ok) {
        const sample = r.sample.length > 0 ? STR.settingsPanel.sampleSuffix.replace("{s}", r.sample.join("、")) : "";
        setCheckMsg({ tone: "ok", text: STR.settingsPanel.checkOkPrefix + String(r.modelCount) + STR.settingsPanel.checkOkSuffix + sample });
      } else {
        setCheckMsg({ tone: "err", text: STR.settingsPanel.checkFailPrefix + r.message, hint: r.hint });
      }
    }).catch((err: unknown) => {
      setCheckMsg({ tone: "err", text: STR.settingsPanel.checkFailPrefix + (err instanceof Error ? err.message : String(err)) });
    });
  };

  const checkUpdate = () => {
    setUpdate({ kind: "checking" });
    void checkUpdateState().then(setUpdate);
  };

  /** 打开下载页被主进程拒绝：原因并进读数（错误面要看得见，不能吞）。 */
  const onUpdateOpenError = (message: string) => {
    setUpdate((prev) => withOpenError(prev, message));
  };

  // 「更新」行的文案（读数的唯一出口；措辞与旧实现逐字不变）。
  const updateMsg =
    update.kind === "idle" ? null
    : update.kind === "checking" ? STR.settingsPanel.checking
    : update.kind === "unconfigured" ? STR.settingsPanel.updateUnconfigured
    : update.kind === "error" ? STR.settingsPanel.checkFailedPrefix + update.message
    : update.kind === "up-to-date" ? STR.settingsPanel.upToDate
    : STR.settingsPanel.foundNewVersion.replace("{v}", update.version);

  return (
    <ModalSurface className="sp-page" label={STR.settingsPanel.label} onClose={closeSettings} initialFocusRef={navSearchRef} onEscapeKeyDown={handleSettingsEscape}>
      <div className="sp-shell">
        <nav className="sp-nav" aria-label={STR.settingsPanel.navAria}>
          <div className="sp-nav-head">
            {/* 「设置」已由工具栏中央显示；导航列不再重复同一个父级词。
                返回仍在 ModalSurface 内部（工具栏被 isolateOutside 标成 inert，点不到）。 */}
            <button className="sp-back" onClick={closeSettings} aria-label={STR.settingsPanel.closeAria}>
              <ChevronLeft size={13} aria-hidden="true" />
              <span>{STR.settingsPanel.back}</span>
            </button>
          </div>
          {/* 返回必须在 ModalSurface 内部（2026-10-21 评审抓到的 Critical）：settings 打开时
              isolateOutside 会把 session-header/shell 标成 inert，鼠标点不到工具栏上的返回。
              这里用面板内按钮；工具栏只负责 chrome（设置时不摆侧栏开关）。 */}
          {/* 分区搜索（2026-10-18 补）：此前九个分区只能靠肉眼扫——⌘K 是「跳到某分区」的导航，
              不是「在设置里找东西」。现在导航列顶部一行搜索，边打边收窄。
              口径诚实：匹配的是**分区名与同义词**（SECTION_KEYWORDS），不是每个开关的标签——
              不把「全文搜索」说成有的样子。 */}
          <div className="sp-nav-search">
            <Search size={12} aria-hidden="true" />
            <input
              ref={navSearchRef}
              className="sp-nav-search-input"
              type="text"
              value={navQuery}
              placeholder={STR.settingsPanel.searchPlaceholder}
              aria-label={STR.settingsPanel.searchAria}
              onChange={(e) => setNavQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isCompositionEnter(e, null)) return;
                if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
                  const index = e.key === "ArrowUp" ? visibleSections.length - 1 : 0;
                  const next = visibleSections[index];
                  if (next !== undefined) {
                    e.preventDefault();
                    setSection(next);
                    navSectionsRef.current?.querySelectorAll<HTMLButtonElement>(".sp-nav-item")[index]?.focus();
                  }
                }
              }}
            />
            {navQuery.trim() !== "" && (
              <button className="sp-nav-search-x" aria-label={STR.settingsPanel.clearSearch} title={STR.settingsPanel.clearSearch} onClick={() => { setNavQuery(""); navSearchRef.current?.focus(); }}>
                <X size={11} />
              </button>
            )}
          </div>
          <div className="sp-nav-sections" ref={navSectionsRef} onKeyDown={(event) => {
            if (isCompositionEnter(event, null)) return;
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".sp-nav-item")];
            const next = menuNavIndex(event.key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
            if (next === null) return;
            event.preventDefault();
            items[next]?.focus();
          }}>
          {navGroups.map(({ group, ids: groupIds }) => {
            // 三组各一枚分组标签（纯标记，不可点），词表在 settings-nav 的导航元数据单源里
            // （SettingsPanel 在「重做面不写裸中文」收编名单，文案不能在这里写字面量）。
            // 判卷钉「工作台」在导航里恰好出现一次、位置在快捷键与技能中心之间——词面保持不变。
            return (
              <div className="sp-nav-group" data-group={group} key={group}>
                <div className="sp-nav-label" aria-hidden="true">{navGroupLabel(group)}</div>
                {groupIds.map((id) => {
                  const s = sectionById(id);
                  if (s === undefined) return null;
                  return (
                    <button
                      key={s.id}
                      className={"sp-nav-item" + (section === s.id ? " on" : "")}
                      aria-current={section === s.id ? "page" : undefined}
                      onClick={() => setSection(s.id)}
                    >
                      <span className="sp-ni-ico" aria-hidden="true">{s.icon}</span>
                      {sectionLabel(s.id)}
                    </button>
                  );
                })}
              </div>
            );
          })}
          {/* 行级命中（搜索时出现）：「分区 › 行」按钮跳对应分区；上限 6 条防长列表顶翻导航列。 */}
          {navQuery.trim() !== "" && rowHits.length > 0 && (
            <div className="sp-nav-rows">
              <div className="sp-nav-label" aria-hidden="true">行级命中</div>
              {rowHits.slice(0, 6).map((r) => (
                <button
                  key={`${r.section}-${r.label}`}
                  type="button"
                  className={"sp-nav-rowhit" + (section === r.section ? " on" : "")}
                  onClick={() => { setSection(r.section); }}
                >
                  {`${sectionLabel(r.section)} › ${r.label}`}
                </button>
              ))}
            </div>
          )}
          {/* 搜索无命中：说清「没有匹配的分区」，别留一个空导航列让人以为设置坏了。
              行级有命中时不再说「没有匹配」——分区名没中但行中了不算搜不到。 */}
          {visibleSections.length === 0 && rowHits.length === 0 && (
            <div className="sp-nav-empty">没有匹配「{navQuery.trim()}」的分区</div>
          )}
          </div>
        </nav>
        <div className="sp-body" ref={bodyRef} data-density={SETTINGS_DENSITY[section]}>
          {navQuery.trim() !== "" && visibleSections.length > 0 && (
            <div className="sp-search-hint" role="status">
              {STR.design.settingsSearchHint.replace("{query}", navQuery.trim())}
            </div>
          )}
          {/* 顶部错误横幅（2026-12-02 业主第 1 条）：
              ① 只在**属于这个页**的错误上显示（scope 未设 = 全局，如读盘失败）；
              ② 默认只给人话 + 「重试」+「查看详情」，技术原文收在详情里；
              ③ 宽度/对齐与内容区一致（`.sp-note` 本来就在内容列里）。 */}
          {error !== null && errorVisibleOn(error.scope, section) && (
            <ErrorBanner
              summary={error.summary}
              {...(error.detail === undefined ? {} : { detail: error.detail })}
              {...(error.onRetry === undefined ? {} : { onRetry: error.onRetry })}
              {...(error.action === undefined ? {} : { action: error.action })}
            />
          )}
          <SettingsIssueBanner issue={settingsIssue} onReload={() => { void reloadFromDisk(); }} reloading={reloadingSettings} />
          {settings === null && !["about", "network", "migration", "team"].includes(section) && <div className="sp-note">正在载入设置…</div>}

          {/* 分区各自成界：一个分区渲染炸了不许把整窗打回启动占位。
              key={section}：切分区即重挂，换到好分区自动恢复，不需要先点重试。 */}
          <RenderErrorBoundary key={section} variant="inline">
          {section === "general" && settings !== null && (
            // 页面壳归 GeneralSection：它在同一页里还要切出「壁纸」二级页（标题 + 面包屑），
            // 外面再包一层一级页壳就会长出两个标题（2026-12-03 业主 F 条）。
            <>
              <GeneralSection
                settings={{ ...settings, locale: activeLocale }}
                textSize={textSize}
                uiSize={uiSize}
                onSave={(patch) => { void save(patch); }}
                onLocaleChange={(next) => { void saveLocale(next); }}
                onCtrlTab={saveCtrlTab}
                onTextSize={(next) => { setTextSize(next); void saveSettingKey("textSize", next); }}
                onUiSize={(next) => { setUiSize(next); void saveSettingKey("uiSize", next); }}
                onWindowVibrancy={(next) => { void saveSettingKey("windowVibrancy", next); }}
                onNotify={(next) => { void saveSettingKey("notifyOnComplete", next); }}
                onWallpaperPick={() => { void pickWallpaper(); }}
                onWallpaperPickPath={(path) => { void applyWallpaperPath(path); }}
                onWallpaperSetWeb={(url) => {
                  if (settings === null) return;
                  void window.agent.setSettings({
                    wallpaper: { ...settings.wallpaper, kind: "web", path: null, url, revision: settings.wallpaper.revision + 1 },
                  }).then((next) => { setS(next); })
                    .catch((err: unknown) => { fail(STR.settingsPanel.saveFailedPrefix.replace(/[：:]$/, ""), err); });
                }}
                onWallpaperRotation={(rotation) => {
                  if (settings === null) return;
                  void window.agent.setSettings({ wallpaper: { ...settings.wallpaper, rotation } }).then((next) => { setS(next); });
                }}
                onWallpaperOpacity={(next) => { void saveWallpaper({ opacity: next }); }}
                onWallpaperScrim={(next) => { void saveWallpaper({ scrim: next }); }}
                onWallpaperGlass={(next) => { void saveWallpaper({ glassAlpha: next }); }}
                onWallpaperDisplay={(next) => { void saveWallpaper(next); }}
                onWallpaperClear={() => { void saveWallpaper({ kind: "none", path: null }); }}
                wallpaperUnavailable={wallpaperUnavailable}
              />
            </>
          )}

          {section === "personalization" && settings !== null && (
            <SettingsPage title={sectionLabel("personalization")} desc={STR.settingsPanel.personalizationDesc}>
              <SettingsSection title={STR.settingsPanel.personalizationSectionTitle}>
              <PersonalizationSection saved={settings.customInstructions ?? ""} draft={instructionsDraft}
                onDraft={setInstructionsDraft} unavailable={settingsIssue !== null}
                saving={instructionsSaving} onSave={saveInstructions} />
              </SettingsSection>
            </SettingsPage>
          )}

          {section === "subagents" && settings !== null && (
            <SettingsPage title={sectionLabel("subagents")}>
              <SubagentsSection enabled={settings.subagentTools}
                onToggle={(next) => saveSettingKey("subagentTools", next)} />
            </SettingsPage>
          )}

          {section === "migration" && (
            <SettingsPage title={sectionLabel("migration")}>
              <MigrationSection onImported={() => { refresh(); props.onSettingsSaved?.(); }} />
              <SettingsSection title={STR.settingsPanel.backupTitle}>
                <SettingsRow label={STR.settingsPanel.backupRow}>
                  <button className="mini-btn" type="button" onClick={() => setSection("about")}>{STR.settingsPanel.backupGo}</button>
                </SettingsRow>
              </SettingsSection>
            </SettingsPage>
          )}

          {section === "provider" && (
            <SettingsPage title={sectionLabel("provider")}>
              {/* 选择解不开（2026-12-02 业主第 3 条）：说清是什么 + 给入口。
                  为什么不做成红色错误：这是**配置状态**，不是故障 —— 下面那些控件
                  全部可用（换一家就恢复了），红色横幅会把「可修」说成「坏了」。 */}
              {pvInfo?.selectionIssue !== undefined && (
                <div className="sp-note sp-issue" role="status">
                  <span>{STR.settingsPanel.providerUndeclared.replace("{p}", pvInfo.selectionIssue.provider)}</span>
                  <span className="sp-issue-hint">{STR.settingsPanel.providerUndeclaredScope}</span>
                </div>
              )}
              <ProviderSection
                settings={settings}
                status={status}
                providers={pvInfo?.providers ?? []}
                models={pvInfo?.models ?? []}
                cap={cap}
                capError={capError}
                keyProvider={keyProvider}
                onKeyProviderChange={setKeyProvider}
                keyInputRef={keyInput}
                busy={busy}
                onSaveKey={() => void saveKey()}
                onDeleteKey={(p) => void deleteKey(p)}
                checkMsg={checkMsg}
                onCheck={runCheck}
                onCustomSaved={() => { refresh(); props.onSettingsSaved?.(); }}
                onOpenSearch={() => setSection("network")}
              />
            </SettingsPage>
          )}

          {section === "mcp" && (
            <SettingsPage title={sectionLabel("mcp")}>
              <SettingsSection title={STR.mcp.serversTitle}>
                <McpSection />
              </SettingsSection>
            </SettingsPage>
          )}

          {section === "hooks" && (
            <SettingsPage title={sectionLabel("hooks")}>
              <SettingsSection title={STR.hooks.hookList}>
                <HooksSection />
              </SettingsSection>
            </SettingsPage>
          )}

          {section === "network" && <NetworkSection onSaved={() => {
            refreshCapabilities();
            props.onSettingsSaved?.();
          }} />}

          {section === "team" && (
            <SettingsPage title={sectionLabel("team")}>
              <TeamSection />
            </SettingsPage>
          )}
          {section === "channels" && (
            <SettingsPage title={sectionLabel("channels")}>
              <ChannelsSection />
            </SettingsPage>
          )}

          {section === "permissions" && settings !== null && (
            <SettingsPage title={sectionLabel("permissions")}>
              <PermissionsSection settings={settings} onSave={(patch) => { void save(patch); }} />
            </SettingsPage>
          )}

          {section === "shortcuts" && (
            <SettingsPage title={sectionLabel("shortcuts")}>
              <ShortcutsSection />
            </SettingsPage>
          )}

          {/* 高级段（2026-10-18 补）：这些字段此前一直在 settings 里生效却没有开关。
              走 saveKey 单键直写（不走 panelPatch 白名单——那份白名单与其判卷口径保持原样，
              与 saveCtrlTab 同一条路）。 */}
          {section === "advanced" && settings !== null && (
            <SettingsPage title={sectionLabel("advanced")}>
              <AdvancedSection settings={settings} onSaveKey={saveSettingKey} />
            </SettingsPage>
          )}

          {section === "about" && (
            <SettingsPage title={sectionLabel("about")}>
              <AboutSection
                version={about?.version ?? null}
                build={about?.build ?? null}
                updateMsg={updateMsg}
                onCheckUpdate={checkUpdate}
                updateManifestUrl={settings?.updateManifestUrl ?? ""}
                license={license}
                onLicenseChanged={setLicense}
                onPreferencesImported={setS}
                onOpenSection={setSection}
                onSaveManifest={(url) => { void saveSettingKey("updateManifestUrl", url); }}
              />
              {/* 有新版时给出**去处**：版本 + 更新说明 + 打开下载页（只走主进程通道）。 */}
              {update.kind === "available" && (
                <UpdateOffer
                  version={update.version}
                  url={update.url}
                  notes={update.notes}
                  error={update.openError}
                  onError={onUpdateOpenError}
                />
              )}
            </SettingsPage>
          )}
          </RenderErrorBoundary>
        </div>
        {flash !== null && (
          <div className="sp-save-flash" data-closing={flashClosing ? "true" : undefined} role="status" aria-live="polite">{flash}</div>
        )}
      </div>
      {confirmDiscardInstructions && <ConfirmDialog
        title={STR.settingsPanel.discardTitle} note={STR.settingsPanel.discardNote}
        cancelLabel={STR.settingsPanel.discardCancel} confirmLabel={STR.settingsPanel.discardConfirm} danger
        onClose={() => setConfirmDiscardInstructions(false)}
        onConfirm={() => { setConfirmDiscardInstructions(false); finishClose(); }}
      />}
    </ModalSurface>
  );
}

// 旧组件导出的 ProviderInfo 引用保留（外部按需）——避免未使用告警的清理由编译器把关。
export type { ProviderInfo };
