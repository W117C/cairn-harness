// C-18 ComposerCard（P2 重做：＋菜单四入口 / 权限色点 / 模型+思考合并弹窗 / 附件 chips / ⌘V 粘贴 / @ 走模糊搜索）。
// 沿革（行为语义按代际保留）：
//  · 2026-10-15（第二十遍业主裁「上下文环 → 带上百分数」）：用量环照 v3-lite .ring——环心带上下文百分数、
//    环钉在发送/中断钮左侧；未知窗口/本会话未跑=「—」（不假报 0，title 分口径说清）。
//  · v2.17 运行中可沟通：运行中不禁输入——回车=入队、⌘/Ctrl+↩=入队并打断；权限档运行中禁用；
//    模型档位菜单内锁定而思考档可调（C-21）。
//  · 第二十四遍业主裁 A②「Tab 想下一条」：建议只在按 Tab 时出手；空框空闲右侧一枚 Tab 键帽。
// P2 契约（plan 2026-10-16）：
//  · ＋菜单四项（上传文件…/添加文件夹…/粘贴截图（⌘V）/引用最近文件）——**零路径手输**（旧手输入口清退）；
//  · 附件 chip = 图标 + 文件名 + 大小（拿不到不显）+ 项目外小盾牌（tooltip 说边界策略）；点击 = 项目内 open、
//    项目外 revealInFinder（路径只进 tooltip）；删除钮保留；
//  · ⌘V 粘贴：clipboardData.files 非空才 preventDefault（文本粘贴不劫持）→ pathForFile 或 saveTempFile；
//  · @ 引用走 workspaceSearch（debounce 120ms、扁平列表带面包屑、目录=定范围再搜、选中文件=清 token 落 chip）；
//  · 拖拽分流（复用 classifyDrop）：项目内文件/目录=附件（无盾牌）、项目外文件=附件+盾牌、
//    项目外目录=提示（不自动加为项目，避免误触）；
//  · 发送钮 title「发送（⏎）」、停止钮 title「停止（⌘.）」；⌘. 在本组件 keydown 通道挂通（统一表在 P3-3）。
// 文案全出处 STR（本文件零裸中文）；副作用全在 App（send/cancel/setSettings/compact）。
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { relInWorkspace } from "../workspace-rel";
import type { PermissionMode, ProviderInfo, RunAttachmentReference, SuggestNextResult } from "../../../../../src/main/ipc-protocol";
import type { AgentEvent } from "../../../../../src/events";
import type { RunPhase } from "../projections";
import { ArrowUp, ListPlus, CornerDownLeft, CircleStop, FileText, Folder, Image as ImageIcon, Plus, Shield, Square, X, ChevronRight, GitBranch } from "lucide-react";
import { ModelPicker, THINKING_LEVELS } from "./ModelPicker";
import { UsageMeter } from "./UsageMeter";
import { LocalEnvMenu } from "./LocalEnvMenu";
import { Popover, usePopoverDismiss, useMenuKeyboard } from "./Popover";
import { parseMentionQuery, replaceMentionToken } from "../mention";
import { isCompositionEnter } from "../ime";
import { useComposerOverlaySlot } from "../composer-overlays";
import { baseNameOf, fileIconKind, formatSize, showQueueButton } from "./composer-helpers";
export { fileIconKind, formatSize, showQueueButton } from "./composer-helpers";
import {
  ComposerAttachMenu,
  ComposerMentionMenu,
  attachFilesFromInput,
  attachFromDropEvent,
  pasteImagesFromClipboard,
  storedDrafts,
  stripRenderFields,
  type AttachmentItem,
  type MentionHit,
  type MentionState,
} from "./ComposerPopovers";
export { stripRenderFields } from "./ComposerPopovers";
import { STR } from "../strings";
import { slashItems, slashMatches, type SlashSkill } from "../slash";
import { DRAFTS_KEY, HOME_DRAFT_KEY, draftKeyFor, sessionIdOfDraftKey } from "../drafts";
import { pickedElementContext, type PickedElement, type PickedElementSignal } from "../picked-element";
import { ElementPill } from "./ElementPill";
import "./composer-plan.css";
import "./composer-run-strip.css";
import { useNow } from "../useNow";
import { middleTruncate } from "../derived/format-label";
import { formatRunElapsed } from "../derived/run-status";
import type { ComposerLockReason, SendAction } from "../send-queue";

/** @ 模糊搜索的 debounce（P2-4：输入停顿 120ms 才发通道查询）。 */
const MENTION_DEBOUNCE_MS = 120;

/** 附件 chip 的图标位（2026-10-18）：图片附件走主进程取 40px 缩略图（data URL）；
 *  失败/非图片退回原图标——缩略图是识别加速，不是必需面，静默降级。 */
function AttachIcon(props: { path: string; kind: "file" | "directory" }): React.JSX.Element {
  const isImage = props.kind === "file" && fileIconKind(props.path) === "image";
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (!isImage) return;
    let alive = true;
    void window.agent.attachmentThumb(props.path).then((r) => {
      if (alive && r.ok && r.dataUrl !== undefined) setThumb(r.dataUrl);
    }, () => undefined);
    return () => { alive = false; };
  }, [props.path, isImage]);
  if (props.kind === "directory") return <Folder size={11} />;
  if (thumb !== null) return <img className="ac-thumb" src={thumb} alt="" />;
  return fileIconKind(props.path) === "image" ? <ImageIcon size={11} /> : <FileText size={11} />;
}

