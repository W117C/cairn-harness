// 设置页正文四段（批 6 · 总纲阶段 3-1/3-2 + 细则 §六）——SettingsPanel 只做壳，正文全在这里：
//   GeneralSection      外观（主题 3 选项卡带小预览图）/ 语言 / 快捷键（Ctrl+Tab）
//   ProviderSection     当前通道与密钥 / 联网搜索（状态点 + 一句话 + 去配置 + 查看详情折叠）/
//                       自定义接口 / 识图能力（2026-10-16 v12 导入诊断批补的第四卡）
//   PermissionsSection  四档 OptionCard（auto / full-access = danger + 警示行）/ 网络只读行
//                       （方案开关 2026-11-03 撤下：是否先出方案由 agent 自判，不再由用户武装）
//   AboutSection        版本 / 更新 / 诊断信息折叠区（术语收容所）
// 纯函数资产（panelPatch / providerStatusLabel(由 providerStatusParts 拼回) / searchCapabilityLabel /
// SEARCH_CONFIG_HINT / defaultKeyProvider / PANEL_PROVIDER_KINDS / providerNeedsKey）随迁至本文件——
// SettingsPanel 重导出保旧 import 面（settings-panel.test 判卷锚不动）。
// 2026-10-16（模型/通道页重做）：控件走 settings-ui 的 Field（36px/8px/四态）、徽章走 Badge、
// 状态走 StatusDot；旧 sp-key-row / sp-key-chip 一族随重做下架（判卷钉已同步改名点名）。
import { useEffect, useState } from "react";
import type { MutableRefObject } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Plus, TriangleAlert } from "lucide-react";
import type { AppSettings, PermissionMode } from "../../../../../src/main/ipc-protocol";
import { selectablePermissionMode } from "../../../../../src/permissions/modes";
import type { TextSizeSetting, UiSizeSetting } from "../../../../../src/main/settings";
import { Badge, Banner, Field, OptionCard, SettingsSection, SettingsRow, StatusDot } from "./settings-ui";
import { Switch } from "./Switch";
import { ConfirmDialog } from "./ConfirmDialog";
import { permissionConfirmCopy } from "./PermissionMenu";
import { CustomProviderForm } from "./CustomProviderForm";
import { LspStatusRow } from "./settings/LspStatusRow";
import { STR } from "../strings";
import { isCompositionEnter } from "../ime";

/** patch 白名单：UI 只放行这五键，不透传任意 patch。
 *  locale 进白名单修的是实测缺陷：下拉框选了 English、后端也白名单放行，但 panelPatch 把它丢了
 *  ⇒ 显示"已保存"而选项没落库（同族形态：视图说成功、事实没发生）。
 *  方案默认值键出列（2026-11-03 业主）：方案模式不再由用户武装，agent 自判。 */
export const PANEL_PATCH_KEYS = ["provider", "model", "mode", "theme", "locale"] as const;

