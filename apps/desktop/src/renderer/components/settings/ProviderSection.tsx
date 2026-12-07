// 模型与 Provider 段（第 1072 页从 settings-sections.tsx 按区拆分）——当前通道与密钥 / 能力两分区。
// 私有 PROVIDER_LABELS 随段走；纯函数资产（providerStatusParts / providerNeedsKey / visionCapabilityLabel）
// 从叶子模块 ./provider-assets 读（不 import monolith，无回流环）；monolith 重导出保旧 import 面。
import { useEffect, useId, useMemo, useState } from "react";
import type { MutableRefObject } from "react";
import { Plus } from "lucide-react";
import type { AppSettings, ProviderCustomListBroken } from "../../../../../../src/main/ipc-protocol";
import { Badge, StatusDot } from "../settings-ui";
import { Button, Card, ErrorBanner, Row, Section, TechDetails, TextInput } from "../ui";
import { STR } from "../../strings";
import { CustomProviderForm } from "../CustomProviderForm";
import { providerNeedsKey, providerStatusParts, visionCapabilityLabel } from "./provider-assets";
import { tabNavigationTarget } from "../../radio-nav";

// ── 模型与 Provider 三段（当前通道与密钥 / 联网搜索 / 自定义接口）──────────

/** 供应商显示名（2026-10-24 参照 Codex 供应商页的左列表）：kind id 是机器名，界面上给人话。 */
const PROVIDER_LABELS: Record<string, string> = {
  demo: "Demo",
  glm: STR.provider.glmLabel,
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  deepseek: "DeepSeek",
};