export function Composer(props: {
  disabled?: boolean;
  /** 禁用原因（2026-10-18）：占位文案必须与真实锁因一致——门未决不能写成「正在创建会话」。
   *  缺省（旧调用面）沿用 disabled+running 的旧推断。 */
  disabledReason?: ComposerLockReason;
  home?: boolean;
  desktopMode?: "cairn" | "code";
  project?: ReactNode;
  projectLabel?: string | null;
  onRevealWorkspace?: (() => void) | undefined;
  branch?: string | null;
  isGitRepo?: boolean;
  isolated?: boolean;
  onToggleWorktree?: () => void;
  mode: PermissionMode;
  running: boolean;
  stopped: boolean;
  activeId: string | null;
  providerInfo: ProviderInfo | null;
  pickerValue: string | null;
  usage: { inputTokens: number; outputTokens: number; usageCount: number; cacheReadTokens: number; lastInputTokens: number };
  /** 事件流（用量浮层的上下文分解读它；WorkbenchView 直传，Composer 只转发）。 */
  events: readonly AgentEvent[];
  phaseLabel: string;
  /** 运行相位（App 投影）：状态条的数据源。 */
  phase: RunPhase;
  /** 主会话累计 tool_call 步数（meter「共 N 步」）。 */
  steps: number;
  /** 本轮（最后一个 user_message 之后）tool_call 步数——运行状态条用；缺省视为 0（旧调用面不必全改）。 */
  runSteps?: number;
  /** 所选模型的上下文窗口（算水位用；未知 = 不显那一格）。 */
  ctxWindow?: number;
  /** 当前工作区绝对路径（@ 搜索范围 / 项目内外判定 / 项目内文件「点开」）——未选项目 = null/缺省。 */
  workspacePath?: string | null;
  /** 本会话已引用文件（最近在前）：＋菜单「引用最近文件」子菜单数据面（App 内存级维护）。 */
  recentRefs?: readonly string[];
  /** 新引用一条文件（App 记录进本会话历史；目录不算）。 */
  onReferenceAdded?: (path: string) => void;
  /** EmptyState pill 填入的文案（C-24：填入不发送）。App 用 key 重置触发。 */
  injectedText?: string;
  /** 与 injectedText 配对：seq 递增即触发一次（同一段文案连点两次也要重新填入）。 */
  injectedTextSeq?: number;
  /** 会话重命名换 id：把草稿/附件桶从旧 id 迁到新 id。 */
  draftRemap?: { from: string; to: string; seq: number };
  /** 发送失败回滚：把原文与附件还给对应会话的输入框（用户已切走则只存桶，切回可见）。 */
  restoreDraft?: { forSession: string | null; text: string; attachments: readonly RunAttachmentReference[]; seq: number };
  /** 已发提示历史（2026-10-18）：打开旧会话时从投影行回填；本实例发过的会覆盖本地桶。 */
  promptHistory?: readonly string[];
  /** v7 附件注入（§2.3 路径右键「附为上下文」）：seq 递增触发一次 append；与 injectedText 同式。 */
  injectedAttachment?: { path: string; kind: "file" | "directory"; seq: number };
  /** v7 元素选择结果：seq 递增触发一次；只入一枚可整枚移除的 chip，不把整段选择器/HTML 塞进草稿。 */
  injectedElement?: PickedElementSignal;
  onSend: (text: string, attachments: RunAttachmentReference[], action?: SendAction) => void;
  onCancel: () => void;
  onModeChange: (mode: PermissionMode) => void;
  onModelChange: (registryId: string | null) => void;
  /** 当前思考档位（缺省 off）；透传给 ModelPicker（原型单芯片形态）。 */
  thinking?: string;
  onThinkingChange?: (level: string) => void;
  /** 模型菜单「管理模型」/ key 提示行的去处。 */
  onOpenSettings?: () => void;
  /** ＋菜单「管理插件」入口去处。 */
  onOpenPlugins?: () => void;
  /** 本会话是否已显式选过模型（触发条上的小圆点）。 */
  modelSessionOverride?: boolean;
  /** 已配 key 的 provider 集合（ModelPicker 据此只显示有 key 可调的模型；不给 = 不过滤）。 */
  configuredProviders?: ReadonlySet<string>;
  /** 当前工作区的 loose skills（插件列表的技能预览用；App 经 agent:list-skills 取，切项目刷新）。 */
  skills?: readonly SlashSkill[];
  /** 插件 prompt 命令（斜杠菜单用；技能只从插件列表的预览里进，不在斜杠菜单里混列）。 */
  commands?: readonly SlashSkill[];
  /** 系统目录选择（附件「添加文件夹…」用；缺省不给 = 不显示该入口）。 */
  onPickDirectory?: () => Promise<string | null>;
  /** v8 系统文件选择（附件「上传文件…」用；多选，取消 ⇒ null）；缺省不给 = 不显示该入口。 */
  onPickFiles?: () => Promise<string[] | null>;
  onCompact: () => void;
  /** 本轮开始时刻（ms，derived/run-status.turnStartedAtOf 出品）：运行状态行报已运行时长用；
   *  缺省 = 不报时长（旧调用面零变化）。 */
  turnStartedAt?: number | null;
  /** 运行状态行右侧箭头的去处（展开活动面板）；缺省 = 不摆那枚箭头（不摆按了没反应的装饰）。 */
  onOpenActivity?: () => void;
  /** 快捷键开菜单信号（蓝本 §3.6 ⌘⇧I/M/E）：seq 递增开一次；
   *  perm = 权限档菜单；model / effort 都开单芯片菜单（合并形态：思考档就在模型菜单里）。 */
  menuSignal?: { kind: "perm" | "model" | "effort"; seq: number } | null;
  /** v9「Tab 想下一条」（业主 2026-10-16 裁 A②）：空输入框按 Tab 触发——App 侧拼上下文摘录并
   *  走 agent:suggestNext 单发模型调用；结果只填不发、不覆盖已敲的字；失败上屏分类 hint。
   *  缺省不给 = 不摆键帽、Tab 无色（旧消费者零行为不变）。 */
  onSuggestNext?: () => Promise<SuggestNextResult>;
  /** 草稿有无（2026-10-18）：给侧栏画“有草稿”标记；值 = 草稿桶键（工作区引用键），首页 null。 */
  onDraftPresence?: (draftKey: string | null, hasDraft: boolean) => void;
}) {
  const [text, setText] = useState("");
  // 附件引用（RunRequest.attachments）：chip 列表 + ＋弹层；发送后清空。
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  // 元素选择（2026-11-03）：输入区只摆短 chip；完整选择器/HTML 留在这里，发送时拼到消息前。
  const [pickedElements, setPickedElements] = useState<PickedElement[]>([]);
  // 每会话草稿（2026-10-18 真机抓到的串稿）：Composer 常驻不随会话重挂，旧实现切会话时
  // 把 A 的草稿原样带到 B（还会把 B 的草稿写回 A）。按会话键分桶：切走存、切回取；
  // 发送时删键（否则发完再切回又把它捞回来）。键带工作区（draftKeyFor）：两个已登记工作区里
  // 同秒同 id 的会话是两条会话，草稿不能互串。home 用常量键。
  const draftKey = props.activeId === null ? HOME_DRAFT_KEY : draftKeyFor(props.workspacePath, props.activeId);
  const draftsRef = useRef<Map<string, string>>(storedDrafts());
  // 附件 chip 与草稿同病（切会话会带着别人选的附件去发）：同一把键分桶。
  const attachByKey = useRef(new Map<string, AttachmentItem[]>());
  const elementsByKey = useRef(new Map<string, PickedElement[]>());
  // 旧裸 id 桶的懒迁移：旧版落盘的键是裸会话 id；读到引用键的空桶时把同 id 的旧桶搬过来
  // （一次性的，搬完删旧键，之后快照只写新键）。旧裸键本身无法区分工作区，先到先得。
  const takeDraft = (key: string): string | undefined => {
    const direct = draftsRef.current.get(key);
    if (direct !== undefined) return direct;
    const legacyId = sessionIdOfDraftKey(key);
    if (legacyId === null || legacyId === key) return undefined;
    const legacy = draftsRef.current.get(legacyId);
    if (legacy === undefined) return undefined;
    draftsRef.current.set(key, legacy);
    draftsRef.current.delete(legacyId);
    return legacy;
  };
  const takeAttach = (key: string): AttachmentItem[] | undefined => {
    const direct = attachByKey.current.get(key);
    if (direct !== undefined) return direct;
    const legacyId = sessionIdOfDraftKey(key);
    if (legacyId === null || legacyId === key) return undefined;
    const legacy = attachByKey.current.get(legacyId);
    if (legacy === undefined) return undefined;
    attachByKey.current.set(key, legacy);
    attachByKey.current.delete(legacyId);
    return legacy;
  };
  // 已发提示历史（2026-10-18）：↑ 取上一条、↓ 往回走；只在空输入框/正在翻历史时接管方向键，
  // 不抢多行草稿里的光标移动。按会话分桶（与草稿同一把键）。
  const historyRef = useRef(new Map<string, string[]>());
  const histIndexRef = useRef(-1);
  const draftKeyRef = useRef(draftKey);
  if (draftKeyRef.current !== draftKey) {
    draftsRef.current.set(draftKeyRef.current, text); // 渲染期调整（guard 后 setState 同组件合法）：先于 injectedText 效果
    attachByKey.current.set(draftKeyRef.current, attachments);
    elementsByKey.current.set(draftKeyRef.current, pickedElements);
    draftKeyRef.current = draftKey;
    setText(takeDraft(draftKey) ?? "");
    setAttachments(takeAttach(draftKey) ?? []);
    setPickedElements(elementsByKey.current.get(draftKey) ?? []);
  }
  // 旧会话历史回填：本地桶还没有这个会话时，用投影行填一次（之后以本地发送栈为准）。
  useEffect(() => {
    const h = props.promptHistory;
    if (h === undefined || h.length === 0 || historyRef.current.has(draftKey)) return;
    historyRef.current.set(draftKey, [...h].slice(0, 50));
  }, [draftKey, props.promptHistory]);

  // 切会话收浮层（2026-10-18 真机：@ 菜单会悬在空输入框上跨会话不关）：mention/附件/权限/
  // 最近文件菜单都属于「上一段对话的现场」，切走即关；悬着的 mention 防抖也作废，免得回填到新会话。
  // 「想下一条」也是模型调用：切走即作废在飞结果，否则 A 的建议会填进 B 的输入框。
  const suggestSeq = useRef(0);
  useEffect(() => {
    setMention(null);
    setMenu("none");
    setRecentOpen(false);
    setMenuDismissed(null);
    setSuggestNote(null);
    setSuggesting(false);
    suggestSeq.current += 1;
    histIndexRef.current = -1;
    if (mentionTimer.current !== null) { window.clearTimeout(mentionTimer.current); mentionTimer.current = null; }
    mentionSeq.current += 1;
  }, [draftKey]);

  // 首次挂载：把上次退出时留下的当前会话草稿读回来（之后靠切会话/发送的正常流程）。
  useEffect(() => {
    const saved = takeDraft(draftKey);
    if (saved !== undefined && saved !== "") setText((cur) => (cur === "" ? saved : cur));
    // 只在挂载时读一次；draftKey 的变化由上面的换桶逻辑负责。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 草稿落盘：防抖 300ms；切会话/发送也会触发（text 变化），写的是整张桶表（≤ 几十个会话）。
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        // 当前会话的字还在 text 里（切走时才写回桶），所以快照要显式补上/删掉当前键。
        const snap: Record<string, string> = Object.fromEntries(draftsRef.current);
        if (text !== "") snap[draftKey] = text;
        else delete snap[draftKey];
        window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(snap));
        props.onDraftPresence?.(props.activeId === null ? null : draftKey, text.trim() !== "");
      } catch { /* 存不下则本会话内生效 */ }
    }, 300);
    return () => window.clearTimeout(t);
  }, [text, draftKey]);
  // pill 填入：injectedText 变化时覆盖草稿并聚焦（不直接发送——C-24 裁定）。
  useEffect(() => { autoResize(); }, [draftKey, text, props.home]);
  const lastInjected = useRef<string | undefined>(undefined);
  const lastInjectedSeq = useRef(0);
  useEffect(() => {
    if (props.injectedText === undefined) return;
    const seq = props.injectedTextSeq ?? 0;
    const seqChanged = seq !== 0 && seq !== lastInjectedSeq.current;
    const textChanged = props.injectedText !== lastInjected.current;
    if (!seqChanged && !textChanged) return;
    lastInjectedSeq.current = seq;
    lastInjected.current = props.injectedText;
    setText(props.injectedText);
    taRef.current?.focus();
  }, [props.injectedText, props.injectedTextSeq]);
  // 重命名换 id：渲染期已把字/附件存回旧桶并读了新桶（空），这里把旧桶搬到新键并回填。
  // 信号带的是裸 id，落桶键要补上工作区（与 draftKey 同口径）。
  const lastRemap = useRef(0);
  useEffect(() => {
    const r = props.draftRemap;
    if (r === undefined || r.seq === lastRemap.current) return;
    lastRemap.current = r.seq;
    const fromKey = draftKeyFor(props.workspacePath, r.from);
    const toKey = draftKeyFor(props.workspacePath, r.to);
    const moved = draftsRef.current.get(fromKey);
    if (moved !== undefined && !draftsRef.current.has(toKey)) draftsRef.current.set(toKey, moved);
    draftsRef.current.delete(fromKey);
    const movedAttach = attachByKey.current.get(fromKey);
    if (movedAttach !== undefined && !attachByKey.current.has(toKey)) attachByKey.current.set(toKey, movedAttach);
    attachByKey.current.delete(fromKey);
    const movedElements = elementsByKey.current.get(fromKey);
    if (movedElements !== undefined && !elementsByKey.current.has(toKey)) elementsByKey.current.set(toKey, movedElements);
    elementsByKey.current.delete(fromKey);
    if (draftKeyRef.current === toKey && moved !== undefined) setText((cur) => (cur === "" ? moved : cur));
    if (draftKeyRef.current === toKey && movedAttach !== undefined) {
      setAttachments((cur) => (cur.length === 0 ? movedAttach : cur));
    }
  }, [props.draftRemap]);
  // 发送失败回滚：当前正在看这个会话 ⇒ 还回输入框；已切走 ⇒ 只存桶，切回时照常读回。
  // 用户已经重新敲了字则不覆盖（原文仍在桶里，不会被抹掉）。
  const lastRestore = useRef(0);
  useEffect(() => {
    const r = props.restoreDraft;
    if (r === undefined || r.seq === lastRestore.current) return;
    lastRestore.current = r.seq;
    const key = r.forSession === null ? HOME_DRAFT_KEY : draftKeyFor(props.workspacePath, r.forSession);
    if (key !== draftKeyRef.current) {
      if (r.text !== "") draftsRef.current.set(key, r.text);
      if (r.attachments.length > 0) attachByKey.current.set(key, [...r.attachments]);
      return;
    }
    setText((cur) => (cur === "" ? r.text : cur));
    if (r.attachments.length > 0) setAttachments((cur) => (cur.length === 0 ? [...r.attachments] : cur));
    taRef.current?.focus();
  }, [props.restoreDraft]);
  // 浮层槽（2026-10-28 · 第 752 页）：**一个**开合真相，四个浮层族共用。
  // 此前模型菜单（ModelPicker）自己一份 open 态，与这个槽互不知情 ⇒ 模型菜单开着时点用量环，
  // 两个浮层同屏叠放（真机复现：几何真的重叠，用量浮层盖住模型菜单右半，命中测试落在
  // 用量浮层上）。现在模型菜单也写这个槽（受控件），同带互斥。
  // 逻辑在 composer-overlays.ts（Composer 已近行数帽，浮层槽有自己的家 + 自己的判卷面）。
  const { layer: overlayLayer, menu, setMenu, setModelOpen, setAttachOpen, setMeterOpen, setEnvOpen } = useComposerOverlaySlot();
  const [plusInitialSub, setPlusInitialSub] = useState<"commands" | "plugins" | "perm" | null>(null);
  // v7 附件注入（路径右键「附为上下文」）：seq 变化 append 一次（同一路径已在列表则不加）。
  const lastInjectedAttachment = useRef(0);
  const attachWrapRef = useRef<HTMLDivElement | null>(null);
  const closeMenu = useCallback(() => { setMenu("none"); setPlusInitialSub(null); }, [setMenu]);
  usePopoverDismiss(menu === "attach", closeMenu, attachWrapRef);
  // 键盘导航（2026-10-18）：自绘菜单支持 ↓/↑ / Home / End，焦点在触发钮上时 ↓ 也能开菜单。
  const attachKeys = useMenuKeyboard(menu === "attach", setAttachOpen, attachWrapRef);
  useEffect(() => {
    const a = props.injectedAttachment;
    if (a === undefined || a.seq === lastInjectedAttachment.current) return;
    lastInjectedAttachment.current = a.seq;
    setAttachments((prev) => (prev.some((x) => x.path === a.path) ? prev : [...prev, { path: a.path, kind: a.kind, explicit: true }]));
    if (a.kind === "file") props.onReferenceAdded?.(a.path);
  }, [props.injectedAttachment]);
  // v7 元素选择：seq 变化入一枚 chip（同一元素重复选也允许再入；完整载荷不进草稿）。
  const lastInjectedElement = useRef(0);
  useEffect(() => {
    const a = props.injectedElement;
    if (a === undefined || a.seq === lastInjectedElement.current) return;
    lastInjectedElement.current = a.seq;
    setPickedElements((prev) => [...prev, { selector: a.selector, snippet: a.snippet, url: a.url, label: a.label }]);
    requestAnimationFrame(() => { taRef.current?.focus(); });
  }, [props.injectedElement]);
  // 拖放引用（蓝本 §3.1）：高亮态 + 全局 drop 拦截在 App（防拖出窗口导致整窗导航）。
  const [dragging, setDragging] = useState(false);
  const wsPath = props.workspacePath ?? null;
  // 与历史附件芯片同一口径（2026-10-18）：macOS /tmp 与 /private/tmp 是同一处，裸前缀会误判。
  const inWorkspace = (p: string): boolean => relInWorkspace(wsPath, p) !== null;
  const addAttachment = (item: AttachmentItem): void => {
    setAttachments((prev) => (prev.some((a) => a.path === item.path) ? prev : [...prev, item]));
    if (item.kind === "file") props.onReferenceAdded?.(item.path);
  };
  // C-37 SlashMenu：输入以 `/` 开头（无空格）时出现；内置 /compact 与 /goal。
  // Esc 关闭（2026-10-18）：此前斜杠菜单根本没有 Esc 路径；mention 只在“已有命中”时处理，
  // 加载中/零命中的 Esc 落到空处。dismissed 按菜单记，文本一变就复位（继续打字会重新打开）。
  const [menuDismissed, setMenuDismissed] = useState<"slash" | "mention" | null>(null);
  // 斜杠菜单的键盘选中（2026-10-18）：此前只能鼠标点；↑↓/⏎ 是命令面板的肌肉记忆。
  const [slashActive, setSlashActive] = useState(0);
  useEffect(() => { setMenuDismissed(null); }, [text]);
  const slashQuery = text.startsWith("/") && !text.includes(" ") ? text.slice(1).toLowerCase() : null;
  const SLASH_ITEMS = slashItems([
    { invoke: "/compact", desc: STR.composer.slashCompact },
    { invoke: "/goal", desc: STR.composer.slashGoal },
  ], props.commands ?? []);
  const slashHits = slashQuery === null || menuDismissed === "slash" ? [] : SLASH_ITEMS.filter((s) => slashMatches(s.invoke, slashQuery));
  useEffect(() => { setSlashActive(0); }, [slashQuery]);
  // 键盘换行必须把高亮项带进视口（2026-10-24）：菜单加内滚后，↑↓ 走到第 8 项之后
  // 高亮会停在可视区外——按键像没反应。直接改 scrollTop，不用 scrollIntoView（它会连带滚祖先）。
  const slashMenuRef = useRef<HTMLDivElement | null>(null);
  // 菜单贴哪边、最高多少，按输入卡上下**实测**的空间定（2026-10-24 第二版）：
  // 只写 max-height: 480px 在会话页够（卡在底部），首页空屏卡在屏幕中部，480px 仍会顶出窗外——
  // 截图复现：菜单 top=-212，前 7 行够不着。这里取上下较大的一侧，向下时挂 .down。
  const placeSlashMenu = useCallback((): void => {
    const menu = slashMenuRef.current;
    const card = cardRef.current;
    if (menu === null || card === null) return;
    const r = card.getBoundingClientRect();
    const above = r.top - 16;
    const below = window.innerHeight - r.bottom - 10;
    const down = below > above;
    menu.classList.toggle("down", down);
    menu.style.maxHeight = `${String(Math.max(160, Math.min(480, down ? below : above)))}px`;
  }, []);
  useEffect(() => {
    const menu = slashMenuRef.current;
    if (menu === null || slashHits.length === 0) return;
    const item = menu.children[Math.min(slashActive, slashHits.length - 1)] as HTMLElement | undefined;
    if (item === undefined) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [slashActive, slashQuery, slashHits.length]);
  // 窗口/输入卡尺寸一变就重新量（多行草稿、附件 chip、窗口拖动都会改可用空间）。
  useEffect(() => {
    if (slashHits.length === 0) return;
    const card = cardRef.current;
    if (card === null) return;
    const ro = new ResizeObserver(() => { placeSlashMenu(); });
    ro.observe(card);
    window.addEventListener("resize", placeSlashMenu);
    return () => { ro.disconnect(); window.removeEventListener("resize", placeSlashMenu); };
  }, [slashHits.length, placeSlashMenu]);
  const chooseSlash = (item: { invoke: string; desc: string }): void => {
    setText(`${item.invoke} `);
    requestAnimationFrame(() => { taRef.current?.focus(); autoResize(); });
  };
  // @引用（P2-4）：触发段 → debounce 120ms → workspaceSearch 扁平模糊搜索；目录 = 定范围再搜；
  // 选中文件 = 清 @段 落附件 chip。逐层下钻的旧语义（mentionTarget 族）随改薄下架。
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionTimer = useRef<number | null>(null);
  const mentionSeq = useRef(0);
  // 浮层的外部收口（2026-10-18）：点卡片外面关菜单；Esc 在焦点已移出输入框时也能关。
  const cardRef = useRef<HTMLDivElement | null>(null);
  const mentionVisible = mention !== null && menuDismissed !== "mention";
  const mentionList = mention === null || mention.hits === null ? [] : mention.hits.slice(0, 12);
  // 外部点击 / 焦点在外时的 Esc：菜单开着才挂监听。
  // 2026-10-18 修：此前「卡片内点击一律不关」把模型/权限/附件按钮也豁免了——斜杠菜单开着再点
  // 模型菜单，两个弹层同屏叠放（真机 `slash-menu.show` 与 `mp-pop` 同时在场）。现在只豁免
  // ①菜单自身（点选要走自己的 click）、②输入区（继续打字，菜单按文本变化收口）；
  // 卡片内其它控件 = 用户去了别处，先收菜单。
  useEffect(() => {
    const slashOpen = slashHits.length > 0;
    if (!slashOpen && !mentionVisible) return;
    const dismiss = (): void => {
      if (slashOpen) setMenuDismissed("slash");
      if (mentionVisible) { setMention(null); setMenuDismissed("mention"); }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      dismiss();
    };
    const onPointer = (e: PointerEvent): void => {
      const t = e.target;
      if (t instanceof Element && t.closest(".slash-menu, .mention-menu, textarea") !== null) return;
      dismiss();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [slashHits.length, mentionVisible]);
  const refreshMention = (value: string, caret: number): void => {
    if (mentionTimer.current !== null) {
      window.clearTimeout(mentionTimer.current);
      mentionTimer.current = null;
    }
    const parsed = parseMentionQuery(value, caret);
    if (parsed === null) {
      setMention(null);
      return;
    }
    // 没有项目时不再静默（placeholder 明说 @ 能引用文件，按了却毫无反应是死路）：
    // 摆一条菜单说明「先选项目」，用户知道下一步该点哪儿。
    if (wsPath === null) {
      setMention({ start: parsed.start, query: parsed.query, hits: [], note: STR.composer.mentionNoWorkspace, active: 0 });
      return;
    }
    // 只敲了 @ 还没敲字：不缩成「没反应」，摆一行「输入文件名开始搜索」（空查询不发搜索请求）。
    if (parsed.query === "") {
      setMention({ start: parsed.start, query: "", hits: [], note: STR.composer.mentionTypeHint, active: 0 });
      return;
    }
    const seq = ++mentionSeq.current;
    const { start, query } = parsed;
    setMention({ start, query, hits: null, active: 0 });
    mentionTimer.current = window.setTimeout(() => {
      mentionTimer.current = null;
      void window.agent.workspaceSearch(wsPath, query).then((r) => {
        if (mentionSeq.current !== seq) return;
        setMention((cur) => {
          if (cur === null || cur.start !== start || cur.query !== query) return cur;
          if (!r.ok) return { ...cur, hits: [], note: STR.composer.mentionSearchFail.replace("{reason}", r.error) };
          return { ...cur, hits: r.hits, active: 0, ...(r.truncated ? { truncated: true, note: STR.composer.mentionTruncated } : {}) };
        });
      }, (err: unknown) => {
        if (mentionSeq.current !== seq) return;
        const brief = err instanceof Error ? err.message : String(err);
        setMention((cur) => (cur !== null && cur.start === start ? { ...cur, hits: [], note: STR.composer.mentionSearchFail.replace("{reason}", brief) } : cur));
      });
    }, MENTION_DEBOUNCE_MS);
  };
  const chooseMention = (hit: MentionHit): void => {
    if (mention === null) return;
    const caretNow = taRef.current?.selectionStart ?? text.length;
    if (hit.kind === "directory") {
      // 目录 = 定范围：token 变 @目录/，随即在该范围再搜。
      const value = replaceMentionToken(text, mention.start, caretNow, `@${hit.path}/`);
      setText(value);
      setMention(null);
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (ta !== null) { ta.focus(); ta.setSelectionRange(value.length, value.length); }
        refreshMention(value, value.length);
      });
      return;
    }
    // 文件 = 引用：清 @段（chip 是可视化真相），解析绝对路径后落附件 chip。
    const value = replaceMentionToken(text, mention.start, caretNow, "");
    setText(value);
    setMention(null);
    void window.agent.workspacePathAction(hit.path, "abs").then((r) => {
      if (r.ok && r.path !== undefined) {
        addAttachment({ path: r.path, kind: "file", explicit: true, outside: !inWorkspace(r.path) });
      }
      // 解析失败：不动文本以外的东西——run 前主进程还会复核一次（不静默吞输入）。
    }, () => undefined);
    requestAnimationFrame(() => { taRef.current?.focus(); autoResize(); });
  };
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  // IME 组字守卫（C-27）：拼音组字期间 Enter 不发送（中文输入必需）。
  const composing = useRef(false);
  const disabled = props.disabled === true;
  const canSend = !disabled && text.trim() !== "";
  // 想下一条（第二十四遍）：建议不再常驻——空框空闲时只摆 Tab 键帽（发现性）；按 Tab 才出手。
  const suggestArmed = props.onSuggestNext !== undefined && !disabled && !props.running && text === "";
  // 运行状态行的活时钟（1s 一档）：只在运行且有本轮起点时用到，其余时候读到的值不参与渲染。
  const nowMs = useNow(1000);
  // 空框 + 运行中：输入框里摆一行「⌘↵ 排队」（参照图 `⌘↵ to queue`），占位文案从此不出声。
  const showQueueHint = props.running && !props.stopped && !disabled && text === "";
  const runElapsed = props.running && props.turnStartedAt !== undefined && props.turnStartedAt !== null
    ? formatRunElapsed(nowMs - props.turnStartedAt)
    : null;
  // 斜杠命令异色（2026-11-05 业主裁）：输入以 /cmd 开头时命令 token 上品牌色、正文保持常规色，
  // 镜像层 + textarea 文字透明只留光标（同格同字距，选区/组字照常）。
  const slashMatch = text.match(/^\/([a-zA-Z][\w:-]*)/);
  const slashCmd = slashMatch === null
    ? null
    : { token: slashMatch[0], rest: text.slice(slashMatch[0].length) };
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  // ＋菜单「引用最近文件」子菜单开合（内联展开，不套第二层弹层）。
  const [recentOpen, setRecentOpen] = useState(false);
  // 快捷键开菜单信号（蓝本 §3.6 ⌘⇧I/M/E）：perm → 权限档；model/effort → 单芯片菜单（透传 openSeq）。
  const lastMenuSignal = useRef(0);
  const [pickerOpenSeq, setPickerOpenSeq] = useState(0);
  // 打开落点（2026-11-04 随 DeepSeek 两级面板更新）：⌘⇧I 直落模型面（搜索聚焦）、⌘⇧E 直落思考面；
  // undefined = 普通点击开 → root 面板（模型/思考强度两枚 cell），与 DeepSeek 官方一致。
  const [pickerFocus, setPickerFocus] = useState<"model" | "effort" | undefined>("model");
  useEffect(() => {
    const sig = props.menuSignal;
    if (sig === undefined || sig === null || sig.seq === lastMenuSignal.current) return;
    lastMenuSignal.current = sig.seq;
    if (disabled) return;
    if (sig.kind === "perm") { setPlusInitialSub("perm"); setMenu("attach"); setPickerOpenSeq(0); }
    else {
      setPickerFocus(sig.kind === "effort" ? "effort" : "model");
      setMenu("none");
      setPickerOpenSeq(sig.seq);
    }
  }, [props.menuSignal, disabled]);
  const autoResize = () => {
    const ta = taRef.current;
    // 原生自适应会跟随窗口和侧栏重排，也避免输入每个字都强制读取布局。
    if (!ta || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    ta.style.height = "auto";
    // 上限读样式层（蓝本 §2.2：输入框约 8 行后滚动）——单一源在 CSS，JS 不另写一个数。
    const cap = Number.parseFloat(getComputedStyle(ta).maxHeight);
    ta.style.height = `${String(Number.isFinite(cap) ? Math.min(ta.scrollHeight, cap) : ta.scrollHeight)}px`;
  };
  const submit = (action?: SendAction) => {
    if (!canSend) return;
    // 元素选择：完整选择器/HTML 只在这里拼到消息前，输入框里从头到尾只有一枚短 chip。
    // 用户删掉 chip = 这次不带元素上下文；不存在「删了半行选择器，发出去的是半截」的中间态。
    const context = pickedElementContext(pickedElements);
    const typed = text.trim();
    const outgoing = context === "" ? typed : typed === "" ? context : `${context}\n\n${typed}`;
    props.onSend(outgoing, stripRenderFields(attachments), action);
    const sent = typed;
    if (sent !== "") {
      const hist = historyRef.current.get(draftKeyRef.current) ?? [];
      historyRef.current.set(draftKeyRef.current, [sent, ...hist].slice(0, 50));
    }
    histIndexRef.current = -1;
    setText("");
    draftsRef.current.delete(draftKeyRef.current);
    attachByKey.current.delete(draftKeyRef.current);
    elementsByKey.current.delete(draftKeyRef.current);
    setAttachments([]);
    setPickedElements([]);
    setMention(null);
    setSuggestNote(null);
    setRecentOpen(false);
    requestAnimationFrame(autoResize);
  };
  const attachFromFiles = (files: readonly File[]): void => {
    attachFilesFromInput(files, { inWorkspace, addAttachment, onError: setSuggestNote });
  };
  const pasteFromClipboard = (): void => {
    pasteImagesFromClipboard({ inWorkspace, addAttachment });
  };
  const addToken = (token: "/" | "@") => {
    setMenu("none");
    const next = text + (text && !/\s$/.test(text) ? " " : "") + token;
    setText(next);
    setMenuDismissed(null);
    if (token === "@") refreshMention(next, next.length);
    requestAnimationFrame(() => { taRef.current?.focus(); });
  };
  const insertSkill = (name: string) => {
    setMenu("none");
    setPlusInitialSub(null);
    const next = text + (text && !/\s$/.test(text) ? " " : "") + `/${name} `;
    setText(next);
    setMenuDismissed(null);
    requestAnimationFrame(() => { taRef.current?.focus(); });
  };
  const thinkingSupported = (() => {
    const spec = props.providerInfo?.models.find((m) => m.id === props.pickerValue);
    return spec?.capability.thinking.supported === true;
  })();
  const recentRefs = props.recentRefs ?? [];
  return (
    <>
      {/* 运行状态行（2026-12-22 参考版式）：搬出输入卡、落在卡外一行——呼吸点 + 阶段人话 + 本轮
          步数 + 已运行时长 + 展开活动面板的箭头。只在跑或已停时占位；live region 只包相位文案，
          步数与时长变化不打断读屏（2026-12-18 业主：不摆每秒跳字的等待秒数——这里报的是整轮已跑时长）。 */}
      {(props.running || props.stopped) && (
        <div className="cc-phase">
          <span className="cc-phase-dot" data-running={props.running ? "true" : "false"} aria-hidden="true" />
          <span role="status" aria-live="polite">{props.phaseLabel}</span>
          {(props.runSteps ?? 0) > 0 && <span className="cc-phase-dim" aria-hidden="true">{String(props.runSteps)} 步</span>}
          {runElapsed !== null && <span className="cc-phase-time num">{runElapsed}</span>}
          {props.onOpenActivity !== undefined && (
            <button
              type="button"
              className="cc-phase-more"
              aria-label={STR.composer.openActivityAria}
              title={STR.composer.openActivityAria}
              onClick={props.onOpenActivity}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      <div
        ref={cardRef}
        className="composer-card"
        data-composer-card="true"
        data-phase={props.activeId === null ? "hero" : "conversation"}
        data-disabled={disabled ? "true" : "false"}
        data-dragging={dragging ? "true" : "false"}
        data-queue-hint={showQueueHint ? "true" : undefined}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            if (!dragging) setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          // 只有真正离开卡片才清高亮（在子元素之间移动会反复触发 leave）
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          attachFromDropEvent(e, { wsPath, inWorkspace, addAttachment });
        }}
      >
        {/* C-37 斜杠菜单（内置两条 + 工作区 loose skills；2026-10-18 接通 §8 #14） */}
        {slashHits.length > 0 && (
          <div
            className="slash-menu pop show"
            role="menu"
            ref={(el) => { slashMenuRef.current = el; if (el !== null) placeSlashMenu(); }}
          >
            {slashHits.map((s, idx) => (
              <button
                key={s.invoke}
                className={"menu-item" + (idx === Math.min(slashActive, slashHits.length - 1) ? " on" : "")}
                role="menuitem"
                title={s.desc}
                onClick={() => { chooseSlash(s); }}
              >
                <span title={s.invoke}>{s.invoke}</span>
                <span className="sub">{s.desc}</span>
                {s.trust !== undefined && s.trust !== "trusted" && (
                  <span className="si-trust">{s.trust === "declined" ? STR.composer.slashDeclined : STR.composer.slashPending}</span>
                )}
              </button>
            ))}
          </div>
        )}
        {mentionVisible && mention !== null && (
          <ComposerMentionMenu
            mention={mention}
            list={mentionList}
            onChoose={chooseMention}
            onHover={(i) => { setMention((cur) => (cur !== null ? { ...cur, active: i } : cur)); }}
          />
        )}
        {/* 附件 chips（P2-3）：图标 + 文件名 + 大小（拿不到不显）+ 项目外盾牌；点击=打开/定位；路径只进 tooltip */}
        {(attachments.length > 0 || pickedElements.length > 0) && (
          <div className="attach-strip show">
            {pickedElements.map((e, i) => (
              <ElementPill key={`${e.selector}:${String(i)}`} element={e} onRemove={() => { setPickedElements((prev) => prev.filter((_, j) => j !== i)); }} />
            ))}
            {attachments.map((a, i) => (
              <span key={`${a.path}:${String(i)}`} className="attach-chip">
                <button
                  type="button"
                  className="ac-main"
                  title={a.outside === true ? STR.composer.attachOutsideTip : STR.composer.attachOpenTip.replace("{path}", a.path)}
                  onClick={() => {
                    const rel = relInWorkspace(wsPath, a.path);
                    if (rel !== null) {
                      void window.agent.workspacePathAction(rel, "open").catch(() => undefined);
                    } else {
                      // 项目外：打开可能危险，只显示位置（revealInFinder）。
                      void window.agent.revealInFinder(a.path).catch(() => undefined);
                    }
                  }}
                >
                  <span className="ac-ico" aria-hidden="true">
                    <AttachIcon path={a.path} kind={a.kind} />
                  </span>
                  <span className="ac-name">{baseNameOf(a.path)}</span>
                  {a.size !== undefined && <span className="ac-size num">{STR.composer.fileSize.replace("{n}", formatSize(a.size))}</span>}
                  {!inWorkspace(a.path) && (
                    <span className="ac-shield" title={STR.composer.attachOutsideTip}><Shield size={10} /></span>
                  )}
                </button>
                <button
                  type="button"
                  className="x"
                  aria-label={STR.composer.attachRemove.replace("{path}", a.path)}
                  onClick={() => { setAttachments((prev) => prev.filter((_, j) => j !== i)); }}
                ><X size={10} /></button>
              </span>
            ))}
          </div>
        )}
        <div className="composer-line">
          <div className="row2">
          <div className="composer-text-stack">
          {slashCmd !== null && (
            <div className="composer-mirror" aria-hidden="true">
              <span className="composer-cmd">{slashCmd.token}</span>
              {slashCmd.rest}
            </div>
          )}
          <textarea
            className={slashCmd !== null ? "mirrored" : undefined}
            data-composer-input="true"
            ref={taRef}
            rows={1}
            value={text}
            disabled={disabled}
            placeholder={
              suggesting ? STR.composer.placeholderSuggesting       // 想下一条加载态（Tab 出手中）
              : disabled && props.disabledReason === "gate" ? STR.composer.placeholderGate
              : disabled && props.disabledReason === "queue" ? STR.composer.placeholderQueue
              : disabled && props.disabledReason === "session" ? STR.composer.placeholderSession
              : disabled && props.disabledReason === "creating" ? STR.composer.placeholderCreating
              : disabled && props.running ? STR.composer.placeholderGate
              : disabled ? STR.composer.placeholderCreating
              : props.stopped ? STR.composer.placeholderStopped
              : props.running ? STR.composer.queuePlaceholder // 排队语义明说（2026-11-04 业主截图，撤销旧「不摆常驻提示」裁）
              : props.activeId !== null ? STR.composer.placeholderChat
              : props.desktopMode === "cairn" ? STR.composer.placeholderCairn
              : STR.composer.placeholder
            }
            aria-label={STR.composer.inputAria}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              histIndexRef.current = -1; // 一动笔就退出历史浏览
              if (suggestNote !== null) setSuggestNote(null); // 一动笔，旧提示即撤（不留过期文案）
              refreshMention(v, e.target.selectionStart ?? v.length);
            }}
            onClick={(e) => { refreshMention(text, (e.target as HTMLTextAreaElement).selectionStart ?? text.length); }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onPaste={(e) => {
              // P2-3：剪贴板带文件（截图/复制的文件）才接管；纯文本粘贴不劫持。
              const files = Array.from(e.clipboardData?.files ?? []);
              if (files.length === 0) return;
              e.preventDefault();
              attachFromFiles(files);
            }}
            onKeyDown={(e) => {
              // IME 组字守卫（2026-10-28）：组字途中的一次回车**归 IME**，应用不消费。
              // 此前只有"发送"那条路径有守卫；斜杠/@菜单的 Enter 分支没有 ⇒ 拼音组字
              // 期间按 Enter 会把正在写的字改写成 `/compact `（真机复现，见 PROGRESS
              // 第 749 页）。守卫口径统一走 `ime.ts` 一处，三条 Enter 路径共用。
              if (e.key === "Enter" && isCompositionEnter(e, composing)) return;
              // Esc 先收浮层（2026-10-18）：斜杠/mention 开着时 Esc 只关菜单，不动草稿。
              // 不依赖“有命中”——加载中/零命中的 mention 也要能 Esc 掉。
              if (e.key === "Escape") {
                if (slashHits.length > 0) { e.preventDefault(); setMenuDismissed("slash"); return; }
                if (mentionVisible) { e.preventDefault(); setMention(null); setMenuDismissed("mention"); return; }
              }
              // 斜杠菜单键盘选中（2026-10-18）：↑↓ 移动，⏎/Tab 填入；Enter 不再直发整段 "/x"。
              if (slashHits.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashActive((i) => (i + 1) % slashHits.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashActive((i) => (i - 1 + slashHits.length) % slashHits.length);
                  return;
                }
                if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                  e.preventDefault();
                  chooseSlash(slashHits[Math.min(slashActive, slashHits.length - 1)]!);
                  return;
                }
              }
              // @mention 菜单开着时先吃导航键（↑↓ 选项 / Enter 或 Tab 引用 / Esc 关）——Enter 不发送。
              if (mentionVisible && mentionList.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMention({ ...mention, active: (mention.active + 1) % mentionList.length });
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMention({ ...mention, active: (mention.active - 1 + mentionList.length) % mentionList.length });
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  chooseMention(mentionList[Math.min(mention.active, mentionList.length - 1)]!);
                  return;
                }
              }
              // ↑/↓ 已发提示历史（2026-10-18）：空输入框按 ↑ 取上一条；↓ 往回走，走到底回空。
              // 只在空输入框或正在翻历史时接管，不抢多行草稿里的光标移动；菜单开着时上面的块先吃。
              const hist = historyRef.current.get(draftKeyRef.current) ?? [];
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (text === "" || histIndexRef.current >= 0)) {
                if (e.key === "ArrowUp" && hist.length > 0) {
                  e.preventDefault();
                  const next = Math.min(histIndexRef.current + 1, hist.length - 1);
                  histIndexRef.current = next;
                  setText(hist[next]!);
                  requestAnimationFrame(autoResize);
                  return;
                }
                if (e.key === "ArrowDown" && histIndexRef.current >= 0) {
                  e.preventDefault();
                  const next = histIndexRef.current - 1;
                  histIndexRef.current = next;
                  setText(next < 0 ? "" : hist[next]!);
                  requestAnimationFrame(autoResize);
                  return;
                }
              }
              // ⌘./Ctrl+. = 停止生成（P2-2：先在 Composer 通道挂通；统一快捷键表 P3-3 落）。
              if ((e.metaKey || e.ctrlKey) && e.key === ".") {
                if (props.running) {
                  e.preventDefault();
                  props.onCancel();
                }
                return;
              }
              // 想下一条（第二十四遍·业主 22.02 裁）：空输入框 + 空闲 + 有接线 ⇒ Tab 单发一次
              // 上下文建议（只填不发；Shift+Tab 不劫持——反向焦点照走；加载中再按 Tab 是静默等待）。
              if (props.onSuggestNext !== undefined && e.key === "Tab" && !e.shiftKey && !disabled && !props.running && text === "") {
                e.preventDefault();
                if (suggesting) return;
                const onSuggest = props.onSuggestNext;
                setSuggestNote(null);
                setSuggesting(true);
                const my = ++suggestSeq.current;
                void onSuggest().then((r) => {
                  if (suggestSeq.current !== my) return; // 已切会话：结果作废（不能填进新会话）
                  setSuggesting(false);
                  if (r.ok) {
                    setText((cur) => (cur === "" ? r.text : cur)); // 拉回时用户已敲字 ⇒ 不覆盖
                    requestAnimationFrame(autoResize);
                    taRef.current?.focus();
                  } else {
                    setSuggestNote(r.hint); // 失败 fail-visible（分类文案来自 main）
                  }
                }).catch((err: unknown) => {
                  if (suggestSeq.current !== my) return;
                  setSuggesting(false);
                  const brief = err instanceof Error ? err.message : String(err);
                  setSuggestNote(STR.composer.suggestionFail.replace("{brief}", brief.slice(0, 60)));
                });
                return;
              }
              if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
              if (composing.current) return;
              e.preventDefault();
              submit(e.metaKey || e.ctrlKey ? "queue" : undefined);
            }}
          />
          {/* 排队提示（2026-12-22 参考版式）：空框 + 运行中时与占位文案同格的一行「⌘↵ 排队」。
              占位文案（queuePlaceholder）仍是 textarea 的真 placeholder，只是同格被这行盖住。 */}
          {showQueueHint && (
            <div className="cc-queue-hint" aria-hidden="true">
              <span className="cc-queue-keys">{STR.composer.queueInlineKeys}</span>
              <span className="cc-queue-text">{STR.composer.queueInlineHint}</span>
            </div>
          )}
          </div>
          {suggestArmed && (
            <span className="suggest-kbd" title={STR.composer.suggestionKbdTip} aria-hidden="true">Tab</span>
          )}
          {suggestNote !== null && (
            <div className="suggest-note" role="status">{suggestNote}</div>
          )}
        </div>
          {/* ＋附件（RunRequest.attachments）：四入口零路径手输——上传文件…/添加文件夹…/粘贴截图（⌘V）/引用最近文件。 */}
          <div className="attach-slot" ref={attachWrapRef} onKeyDown={attachKeys}>
            <button
              className="attach-btn"
              title={STR.composer.attachTitle}
              aria-label={STR.composer.attachTitle}
              aria-haspopup="menu"
              aria-expanded={menu === "attach"}
              disabled={disabled}
              onClick={() => { setPlusInitialSub(null); setAttachOpen(menu !== "attach"); }}
            ><Plus size={21} /></button>
            <ComposerAttachMenu
              open={menu === "attach"}
              mode={props.mode}
              onModeChange={props.onModeChange}
              skills={props.skills ?? []}
              commands={props.commands ?? []}
              initialSub={plusInitialSub}
              {...(props.onOpenPlugins !== undefined ? { onOpenPlugins: props.onOpenPlugins } : {})}
              onInsertSkill={insertSkill}
              onClose={closeMenu}
              onAddToken={addToken}
              {...(props.onPickFiles !== undefined ? { onPickFiles: props.onPickFiles } : {})}
              inWorkspace={inWorkspace}
              addAttachment={addAttachment}
              anchorRef={attachWrapRef}
            />
          </div>
          <div className="send-actions">
          {showQueueButton(props.running, canSend) && (
            <>
            <button
              className="send-btn queue"
              aria-label={STR.composer.queueAria}
              title={STR.composer.queueTitle}
              onClick={() => { submit("queue"); }}
            >
              <ListPlus size={17} />
            </button>
            {attachments.length === 0 && <button className="send-btn steer" aria-label={STR.composer.steer} title={STR.composer.steer} onClick={() => submit()}><CornerDownLeft size={16} /></button>}
            <button className="interrupt-btn" onClick={() => submit("interrupt")}><CircleStop size={15} />{STR.composer.interrupt}</button>
            </>
          )}
          {props.running ? (
            <button className="send-btn stop" aria-label={STR.composer.stopAria} title={STR.composer.stopTitle} onClick={props.onCancel}>
              <Square size={12} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button className="send-btn" aria-label={STR.composer.sendAria} title={STR.composer.sendTitle} disabled={!canSend} onClick={() => { submit(); }}>
              <ArrowUp size={21} />
            </button>
          )}
          </div>
        </div>
      </div>
      <div className="row3">
        {props.project ?? (props.projectLabel && (
          <button type="button" className="workspace-info" title={props.workspacePath ?? undefined}
            aria-label={STR.workProduct.reveal} onClick={props.onRevealWorkspace} disabled={!props.onRevealWorkspace}>
            <Folder size={15} /><span>{middleTruncate(props.projectLabel, 18)}</span>
          </button>
        ))}
        {props.desktopMode === "code" && (
          <LocalEnvMenu
            branch={props.branch ?? null}
            isGitRepo={props.isGitRepo === true}
            isolated={props.isolated === true}
            canToggleWorktree={props.activeId !== null && props.workspacePath !== null && props.onToggleWorktree !== undefined}
            worktreeTip={props.onToggleWorktree !== undefined ? STR.empty.isolatedTree : STR.empty.isolatedNeedSession}
            {...(props.onToggleWorktree !== undefined ? { onToggleWorktree: props.onToggleWorktree } : {})}
            open={overlayLayer === "env"}
            onOpenChange={setEnvOpen}
          />
        )}
        {/* 分支条（2026-12-22 参考版式）：与项目名同排，中段省略（`worktre...kernel-opt`）；
            真实分支名只进 title——两条长名同排会先把输入区挤变形。 */}
        {props.desktopMode === "code" && props.branch !== undefined && props.branch !== null && props.branch !== "" && (
          <span className="workspace-info strip-branch" title={props.branch}>
            <GitBranch size={15} aria-hidden="true" />
            <span>{middleTruncate(props.branch, 22)}</span>
          </span>
        )}
        <span className="spacer" />
        <ModelPicker
            // 切会话重挂（2026-10-18）：模型菜单是 Composer 之外的局部开合状态，不重挂的话
            // 会悬在新会话上（真机：@/附件/权限菜单已收，模型搜索框还开着）。
            key={draftKey}
            infos={props.providerInfo ? [props.providerInfo] : []}
            value={props.pickerValue}
            disabled={disabled}
            running={props.running}
            onChange={props.onModelChange}
            {...(props.onOpenSettings !== undefined ? { onOpenSettings: props.onOpenSettings } : {})}
            {...(props.modelSessionOverride === true ? { sessionOverride: true } : {})}
            {...(props.onThinkingChange !== undefined
              ? {
                  thinking: props.thinking,
                  onThinkingChange: props.onThinkingChange,
                  thinkingSupported,
                }
              : {})}
            {...(props.configuredProviders !== undefined ? { configuredProviders: props.configuredProviders } : {})}
            openSeq={pickerOpenSeq}
            initialFocus={pickerFocus}
            onUserOpen={() => setPickerFocus(undefined)}
            // 开合由 Composer 的浮层槽持有（第 752 页）：模型菜单与用量环/附件/权限同带互斥，
            // 不许同屏叠放。
            open={overlayLayer === "model"}
            onOpenChange={setModelOpen}
            {...(props.desktopMode === "cairn" ? { plainMissing: true } : {})}
        />
        {!props.home && props.desktopMode !== "cairn" && <UsageMeter
            usage={props.usage}
            steps={props.steps}
            {...(props.ctxWindow !== undefined ? { ctxWindow: props.ctxWindow } : {})}
            events={props.events}
            open={menu === "meter"}
            onOpenChange={setMeterOpen}
            onCompact={props.onCompact}
          />}
      </div>
    </>
  );
}

// 思考档位词表随单芯片形态在 ModelPicker（THINKING_LEVELS）；此处 re-export 保持旧 import 可用。
export { THINKING_LEVELS };