export function panelPatch(patch: Record<string, unknown>): Partial<AppSettings> {
  const out: Partial<AppSettings> = {};
  for (const key of PANEL_PATCH_KEYS) {
    const value = patch[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** provider 选项集（同形再推导：settings.ts 拖 node:fs，不能进 renderer bundle；
 *  与 settings.PROVIDER_KINDS 的逐位等值由 settings-panel.test 对账钉死）。 */
export const PANEL_PROVIDER_KINDS: readonly string[] = ["demo", "glm", "openai", "anthropic", "gemini", "deepseek"];

/** 该 provider 是否需要 key（demo 免；未知一律按要 key 判——fail-visible 而不是当 demo 放行）。 */
export function providerNeedsKey(kind: string): boolean {
  return kind !== "demo";
}

/** key 表单的缺省 provider：优先 DeepSeek（v1.0.0 主通道），否则选项集里第一个需要 key 的。
 *  修复实测缺陷：初值曾写死 "deepseek"，而选项集里根本没有它（干净注册表下后端白名单直接拒收）
 *  ——用户不主动重选就第一次保存必失败。缺省值必须从同一张选项集里推导。 */
export function defaultKeyProvider(kinds: readonly string[] = PANEL_PROVIDER_KINDS): string {
  if (kinds.includes("deepseek") && providerNeedsKey("deepseek")) return "deepseek";
  return kinds.find((k) => providerNeedsKey(k)) ?? kinds[0] ?? "";
}

/** 凭据段状态三件（2026-10-16 模型/通道页重做）：已存 key 由徽章承担（line 不重复摆字）、
 *  env 提示走提示色小字位；safeStorage 不可用 = warn（danger 色），拒存口径照旧不虚报。 */
export interface ProviderStatusParts {
  /** 状态行（已存 key 时为空串——徽章已表达）。 */
  line: string;
  /** 已存 key 清单（徽章数据源）；安全存储不可用时为空。 */
  stored: string[];
  /** 「检测到环境变量，将优先使用」；无则 null。 */
  envHint: string | null;
  tone: "ok" | "warn";
}

export function providerStatusParts(status: { available: boolean; stored: string[]; envActive: boolean }): ProviderStatusParts {
  if (!status.available) {
    return { line: "安全存储不可用：key 无法保存（fail-closed，不落明文）", stored: [], envHint: null, tone: "warn" };
  }
  const envHint = status.envActive ? "检测到环境变量，将优先使用" : null;
  if (status.stored.length === 0) return { line: "尚未存储任何 key", stored: [], envHint, tone: "ok" };
  return { line: "", stored: [...status.stored], envHint, tone: "ok" };
}

/** 凭据段状态行（三态文案唯一出口；由 providerStatusParts 拼回——对外字符串逐字不变）。
 *  批 6（细则 §六）：env 优先规则改一行通俗说明「检测到环境变量，将优先使用」。 */
export function providerStatusLabel(status: { available: boolean; stored: string[]; envActive: boolean }): string {
  const parts = providerStatusParts(status);
  if (!status.available) return parts.line;
  const base = parts.stored.length === 0 ? parts.line : `已存 key：${parts.stored.join("、")}`;
  return parts.envHint !== null ? `${base}；${parts.envHint}` : base;
}

/** 搜索能力状态行（三态文案唯一出口；口径同 CLI --doctor 的 search 那一格）。
 *
 *  为什么值得在设置页占一行：`web_search` 没配端点时**整族不注入**（规格面与执行面同时摘），
 *  模型于是会说「我没有检索能力」。这句话对，但用户此前无从知道原因——doctor 只有 CLI 输出，
 *  桌面端没有那个面。结果是一个**配置缺口被体验成模型缺陷**。
 *  这一行把「没配」说成一句可执行的话，而不是让用户猜。 */
export function searchCapabilityLabel(cap: {
  search: { kind: "unset" } | { kind: "ok" } | { kind: "broken"; message: string };
  searchEndpoint?: string;
}): string {
  if (cap.search.kind === "ok") {
    return cap.searchEndpoint !== undefined ? `联网搜索已配（${cap.searchEndpoint}）` : "联网搜索已配";
  }
  if (cap.search.kind === "unset") {
    return "联网搜索未配：web_search 工具不会出现，模型只能说「我没有检索能力」";
  }
  return `.agent/config.json 解析失败：${cap.search.message}（web_search 同样不注入）`;
}

/** 未配搜索端点时的那句配法。单独一行常量而不是 JSX 里拼 JSON：
 *  JSX 转义出来的引号形状没人读得懂，而这句话是要用户照抄的。 */
export const SEARCH_CONFIG_HINT =
  "工作区 .agent/config.json 里加 \"search\": { \"endpoint\": \"https://searx.example/search?q={query}&format=json\" }（endpoint 必须含 {query} 占位符）";

/** 识图能力状态行（三态，与 `searchCapabilityLabel` 同一形状的理由）。
 *
 *  2026-10-16 读数：`cn:hy3` 没声明 image 模态，而 render_image 渲出来的图照样进请求体。
 *  于是「工具调用成功」被读成「模型看得懂这张图」——两件事必须分开摆。
 *  三态：declared（配置里声明了 image 模态，仍是配置侧事实，不是上游实测）/
 *  undeclared（没声明 ⇒ 按不支持处理）/ unverified（连选中模型都取不到，不猜）。 */
export function visionCapabilityLabel(cap: {
  vision: { state: "declared" | "undeclared" | "unverified"; modelId: string | null; declaredModalities: readonly string[] };
}): string {
  const v = cap.vision;
  if (v.state === "declared") {
    return `${v.modelId ?? "当前模型"} 已声明支持图片输入；尚未验证实际效果。`;
  }
  if (v.state === "undeclared") {
    const hasModelId = v.modelId !== undefined && v.modelId !== null && v.modelId !== "";
    return `${hasModelId ? `${v.modelId} ` : "当前模型"}未声明支持图片输入，图片理解能力尚未确认。`;
  }
  return "未验证，暂时无法读取当前模型。";
}

// ── 通用段（外观 / 语言 / 快捷键）────────────────────────────────────────

const THEME_OPTIONS: readonly { id: AppSettings["theme"]; label: string }[] = [
  { id: "system", label: "跟随系统" },
  { id: "light", label: "亮" },
  { id: "dark", label: "暗" },
];

/** 字号三档（2026-10-18）。id 与 tokens.css 的 `html[data-text-size=…]` 逐字对应；
 *  预览字「A」的字号随档变化，让用户在点下去之前就看见差别（不靠猜）。 */
const TEXT_SIZE_OPTIONS: readonly { id: TextSizeSetting; label: string }[] = [
  { id: "sm", label: "小" },
  { id: "md", label: "标准" },
  { id: "lg", label: "大" },
];

/** 组件尺寸五档（2026-10-20 · 双轴变体的尺寸轴，销 G2）。
 *  依据 Claude 实测 data-step="1…5"（step2 = 缺省 = --size-scale 1，step4 = comfortable 密度）。
 *  id 与 tokens.css 的 `html[data-ui-size="…"]` 逐字对应。 */
const UI_SIZE_OPTIONS: readonly { id: UiSizeSetting; label: string }[] = [
  { id: "1", label: "紧凑" },
  { id: "2", label: "标准" },
  { id: "3", label: "宽松" },
  { id: "4", label: "舒适" },
  { id: "5", label: "超大" },
];

export function GeneralSection(props: {
  settings: AppSettings;
  /** 当前字号档（App 的 live state——与 settings.textSize 同源，但保存后立刻回灌）。 */
  textSize: TextSizeSetting;
  onSave: (patch: Record<string, unknown>) => void;
  /** Ctrl+Tab 走单键直调通道（不入 panelPatch 白名单）。 */
  onCtrlTab: (next: boolean) => void;
  /** 字号档同样走单键直调（不入 panelPatch 白名单；理由同 onCtrlTab）。 */
  onTextSize: (next: TextSizeSetting) => void;
  /** 2026-10-20：组件尺寸档（尺寸轴）；同样走单键直调，理由同上。 */
  uiSize: UiSizeSetting;
  onUiSize: (next: UiSizeSetting) => void;
  onWindowVibrancy: (next: boolean) => void;
  /** 完成通知开关（同样走单键直调：panelPatch 白名单不动）。 */
  onNotify: (next: boolean) => void;
}): React.JSX.Element {
  return (
    <>
      <SettingsSection title="外观">
        <SettingsRow label="主题">
          <div className="theme-opts" role="radiogroup" aria-label="主题">
            {THEME_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.settings.theme === t.id}
                className={"theme-opt" + (props.settings.theme === t.id ? " on" : "")}
                onClick={() => props.onSave({ theme: t.id })}
              >
                {/* 2026-10-24 业主：不要色块小预览——主题选择就是三个词，文字直给。 */}
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label="文字大小">
          <div className="theme-opts" role="radiogroup" aria-label="文字大小">
            {TEXT_SIZE_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.textSize === t.id}
                className={"theme-opt" + (props.textSize === t.id ? " on" : "")}
                onClick={() => props.onTextSize(t.id)}
              >
                <span className="ts-thumb" data-ts={t.id} aria-hidden="true">A</span>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label="界面密度">
          <div className="theme-opts" role="radiogroup" aria-label="界面密度">
            {UI_SIZE_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.uiSize === t.id}
                className={"theme-opt" + (props.uiSize === t.id ? " on" : "")}
                onClick={() => props.onUiSize(t.id)}
              >
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label="窗口材质" desc="改动需重启窗口。">
          <Switch
            label="窗口材质"
            checked={props.settings.windowVibrancy === true}
            onChange={props.onWindowVibrancy}
            onText="开"
            offText="关"
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="使用习惯">
        {/* 次级说明不再复述控件已经说的话：语言值就摆在右侧（只有一项），
            快捷键表里另有「⌘⇧] / ⌘⇧[」一行，这里再写一遍是同一屏的第二处。 */}
        <SettingsRow label="界面语言">
          <span className="ss-static">中文（简体）</span>
        </SettingsRow>
        <SettingsRow label="任务完成时通知" desc="点击通知回到该会话。">
          <Switch
            label="任务完成时通知"
            checked={props.settings.notifyOnComplete !== false}
            onChange={props.onNotify}
            onText="开"
            offText="关"
          />
        </SettingsRow>
        <SettingsRow label="Ctrl+Tab 切会话">
          <Switch
            label="Ctrl+Tab 切会话"
            checked={props.settings.ctrlTabCycle}
            onChange={props.onCtrlTab}
            onText="开"
            offText="关"
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

// ── 模型与服务商 三段（当前通道与密钥 / 联网搜索 / 自定义接口）──────────

/** 供应商显示名（2026-10-24 参照 Codex 供应商页的左列表）：kind id 是机器名，界面上给人话。 */
const PROVIDER_LABELS: Record<string, string> = {
  demo: "Demo",
  glm: "智谱 GLM",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  deepseek: "DeepSeek",
};

export interface DefaultModelMenuGroup {
  id: string;
  label: string;
  custom: boolean;
  configured: boolean;
  models: { id: string; provider: string; label: string }[];
}

export function defaultModelMenuGroups(
  providers: readonly { id: string; label: string; custom: boolean }[],
  models: readonly { id: string; provider: string; model?: string }[],
  isConfigured: (providerId: string) => boolean,
): { ready: DefaultModelMenuGroup[]; unconfigured: DefaultModelMenuGroup[] } {
  const ready: DefaultModelMenuGroup[] = [];
  const unconfigured: DefaultModelMenuGroup[] = [];
  for (const p of providers) {
    const list = models
      .filter((m) => m.provider === p.id)
      .map((m) => ({ id: m.id, provider: m.provider, label: m.model ?? m.id }));
    if (list.length === 0) continue;
    const group: DefaultModelMenuGroup = {
      id: p.id,
      label: PROVIDER_LABELS[p.id] ?? p.label,
      custom: p.custom,
      configured: isConfigured(p.id),
      models: list,
    };
    if (group.configured) ready.push(group);
    else unconfigured.push(group);
  }
  return { ready, unconfigured };
}

export function ProviderSection(props: {
  settings: AppSettings | null;
  status: { available: boolean; stored: string[]; envActive: boolean; envProviders?: string[] };
  /** 已知供应商清单（内置 + 已装自定义）——来自 getProviderInfo，不再写死四个。 */
  providers: readonly { id: string; label: string; custom: boolean }[];
  /** 全量真模型（按 provider 归数给自定义供应商的详情用）。 */
  models: readonly { id: string; provider: string; model?: string }[];
  modelId: string | null;
  onModelChange: (provider: string, model: string) => void;
  /** 能力读数只消费 search/searchEndpoint/vision 三格（结构子集，同 searchCapabilityLabel 的口径）。
   *  vision 是 2026-10-16 加的：把「模型声明了图片输入」与「上游真的看得懂」分开——
     *  前者是配置事实，后者要带凭据实测，而后者今天一次都没有做过。 */
  cap: { search: { kind: "unset" } | { kind: "ok" } | { kind: "broken"; message: string }; searchEndpoint?: string;
    vision: { state: "declared" | "undeclared" | "unverified"; modelId: string | null; declaredModalities: readonly string[] } } | null;
  keyProvider: string;
  onKeyProviderChange: (p: string) => void;
  keyInputRef: MutableRefObject<HTMLInputElement | null>;
  busy: boolean;
  onSaveKey: () => void;
  onDeleteKey: (p: string) => void;
  checkMsg: { tone: "wait" | "ok" | "err"; text: string; hint?: string } | null;
  onCheck: () => void;
  onCustomSaved: () => void;
  /** 直接进入可填写和测试的联网设置。 */
  onOpenSearch: () => void;
}): React.JSX.Element {
  const provider = props.settings?.provider ?? "—";
  // 分区头给人话名字（DeepSeek），不印配置里的机器 id（deepseek）；未登记才回落原值。
  const providerLabel = props.providers.find((p) => p.id === provider)?.label ?? provider;
  const visionModel = props.models.find((m) => m.id === props.cap?.vision.modelId)?.model;
  const configured = (id: string) => props.status.stored.includes(id) || props.status.envProviders?.includes(id) === true;
  const statusParts = providerStatusParts({
    ...props.status,
    stored: props.status.stored.filter((id) => id === props.keyProvider),
    envActive: props.status.envProviders?.includes(props.keyProvider) ?? props.status.envActive,
  });
  // 换选中的供应商即清空 key 输入框：输入框里残留的是**上一个通道**的半截输入，留着必出错。
  useEffect(() => {
    if (props.keyInputRef.current !== null) props.keyInputRef.current.value = "";
  }, [props.keyProvider, props.keyInputRef]);
  // 自定义供应商的选中态：点列表里的自定义行 = 在右详情**就地编辑**（表单预填，同名覆盖）。
  const [customSelId, setCustomSelId] = useState<string | null>(null);
  const customs = props.providers.filter((p) => p.custom);
  const activeCustom = customSelId !== null && customs.some((p) => p.id === customSelId) ? customSelId : null;
  // 新增模式：点「添加供应商」= 详情里出一张空白自定义表单（原独立卡合并进详情，2026-10-24 业主）。
  const [addMode, setAddMode] = useState(false);
  // 已装自定义供应商的预填数据（编辑表单的回填源；不含 key 明文）。
  const [customEntries, setCustomEntries] = useState<readonly { id: string; label: string; protocol: string; baseURL: string; apiKeyEnv: string; modelIds: readonly string[] }[]>([]);
  useEffect(() => {
    if (activeCustom === null && !addMode) return;
    void window.agent.providerCustomList().then((r) => { if (r.ok) setCustomEntries(r.entries); }).catch(() => undefined);
  }, [activeCustom, addMode, props.onCustomSaved]);
  const editingEntry = activeCustom !== null ? customEntries.find((e) => e.id === activeCustom) ?? null : null;
  const modelGroups = defaultModelMenuGroups(props.providers, props.models, configured);
  const currentModel = props.modelId !== null && props.modelId !== ""
    ? props.models.find((m) => m.id === props.modelId) ?? null
    : null;
  const currentModelLabel = currentModel !== null ? (currentModel.model ?? currentModel.id) : "演示模式";
  const currentModelProviderLabel = currentModel !== null
    ? (PROVIDER_LABELS[currentModel.provider] ?? props.providers.find((p) => p.id === currentModel.provider)?.label ?? currentModel.provider)
    : null;
  return (
    <>
      <SettingsSection title="当前通道与密钥" hint={`${provider === "demo" ? "演示模式" : providerLabel} · 下次发送生效`}>
        <SettingsRow label="新对话的默认模型">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="ss-model-trigger"
                aria-label="默认模型"
                aria-haspopup="menu"
                disabled={props.busy || !props.settings || !props.models.length}
              >
                <span className="ss-model-trigger-name">{currentModelLabel}</span>
                {currentModelProviderLabel !== null && <span className="ss-model-trigger-tag">{currentModelProviderLabel}</span>}
                <ChevronDown size={14} className="ss-model-trigger-caret" aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="pop-rd ss-model-pop" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
                <DropdownMenu.Item className="menu-item" onSelect={() => { props.onModelChange("demo", ""); }}>
                  <span className="mi-label">演示模式</span>
                  {currentModel === null && <Check size={14} className="mi-check" aria-hidden="true" />}
                </DropdownMenu.Item>
                {modelGroups.ready.map((group) => (
                  <DropdownMenu.Group key={group.id}>
                    <DropdownMenu.Separator className="menu-sep" />
                    <DropdownMenu.Label className="pop-label">{group.label}</DropdownMenu.Label>
                    {group.models.map((m) => (
                      <DropdownMenu.Item
                        key={m.id}
                        className="menu-item"
                        onSelect={() => { props.onModelChange(m.provider, m.id); }}
                      >
                        <span className="mi-label mono-k">{m.label}</span>
                        {currentModel?.id === m.id && <Check size={14} className="mi-check" aria-hidden="true" />}
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Group>
                ))}
                {modelGroups.unconfigured.length > 0 && (
                  <DropdownMenu.Group>
                    <DropdownMenu.Separator className="menu-sep" />
                    <DropdownMenu.Label className="pop-label">需配置密钥</DropdownMenu.Label>
                    {modelGroups.unconfigured.map((group) => (
                      <DropdownMenu.Item
                        key={group.id}
                        className="menu-item ss-model-unconf"
                        onSelect={() => {
                          if (group.custom) { setAddMode(false); setCustomSelId(group.id); }
                          else { setCustomSelId(null); setAddMode(false); props.onKeyProviderChange(group.id); }
                        }}
                      >
                        <span className="mi-label">{group.label}</span>
                        <span className="sub num">{`${String(group.models.length)} 个 · 去配置`}</span>
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Group>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </SettingsRow>
        <div className="pv-split">
          <div className="pv-list" role="group" aria-label="供应商">
            {(props.providers.filter((p) => !p.custom && providerNeedsKey(p.id))).map((p) => (
              <button
                key={p.id}
                className={"pv-item" + (!addMode && activeCustom === null && props.keyProvider === p.id ? " on" : "")}
                disabled={props.busy || props.checkMsg?.tone === "wait"}
                aria-pressed={!addMode && activeCustom === null && props.keyProvider === p.id}
                onClick={() => { setCustomSelId(null); setAddMode(false); props.onKeyProviderChange(p.id); }}
              >
                <StatusDot tone={configured(p.id) ? "ok" : "off"} />
                <span className="pv-item-name">{PROVIDER_LABELS[p.id] ?? p.label}</span>
                {props.settings?.provider === p.id && <span className="sp-tag">当前</span>}
              </button>
            ))}
            {customs.length > 0 && <div className="pv-list-label">自定义</div>}
            {customs.map((p) => (
              <button
                key={p.id}
                className={"pv-item" + (activeCustom === p.id ? " on" : "")}
                disabled={props.busy || props.checkMsg?.tone === "wait"}
                aria-pressed={activeCustom === p.id}
                onClick={() => { setAddMode(false); setCustomSelId(p.id); }}
              >
                <StatusDot tone={configured(p.id) ? "ok" : "off"} />
                <span className="pv-item-name">{p.label}</span>
                {props.settings?.provider === p.id && <span className="sp-tag">当前</span>}
              </button>
            ))}
            <button
              className={"pv-add" + (addMode ? " on" : "")}
              disabled={props.busy || props.checkMsg?.tone === "wait"}
              aria-pressed={addMode}
              onClick={() => { setCustomSelId(null); setAddMode(true); }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>添加供应商</span>
            </button>
          </div>
          <div className="pv-detail">
            {activeCustom !== null ? (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">{customs.find((p) => p.id === activeCustom)?.label ?? activeCustom}</span>
                </div>
                {/* 就地编辑：表单预填已存配置，保存按同名覆盖（2026-10-24 业主：两块合并）。
                    key = 编辑/新增分支各持独立实例——条件链同位复用会把上一家的预填带进新增表单。 */}
                {editingEntry === null ? (
                  <div className="ap-empty">正在读取配置…</div>
                ) : (
                  <CustomProviderForm key={`edit-${activeCustom}`} editing={editingEntry} onSaved={() => { props.onCustomSaved(); }} />
                )}
              </>
            ) : addMode ? (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">添加供应商</span>
                </div>
                <CustomProviderForm key="add" onSaved={() => { setAddMode(false); props.onCustomSaved(); }} />
              </>
            ) : (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">{PROVIDER_LABELS[props.keyProvider] ?? props.keyProvider}</span>
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={props.busy || !configured(props.keyProvider) || props.checkMsg?.tone === "wait"}
                    title={`向 ${props.keyProvider} 拉一次模型清单（不消耗模型额度）`}
                    onClick={props.onCheck}
                  >
                    检查连接
                  </button>
                </div>
                {/* key 写入本机 0600 文件，不走系统钥匙串。 */}
                <div className="ss-field-block">
                  <label className="ss-flabel" htmlFor="provider-api-key">API Key</label>
                  <div className="ss-frow">
                    <Field width="full">
                      <input id="provider-api-key" ref={props.keyInputRef} type="password" autoComplete="off" disabled={props.busy} aria-label="API key" placeholder={statusParts.stored.length ? "已保存，粘贴新密钥可替换" : "粘贴 API Key"} />
                    </Field>
                    <button className="mini-btn primary" disabled={props.busy || !props.status.available || props.checkMsg?.tone === "wait"} onClick={props.onSaveKey}>
                      {props.busy ? "保存中…" : "保存密钥"}
                    </button>
                  </div>
                </div>
                <div className="ss-key-status">
                  {statusParts.stored.map((p) => (
                    <Badge key={p} onRemove={() => props.onDeleteKey(p)} removeLabel={`删除 ${p} 的 key`}>密钥已保存</Badge>
                  ))}
                  {statusParts.line !== "" && !statusParts.envHint && (
                    <span className={"ss-hint" + (statusParts.tone === "warn" ? " err" : "")}>{props.status.available ? "尚未配置密钥" : "安全存储不可用，无法保存密钥。密钥不会写入明文文件。"}</span>
                  )}
                  {statusParts.envHint !== null && <span className="ss-hint tip">{statusParts.envHint}</span>}
                  {statusParts.envHint === null && (
                    <span className="ss-hint">当前明文保存在本机 0600 文件（provider-keys.local.json），不弹钥匙串。</span>
                  )}
                </div>
                {props.checkMsg !== null && (
                  <div className={`sp-note ${props.checkMsg.tone === "ok" ? "ok" : props.checkMsg.tone === "err" ? "err" : ""}`} role="status">
                    {props.checkMsg.text}
                    {props.checkMsg.hint !== undefined && <div className="sp-dim">{props.checkMsg.hint}</div>}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title="能力">
        <SettingsRow label="联网搜索">
          <div className="ss-search">
            <StatusDot tone={props.cap?.search.kind === "ok" ? "ok" : "off"} />
            <span className="ss-search-line">{props.cap === null ? "正在读取配置…" : props.cap.search.kind === "ok" ? "已配置默认搜索服务" : "全局未配置默认搜索（可在「联网搜索」按工作区设置）"}</span>
            <button type="button" className="mini-btn" onClick={props.onOpenSearch}>配置联网搜索</button>
          </div>
        </SettingsRow>
        {/* 识图能力（第 886 页改语法，不改口径）：三态原先是三种右列——一个「—」、
            一整条页面级 Banner、一句 desc 加一枚把句首词重复一遍的「已声明/未验证」药丸
            ⇒ 同一个「能力」分区里两行各说各的话。现在与上一行同一语法：
            状态点 + 状态句；未声明/未验证仍**可扫读**（琥珀点 + 风险墨），
            那句「调用成功 ≠ 看得懂」的原文一字未动。 */}
        <SettingsRow label="识图能力">
          <div className="ss-search">
            <StatusDot tone={props.cap === null ? "off" : props.cap.vision.state === "declared" ? "ok" : props.cap.vision.state === "undeclared" ? "warn" : "off"} />
            <span className="ss-search-line" data-warn={props.cap !== null && props.cap.vision.state !== "declared" ? "true" : undefined}>
              {props.cap === null ? "正在读取模型能力…" : visionCapabilityLabel({ vision: { ...props.cap.vision, modelId: visionModel ?? props.cap.vision.modelId } })}
            </span>
          </div>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

// ── 权限与安全段 ─────────────────────────────────────────────────────────

export const MODE_OPTIONS: readonly { id: PermissionMode; label: string; desc: string; warn?: string }[] = [
  { id: "read-only", label: "只读", desc: "写工具一律拒" },
  { id: "default", label: "需要审批", desc: "每次写 / 跑都出卡" },
  // 2026-11-03 业主：引导与自动两档文案重叠，合并成一个「智能审批」入口（持久化 id 仍是 auto）。
  // 它免的是"逐笔问写"，不是"什么都不问"：风险 ≥ high 的动作照样出卡。
  { id: "auto", label: "智能审批", desc: "低风险直接做，高风险出卡", warn: "不设逐笔防线——确认后果再开。" },
  // 2026-11-03 业主：完全允许 = 什么都允许。除评测判卷文件的冻结闸外，出网、方案门、
  // 禁止规则与风险线都不再拦（旧文案说"出网仍一次性批准"已作废）。
  { id: "full-access", label: "完全允许", desc: "不再出任何审批卡，出网与方案门也放行", warn: "最松档——风险线与 critical 也不再询问。确认你在受信任的仓库里。" },
];

export function PermissionsSection(props: {
  settings: AppSettings;
  onSave: (patch: Record<string, unknown>) => void;
}): React.JSX.Element {
  const [confirmMode, setConfirmMode] = useState<PermissionMode | null>(null);
  const requestMode = (id: PermissionMode): void => {
    if ((id === "auto" || id === "full-access") && props.settings.mode !== id) {
      setConfirmMode(id);
      return;
    }
    props.onSave({ mode: id });
  };
  const confirmCopy = confirmMode === null ? null : permissionConfirmCopy(confirmMode);
  return (
    <>
      <SettingsSection title="权限档" hint="修改后立即生效">
        <div className="ss-opt-list" role="radiogroup" aria-label="权限档">
          {MODE_OPTIONS.map((m) => (
            <OptionCard
              key={m.id}
              checked={selectablePermissionMode(props.settings.mode) === m.id}
              title={m.label}
              desc={m.desc}
              {...(m.warn !== undefined ? { danger: true, warn: m.warn } : {})}
              // 2026-11-02 真机：五档里「自动」和「完全允许」此前同样红描边，风险梯度读不出。
              // 自动 = 警告级（黄），完全允许 = 危险级（红），与权限菜单的档位色点口径一致。
              tone={m.id === "auto" ? "warn" : m.id === "full-access" ? "danger" : "normal"}
              onSelect={() => { requestMode(m.id); }}
            />
          ))}
        </div>
      </SettingsSection>
      {confirmMode !== null && confirmCopy !== null && (
        <ConfirmDialog
          title={confirmCopy.title}
          note={confirmCopy.desc}
          confirmLabel="确认切换"
          danger
          onClose={() => { setConfirmMode(null); }}
          onConfirm={() => { const m = confirmMode; setConfirmMode(null); props.onSave({ mode: m }); }}
        />
      )}

      <SettingsSection title="安全">
        {/* 方案模式（2026-11-03 业主）：是否先出方案由 agent 自判（提示词自判面 + 方案门写禁），
            这里不再有用户开关；设置存档里方案默认值的旧键只为读旧档兼容而保留。 */}
        <SettingsRow label="网络" desc="默认断网；除「完全允许」档外出网都要一次性批准（不记忆）。沙箱在 macOS 走 Seatbelt。">
          <span className="sp-tag">默认断网</span>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

// ── 高级段（2026-10-18：把一直在生效、却没有开关的字段摆出来）──────────────

/** 花费闸的两个数字字段：0 = 关（与 settings.ts 的缺省口径逐字一致）。
 *  校验放在这里而不是只靠后端：后端对非法值静默回退默认，界面必须先拦住并说清，
 *  否则用户输入 1e9 看到「已保存」实际存的是 0——「视图说成功、事实没发生」。 */
export function parseBudgetField(raw: string, max: number): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim();
  if (t === "") return { ok: true, value: 0 }; // 空 = 0 = 关（与缺省同义）
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: "要填一个不小于 0 的数字" };
  if (n > max) return { ok: false, error: `上限是 ${String(max)}` };
  return { ok: true, value: n };
}

/** 定时并发上限（1-8 的整数）：后端对非法值静默回退 2，界面必须先拦——否则用户改 0/12
 *  看到「已保存」，实际跑的是 2。与花费闸同一个理由：视图不许说成功而事实没发生。 */
export function parseCapField(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim();
  const n = Number(t);
  if (t === "" || !Number.isInteger(n) || n < 1 || n > 8) return { ok: false, error: "要填 1-8 的整数" };
  return { ok: true, value: n };
}

export function AdvancedSection(props: {
  settings: AppSettings;
  /** 单键直写（不走 panelPatch 白名单——那份白名单与其判卷口径保持原样；
   *  与 saveCtrlTab 同一条路：window.agent.setSettings({ [key]: value })）。 */
  onSaveKey: (key: string, value: boolean | number) => void;
}): React.JSX.Element {
  const [budgetErr, setBudgetErr] = useState<string | null>(null);
  const [priceErr, setPriceErr] = useState<string | null>(null);
  const [capErr, setCapErr] = useState<string | null>(null);
  const s = props.settings;
  return (
    <>
      <SettingsSection title={STR.advanced.memoryTitle}>
        <SettingsRow label={STR.advanced.autoMemory} desc={STR.advanced.autoMemoryDesc}>
          <Switch
            label={STR.advanced.autoMemory}
            checked={s.autoMemory}
            onChange={(next) => props.onSaveKey("autoMemory", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
        <SettingsRow label={STR.advanced.impactAnalysis} desc={STR.advanced.impactAnalysisDesc}>
          <Switch
            label={STR.advanced.impactAnalysis}
            checked={s.impactAnalysis}
            onChange={(next) => props.onSaveKey("impactAnalysis", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
        <SettingsRow label={STR.advanced.promptCache} desc={STR.advanced.promptCacheDesc}>
          <Switch
            label={STR.advanced.promptCache}
            checked={s.promptCache}
            onChange={(next) => props.onSaveKey("promptCache", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={STR.advanced.budgetTitle}>
        <SettingsRow label={STR.advanced.maxBudgetUsd} desc={STR.advanced.maxBudgetUsdDesc}>
          <div className="ss-inline">
            <Field width="sm">
              <input
                aria-label={STR.advanced.maxBudgetUsd}
                defaultValue={typeof s.maxBudgetUsd === "number" && Number.isFinite(s.maxBudgetUsd) ? String(s.maxBudgetUsd) : "0"}
                inputMode="decimal"
                onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={(e) => {
                  const r = parseBudgetField(e.target.value, 10000);
                  if (!r.ok) { setBudgetErr(r.error); return; }
                  setBudgetErr(null);
                  if (r.value !== s.maxBudgetUsd) props.onSaveKey("maxBudgetUsd", r.value);
                }}
              />
            </Field>
            {budgetErr !== null && <span className="ss-err">{budgetErr}</span>}
          </div>
        </SettingsRow>
        <SettingsRow label={STR.advanced.budgetPrice} desc={STR.advanced.budgetPriceDesc}>
          <div className="ss-inline">
            <Field width="sm">
              {/* 2026-11-02 真机：字段缺省时 `String(undefined)` 把字面 "undefined" 填进了输入框。
                  先判空再转串（0 是合法值，不能被省略）。 */}
              <input
                aria-label={STR.advanced.budgetPrice}
                defaultValue={typeof s.budgetPricePerMTok === "number" && Number.isFinite(s.budgetPricePerMTok)
                  ? String(s.budgetPricePerMTok)
                  : "0"}
                inputMode="decimal"
                onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={(e) => {
                  const r = parseBudgetField(e.target.value, 10000);
                  if (!r.ok) { setPriceErr(r.error); return; }
                  setPriceErr(null);
                  if (r.value !== s.budgetPricePerMTok) props.onSaveKey("budgetPricePerMTok", r.value);
                }}
              />
            </Field>
            {priceErr !== null && <span className="ss-err">{priceErr}</span>}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={STR.advanced.privacyTitle}>
        <SettingsRow label={STR.advanced.telemetry}>
          {/* 2026-11-02：Badge 的正文是 children（settings-ui.tsx:135），不是 text 属性。
              写成 text 时那个 prop 被丢掉 ⇒ 胶囊渲染成一片空白，判卷 settings-advanced-section
              第 57 条要的「未收集」在 DOM 里根本不存在（该条一直红）。 */}
          <Badge>未收集</Badge>
        </SettingsRow>
      </SettingsSection>

      {/* 2026-10-30 补账：这三个开关一直在生效却没有入口——子代理工具决定模型看不看得见三把工具，
          收束闸/返修直接改花钱与交付质量。默认值与 settings.ts 同源（不另抄）。 */}
      <SettingsSection title={STR.advanced.verifyTitle}>
        <SettingsRow label={STR.advanced.subagentTools} desc={STR.advanced.subagentToolsDesc}>
          <Switch
            label={STR.advanced.subagentTools}
            checked={s.subagentTools}
            onChange={(next) => props.onSaveKey("subagentTools", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
        <SettingsRow label={STR.advanced.autoVerify} desc={STR.advanced.autoVerifyDesc}>
          <Switch
            label={STR.advanced.autoVerify}
            checked={s.autoVerify}
            onChange={(next) => props.onSaveKey("autoVerify", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
        <SettingsRow label={STR.advanced.autoVerifyRepair} desc={STR.advanced.autoVerifyRepairDesc}>
          <Switch
            label={STR.advanced.autoVerifyRepair}
            checked={s.autoVerifyRepair}
            onChange={(next) => props.onSaveKey("autoVerifyRepair", next)}
            onText="开"
            offText="关"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={STR.advanced.lspTitle}>
        <LspStatusRow />
      </SettingsSection>

      <SettingsSection title={STR.advanced.scheduleTitle}>
        <SettingsRow label={STR.advanced.scheduleCap} desc={STR.advanced.scheduleCapDesc}>
          <div className="ss-inline">
            <Field width="sm">
              <input
                aria-label={STR.advanced.scheduleCap}
                defaultValue={typeof s.scheduleConcurrencyCap === "number" && Number.isFinite(s.scheduleConcurrencyCap) ? String(s.scheduleConcurrencyCap) : "1"}
                inputMode="numeric"
                onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={(e) => {
                  const r = parseCapField(e.target.value);
                  if (!r.ok) { setCapErr(r.error); return; }
                  setCapErr(null);
                  if (r.value !== s.scheduleConcurrencyCap) props.onSaveKey("scheduleConcurrencyCap", r.value);
                }}
              />
            </Field>
            {capErr !== null && <span className="ss-err">{capErr}</span>}
          </div>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

// ── 设置文件首读失败横幅（v26）─────────────────────────────────────────

/** 文件坏了不许静默用缺省：说清哪份文件、什么原因、怎么修。
 *  缺省（undefined / null）= 没有文件或读得动，不摆横幅（缺席 ≠ 失败）。
 *  不给「重新检查」按钮：主进程的设置缓存与首读结论都驻留在进程里，改盘后要重启才生效——
 *  摆一个点了没反应的按钮，比不摆更坏。 */
export function SettingsIssueBanner(props: {
  issue: { kind: string; message: string; path: string } | null | undefined;
  /** 真重读盘（设置页传 `window.agent.reloadSettings`）；缺省不摆按钮（SSR / 旧调用面零行为）。 */
  onReload?: () => void;
  reloading?: boolean;
}): React.JSX.Element | null {
  if (props.issue === null || props.issue === undefined) return null;
  return (
    <Banner
      tone="warn"
      icon={<TriangleAlert size={13} />}
      details={
        <>
          <p>{props.issue.path}</p>
          <p>{props.issue.message}</p>
        </>
      }
    >
      {props.onReload === undefined
        ? "设置文件未生效：当前按缺省设置运行。修好或删除它，再重新打开 Cairn。"
        : "设置文件未生效：当前按缺省设置运行。修好或删除它，然后点「重新读取」。"}
      {props.onReload !== undefined && (
        <button
          type="button"
          className="mini-btn ss-banner-action"
          disabled={props.reloading === true}
          onClick={props.onReload}
        >
          {props.reloading === true ? "正在读取…" : "重新读取"}
        </button>
      )}
    </Banner>
  );
}

export {
  DIAGNOSTICS_TEXT,
  licenseLabel,
  licenseExpiryHint,
  DoctorResultView,
  AboutSection,
  ShortcutsSection,
} from "./settings/AboutSection";
export { McpSection, mcpDraftFrom, mcpDraftPayload, MCP_EMPTY_DRAFT, type McpDraft } from "./settings/McpSection";
export { HooksSection } from "./settings/HooksSection";