export function ProviderSection(props: {
  settings: AppSettings | null;
  status: { available: boolean; stored: string[]; envActive: boolean };
  /** 已知供应商清单（内置 + 已装自定义）——来自 getProviderInfo，不再写死四个。 */
  providers: readonly { id: string; label: string; custom: boolean }[];
  /** 全量真模型（按 provider 归数给自定义供应商的详情用）。 */
  models: readonly { id: string; provider: string }[];
  /** 能力读数只消费 search/searchEndpoint/vision 三格（结构子集，同 searchCapabilityLabel 的口径）。
   *  vision 是 2026-10-16 加的：把「模型声明了图片输入」与「上游真的看得懂」分开——
     *  前者是配置事实，后者要带凭据实测，而后者今天一次都没有做过。 */
  cap: { search: { kind: "unset" } | { kind: "ok" } | { kind: "broken"; message: string }; searchEndpoint?: string;
    vision: { state: "declared" | "undeclared" | "unverified"; modelId: string | null; declaredModalities: readonly string[] } } | null;
  /** 能力读取失败的原因（cap 为 null 且此值非空 ⇒ 显示错误，不显示「正在读取配置…」）。 */
  capError?: string | null;
  keyProvider: string;
  onKeyProviderChange: (p: string) => void;
  keyInputRef: MutableRefObject<HTMLInputElement | null>;
  busy: boolean;
  onSaveKey: () => void;
  onDeleteKey: (p: string) => void;
  checkMsg: { tone: "wait" | "ok" | "err"; text: string; hint?: string } | null;
  onCheck: () => void;
  onCustomSaved: () => void;
  /** 当前窗口是否已打开项目（试用反馈 3）：透传给自定义供应商表单的保存钮置灰。 */
  hasWorkspace?: boolean;
  /** 直接进入可填写和测试的联网设置。 */
  onOpenSearch: () => void;
}): React.JSX.Element {
  const provider = props.settings?.provider ?? "—";
  // 分区头给人话名字（DeepSeek），不印配置里的机器 id（deepseek）；未登记才回落原值。
  // 当前选择是否在已知清单里。**这是「hint 能不能说『下次发送生效』」的判据**：
  //   custom 未声明时 providerLabel 回退成 id，而那句「下次发送生效」就是在撒谎 ——
  //   它用不了，谈不上生效。（2026-12-02 业主第 3 条：界面要明确提示，不要说反话。）
  const selectedKnown = useMemo(
    () => props.providers.some((p) => p.id === provider),
    [props.providers, provider],
  );
  const providerLabel = useMemo(() => props.providers.find((p) => p.id === provider)?.label ?? provider, [props.providers, provider]);
  const statusParts = providerStatusParts(props.status);
  const capErrorText = props.cap === null && (props.capError ?? "") !== ""
    ? STR.provider.capReadFailedPrefix + props.capError
    : null;
  // 换选中的供应商即清空 key 输入框：输入框里残留的是**上一个通道**的半截输入，留着必出错。
  useEffect(() => {
    if (props.keyInputRef.current !== null) props.keyInputRef.current.value = "";
  }, [props.keyProvider, props.keyInputRef]);
  // 自定义供应商的选中态：点列表里的自定义行 = 在右详情**就地编辑**（表单预填，同名覆盖）。
  const [customSelId, setCustomSelId] = useState<string | null>(null);
  // 第 1151 页：自定义供应商列表与编辑项按 providers/选择记忆；表单输入不重扫。
  const customs = useMemo(() => props.providers.filter((p) => p.custom), [props.providers]);
  const activeCustom = customSelId !== null && customs.some((p) => p.id === customSelId) ? customSelId : null;
  // 新增模式：点「添加供应商」= 详情里出一张空白自定义表单（原独立卡合并进详情，2026-10-24 业主）。
  const [addMode, setAddMode] = useState(false);
  // 已装自定义供应商的预填数据（编辑表单的回填源；不含 key 明文）。
  const [customEntries, setCustomEntries] = useState<readonly { id: string; label: string; protocol: string; baseURL: string; apiKeyEnv: string; modelIds: readonly string[] }[]>([]);
  // 读取失败不能一直停在「正在读取配置…」：那会把 IPC 失败伪装成加载中（第 1086 页）。
  const [customLoadError, setCustomLoadError] = useState<string | null>(null);
  // 全局提示之外的页面内回执（2026-12-04）：`providerCustomList` 带 broken 时，供应商页自己也要看见。
  // 不只在编辑/新增模式下读：页面一打开就查，坏文件不会以「空列表」蒙混过去。
  const [customBroken, setCustomBroken] = useState<ProviderCustomListBroken | null>(null);
  useEffect(() => {
    let alive = true;
    void window.agent.providerCustomList().then((r) => {
      // ok:false 是读取失败，不是「配置干净」：没有 broken 就保持现状，不伪造空态结论。
      if (alive && r.ok) setCustomBroken(r.broken ?? null);
    }).catch(() => {
      // IPC 失败由编辑分支的错误条负责；这里没有「坏配置」的证据，不伪造 broken。
      if (alive) setCustomBroken(null);
    });
    return () => { alive = false; };
  }, [props.onCustomSaved, props.providers]);
  useEffect(() => {
    if (activeCustom === null && !addMode) return;
    setCustomLoadError(null);
    setCustomEntries([]);
    void window.agent.providerCustomList().then((r) => {
      if (r.broken !== undefined) {
        setCustomBroken(r.broken);
        // 坏文件不是「空列表」：编辑区也不能永远停在「正在读取配置…」。
        setCustomLoadError(r.broken.message);
        return;
      }
      if (r.ok) setCustomEntries(r.entries);
      else setCustomLoadError(r.error ?? STR.provider.loadConfigUnknownError);
    }).catch((err: unknown) => {
      setCustomLoadError(err instanceof Error ? err.message : String(err));
    });
  }, [activeCustom, addMode, props.onCustomSaved]);
  const editingEntry = useMemo(() => activeCustom !== null ? customEntries.find((e) => e.id === activeCustom) ?? null : null, [customEntries, activeCustom]);
  // 左列表是 tablist：内置（需要 key 的）在前、自定义在后，两个分组共用一条方向键序列。
  // roving tabindex 的兜底：当前 keyProvider 不在需要密钥的清单里时没有选中项，第一颗仍要能 Tab 到。
  const detailId = useId();
  const keyedProviders = props.providers.filter((p) => !p.custom && providerNeedsKey(p.id));
  const tabCount = keyedProviders.length + customs.length;
  const tabDomId = (id: string): string => `${detailId}-tab-${id}`;
  // 新增表单不是一颗 tab：addMode 期间所有页签都取消选中（否则「添加供应商」按钮与旧通道
  // 同时高亮 —— 一屏两处「当前」），详情区由 addProvider 命名、不挂 aria-labelledby。
  const builtinSelected = (id: string): boolean => !addMode && activeCustom === null && props.keyProvider === id;
  const selectedTabId = addMode
    ? undefined
    : activeCustom !== null
      ? tabDomId(activeCustom)
      : keyedProviders.some((p) => builtinSelected(p.id)) ? tabDomId(props.keyProvider) : undefined;
  const noTabSelected = selectedTabId === undefined;
  /** 方向键换页：内置/自定义两组共用一条序，选中即生效（自动激活），焦点跟到目标 tab。
   *  列表是**垂直** tablist，换页键是 ↑/↓（←/→ 留给页面横向滚动，不劫持）。 */
  const moveTab = (e: React.KeyboardEvent<HTMLButtonElement>, absolute: number): void => {
    const next = tabNavigationTarget(e.key, absolute, tabCount, "vertical");
    if (next === null) return;
    e.preventDefault();
    const target = next < keyedProviders.length ? keyedProviders[next] : customs[next - keyedProviders.length];
    if (target === undefined) return;
    if (next < keyedProviders.length) {
      setCustomSelId(null);
      setAddMode(false);
      props.onKeyProviderChange(target.id);
    } else {
      setAddMode(false);
      setCustomSelId(target.id);
    }
    e.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <>
      {/* 摘要进分区头（第 892 页）：分区名已经写着「当前通道与密钥」，下面第一行又贴一次
          「当前通道」⇒ 同一屏两处同词，而那一行的全部内容就是一枚值 + 六个字。
          现在值与生效时机挂在分区标题右侧，读到的顺序不变（先结论、再列表/表单）。 */}
      {/* 分区头只留结论：当前通道与其生效时机放一句人话，不再把名词、标签、短句挤成三截。 */}
      <Section
        title={STR.provider.channelTitle}
        {...(selectedKnown ? { hint: STR.provider.channelHint.replace("{provider}", providerLabel) } : {})}
      >
        <Card>
        {/* 坏文件回执（2026-12-04）：不静默空列表。path 与原始 message 当场展开可见；
            全局通知是主入口，这里保证用户到供应商页时仍看得到同一件事。 */}
        {customBroken !== null && (
          <ErrorBanner
            tone="warn"
            summary={STR.providerFailure.customConfigBrokenTitle}
            detail={`${customBroken.path}\n${customBroken.message}`}
            detailOpen
          />
        )}
        {/* 供应商管理（2026-10-24 参照 Codex 供应商页）：左列表（状态点=已存 key）选通道，
            右侧详情 = 该通道的密钥表单（标签在上、字段整行）。换选中即清空 key 输入框。 */}
        <div className="pv-split">
          {/* tablist 里只放 tab：「自定义」小标题与「添加供应商」按钮留在外面——
              它们不是页签，混进 tablist 会让方向键数与朗读序都多出两站。 */}
          <div className="pv-list">
            <div className="pv-tablist" role="tablist" aria-label={STR.provider.providersAria} aria-orientation="vertical">
              {keyedProviders.map((p, i) => (
                <button
                  key={p.id}
                  id={tabDomId(p.id)}
                  className={"pv-item" + (builtinSelected(p.id) ? " on" : "")}
                  role="tab"
                  aria-selected={builtinSelected(p.id)}
                  aria-controls={detailId}
                  tabIndex={builtinSelected(p.id) || (noTabSelected && i === 0) ? 0 : -1}
                  onClick={() => { setCustomSelId(null); setAddMode(false); props.onKeyProviderChange(p.id); }}
                  onKeyDown={(e) => moveTab(e, i)}
                >
                  <StatusDot tone={props.status.stored.includes(p.id) ? "ok" : "off"} />
                  <span className="pv-item-name">{PROVIDER_LABELS[p.id] ?? p.label}</span>
                  {props.settings?.provider === p.id && <span className="sp-tag">{STR.provider.currentTag}</span>}
                </button>
              ))}
              {customs.length > 0 && <div className="pv-list-label">{STR.provider.customGroup}</div>}
              {customs.map((p, j) => (
                <button
                  key={p.id}
                  id={tabDomId(p.id)}
                  className={"pv-item" + (activeCustom === p.id ? " on" : "")}
                  role="tab"
                  aria-selected={activeCustom === p.id}
                  aria-controls={detailId}
                  tabIndex={activeCustom === p.id || (noTabSelected && keyedProviders.length === 0 && j === 0) ? 0 : -1}
                  onClick={() => { setAddMode(false); setCustomSelId(p.id); }}
                  onKeyDown={(e) => moveTab(e, keyedProviders.length + j)}
                >
                  <StatusDot tone={props.status.stored.includes(p.id) ? "ok" : "off"} />
                  <span className="pv-item-name">{p.label}</span>
                  {props.settings?.provider === p.id && <span className="sp-tag">{STR.provider.currentTag}</span>}
                </button>
              ))}
            </div>
            <button
              className={"pv-add" + (addMode ? " on" : "")}
              aria-pressed={addMode}
              onClick={() => { setCustomSelId(null); setAddMode(true); }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>{STR.provider.addProvider}</span>
            </button>
          </div>
          <div
            className="pv-detail"
            id={detailId}
            role="tabpanel"
            aria-labelledby={addMode ? undefined : selectedTabId}
            aria-label={addMode ? STR.provider.addProvider : selectedTabId === undefined ? STR.provider.channelTitle : undefined}
          >
            {activeCustom !== null ? (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">{customs.find((p) => p.id === activeCustom)?.label ?? activeCustom}</span>
                </div>
                {/* 就地编辑：表单预填已存配置，保存按同名覆盖（2026-10-24 业主：两块合并）。
                    key = 编辑/新增分支各持独立实例——条件链同位复用会把上一家的预填带进新增表单。 */}
                {editingEntry === null ? (
                  customLoadError !== null ? (
                    <ErrorBanner summary={STR.provider.loadConfigFailedPrefix.replace(/[：:]$/, "")} detail={customLoadError ?? undefined} />
                  ) : (
                    <div className="ap-empty">{STR.provider.loadingConfig}</div>
                  )
                ) : (
                  <CustomProviderForm key={`edit-${activeCustom}`} editing={editingEntry} hasWorkspace={props.hasWorkspace} onSaved={() => { props.onCustomSaved(); }} />
                )}
              </>
            ) : addMode ? (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">{STR.provider.addProvider}</span>
                </div>
                <CustomProviderForm key="add" hasWorkspace={props.hasWorkspace} onSaved={() => { setAddMode(false); props.onCustomSaved(); }} />
              </>
            ) : (
              <>
                <div className="pv-detail-head">
                  <span className="pv-detail-name">{PROVIDER_LABELS[props.keyProvider] ?? props.keyProvider}</span>
                  <Button
                    disabled={props.checkMsg?.tone === "wait"}
                    title={STR.provider.checkTitle.replace("{provider}", props.keyProvider)}
                    onClick={props.onCheck}
                  >
                    {STR.provider.checkConnection}
                  </Button>
                </div>
                {/* key 只进系统钥匙串，不落明文文件。 */}
                <div className="ss-field-block">
                  <label className="ss-flabel" htmlFor="provider-api-key">API Key</label>
                  <div className="ui-input-row">
                    <TextInput
                      id="provider-api-key"
                      inputRef={props.keyInputRef}
                      uncontrolled
                      type="password"
                      width="full"
                      ariaLabel="API key"
                      placeholder={STR.provider.apiKeyPlaceholder}
                    />
                    <Button tone="primary" disabled={props.busy} onClick={props.onSaveKey}>
                      {props.busy ? STR.provider.saveBusy : STR.provider.saveKey}
                    </Button>
                  </div>
                </div>
                <div className="ss-key-status">
                  {statusParts.stored.filter((p) => p === props.keyProvider).map((p) => (
                    <Badge key={p} onRemove={() => props.onDeleteKey(p)} removeLabel={STR.provider.removeKey.replace("{provider}", p)}>{p}</Badge>
                  ))}
                  {statusParts.line !== "" && (
                    <span className={"ss-hint" + (statusParts.tone === "warn" ? " err" : "")}>{props.status.available ? statusParts.line : STR.provider.safeStorageBlocked}</span>
                  )}
                  {statusParts.envHint !== null && <span className="ss-hint tip">{statusParts.envHint}</span>}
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
        </Card>
      </Section>

      <Section title={STR.provider.capabilitiesTitle}>
        <Card>
        <Row label={STR.provider.webSearch} control={
          <div className="ss-search">
            <StatusDot tone={props.cap?.search.kind === "ok" ? "ok" : "off"} />
            <span className="ss-search-line">{capErrorText ?? (props.cap === null ? STR.provider.loadingConfig : props.cap.search.kind === "ok" ? STR.provider.searchConfigured : STR.provider.searchUnset)}</span>
            <Button onClick={props.onOpenSearch}>{STR.provider.openSearch}</Button>
          </div>
        } />
        {/* 识图能力（第 886 页改语法，不改口径）：三态原先是三种右列——一个「—」、
            一整条页面级 Banner、一句 desc 加一枚把句首词重复一遍的「已声明/未验证」药丸
            ⇒ 同一个「能力」分区里两行各说各的话。现在与上一行同一语法：
            状态点 + 状态句；未声明/未验证仍**可扫读**（琥珀点 + 风险墨），
            那句「调用成功 ≠ 看得懂」的原文一字未动。 */}
        {props.cap !== null && props.cap.search.kind !== "unset" && (
          <TechDetails>
            {props.cap.search.kind === "broken" && (
              <span>{STR.provider.searchBrokenDetail.replace("{reason}", props.cap.search.message)}</span>
            )}
            {props.cap.search.kind === "ok" && props.cap.searchEndpoint !== undefined && (
              <span>{STR.provider.searchEndpointDetail.replace("{endpoint}", props.cap.searchEndpoint)}</span>
            )}
          </TechDetails>
        )}
        <Row label={STR.provider.vision} control={
          <div className="ss-search">
            <StatusDot tone={props.cap === null ? (capErrorText !== null ? "warn" : "off") : props.cap.vision.state === "declared" ? "ok" : props.cap.vision.state === "undeclared" ? "warn" : "off"} />
            <span className="ss-search-line" data-warn={props.cap !== null && props.cap.vision.state !== "declared" ? "true" : undefined}>
              {capErrorText ?? (props.cap === null ? STR.provider.visionLoading : visionCapabilityLabel(props.cap))}
            </span>
          </div>
        } />
        </Card>
      </Section>
    </>
  );
}
