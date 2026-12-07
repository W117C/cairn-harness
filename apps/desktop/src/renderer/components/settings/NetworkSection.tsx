import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check, Eye, EyeOff, Globe, Loader2 } from "lucide-react";
import type { SearchProvider, SearchSettingsInput, SearchSettingsSnapshot, SearchSettingsTestResult } from "../../../../../../src/main/ipc-protocol";
import { Field, SettingsPage, SettingsRow, SettingsSection } from "../settings-ui";
import { Switch } from "../Switch";
import { STR } from "../../strings";
import { readOrError } from "../../read-result";
import "./network-settings.css";
import { ErrorBanner, NeedsSetup } from "./ErrorBanner";

type Draft = Omit<SearchSettingsInput, "apiKey" | "clearApiKey">;
const PROVIDERS: Record<SearchProvider, { label: string; endpoint: string; key: boolean }> = {
  tavily: { label: "Tavily", endpoint: "https://api.tavily.com/search", key: true },
  brave: { label: "Brave Search", endpoint: "https://api.search.brave.com/res/v1/web/search", key: true },
  searxng: { label: "SearXNG", endpoint: "", key: false },
  custom: { label: STR.network.customSearch, endpoint: "", key: false },
  html: { label: STR.network.htmlSearch, endpoint: "", key: false },
};

/** 输入行（2026-12-02 业主第 2 条第三型）：名称在上、输入框占满卡片、说明在下。
 *
 *  为什么定义在这里而不是 `settings-ui`：那一层正在被另一个改动重构成 `components/ui`
 *  薄适配层（`ss-page` → `ui-page`，未提交）。往里加导出会和它撞车——实测我的
 *  `SettingsInputRow` 被整份覆盖冲掉，页面直接崩到错误边界。
 *  这里只需要这一个组件，本地私有是当前风险最低的落点；等那层稳定后再上提。
 */
function SettingsInputRow(props: { label: ReactNode; desc?: string; children: ReactNode }): React.JSX.Element {
  return (
    <div className="ss-input-row">
      <span className="ss-input-row-label">{props.label}</span>
      <div className="ss-input-row-ctl">{props.children}</div>
      {props.desc !== undefined && <span className="ss-input-row-desc">{props.desc}</span>}
    </div>
  );
}

const draftOf = (s: SearchSettingsSnapshot): Draft => ({ enabled: s.enabled, provider: s.provider, endpoint: s.endpoint, allowLocalEndpoint: s.allowLocalEndpoint });

export function NetworkSection(props: { onSaved?: () => void }): React.JSX.Element {
  const [saved, setSaved] = useState<SearchSettingsSnapshot | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // 错误分两层（2026-12-02 业主第 1 条）：summary 给人看，detail 是技术原文（收起）。
  // 以前是一整串 `前缀 + err.message`，实测在页面上就是裸露的
  // `Error invoking remote method 'agent:search-settings-get': ...`。
  const [error, setError] = useState<{ summary: string; detail?: string } | null>(null);
  // 「没打开项目」不是错误，是前置条件没满足（2026-12-02）。
  // 主进程 `windowWorkspaces.require()` 在未选工作区时抛 "工作区未知——先在当前窗口打开一个项目"，
  // 以前它和「配置读坏了」走同一条错误路径，用户看不出该做什么——两件事要分开说。
  const [needsProject, setNeedsProject] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [test, setTest] = useState<SearchSettingsTestResult | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | "test" | null>("load");
  const [showKey, setShowKey] = useState(false);
  // 联网免批（AppSettings.webAutoApprove，2026-11-05 业主裁）：开 = web_search/web_fetch 免逐次审批。
  const [webAuto, setWebAuto] = useState(false);
  // 代理 fake-IP 兼容（AppSettings.allowProxyFakeIp，2026-12-07）：开 = 只放行 198.18.0.0/15 一段。
  const [proxyFakeIp, setProxyFakeIp] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const keyInput = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);

  /** 工作区未知的判据：主进程 require() 的固定前缀。**只认这一句**，别把别的读失败也归进来——
   *  把它们混在一起会让真正的配置损坏被当成「打开项目就好了」，用户白等。 */
  const isWorkspaceMissing = (message: string): boolean => message.includes(STR.network.workspaceMissingMark);

  const load = async () => {
    setBusy("load"); setError(null); setNeedsProject(false);
    try {
      const snapshot = await window.agent.searchSettingsGet();
      if (!alive.current) return;
      void readOrError(() => window.agent.getSettings()).then((r) => {
        if (!alive.current) return;
        if (r.ok) { setWebAuto(r.value.webAutoApprove === true); setProxyFakeIp(r.value.allowProxyFakeIp === true); }
        else setError({ summary: STR.network.webAutoLoadFailedPrefix.replace(/[：:]$/, ""), detail: r.error });
      });
      setSaved(snapshot); setDraft(draftOf(snapshot));
      if (snapshot.error) setError({ summary: STR.network.loadFailedPrefix.replace(/[：:]$/, ""), detail: snapshot.error });
    } catch (err) {
      if (!alive.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      if (isWorkspaceMissing(raw)) setNeedsProject(true);
      else setError({ summary: STR.network.loadFailedPrefix.replace(/[：:]$/, ""), detail: raw });
    } finally { if (alive.current) setBusy(null); }
  };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);

  const change = (patch: Partial<Draft>) => {
    setDraft((prev) => prev === null ? prev : { ...prev, ...patch });
    setTest(null); setError(null); setNotice(null);
  };
  const request = (): SearchSettingsInput | null => {
    if (draft === null) return null;
    const apiKey = keyInput.current?.value.trim() ?? "";
    return { ...draft, ...(apiKey !== "" ? { apiKey } : {}), ...(clearKey ? { clearApiKey: true } : {}) };
  };
  const save = async () => {
    const input = request();
    if (input === null) return;
    setBusy("save"); setError(null); setNotice(null);
    try {
      const result = await window.agent.searchSettingsSave(input);
      if (!alive.current) return;
      if (!result.ok) { setError({ summary: STR.network.saveFailedPrefix.replace(/[：:]$/, ""), detail: result.error }); return; }
      setSaved(result.settings); setDraft(draftOf(result.settings)); setClearKey(false);
      if (keyInput.current) keyInput.current.value = "";
      setNotice(STR.network.savedNotice);
      props.onSaved?.();
    } catch (err) {
      if (alive.current) setError({ summary: STR.network.saveFailedPrefix.replace(/[：:]$/, ""), detail: err instanceof Error ? err.message : String(err) });
    } finally { if (alive.current) setBusy(null); }
  };
  const testConnection = async () => {
    const input = request();
    if (input === null) return;
    setBusy("test"); setTest(null); setError(null); setNotice(null);
    try {
      const result = await window.agent.searchSettingsTest(input);
      if (alive.current) setTest(result);
    } catch (err) {
      if (alive.current) setError({ summary: STR.network.testFailedPrefix.replace(/[：:]$/, ""), detail: err instanceof Error ? err.message : String(err) });
    } finally { if (alive.current) setBusy(null); }
  };

  if (draft === null || saved === null) return (
    <SettingsPage title={STR.network.title}>
      {busy === "load" ? <p className="sp-note" role="status">{STR.network.loading}</p>
        : needsProject ? (
          <NeedsSetup title={STR.network.needsProjectTitle} body={STR.network.needsProjectBody} />
        ) : (
          <ErrorBanner
            summary={error?.summary ?? STR.network.loadFailedPrefix.replace(/[：:]$/, "")}
            {...(error?.detail !== undefined ? { detail: error.detail } : {})}
            onRetry={() => void load()}
          />
        )}
    </SettingsPage>
  );

  const preset = PROVIDERS[draft.provider];
  const customEndpoint = draft.provider === "searxng" || draft.provider === "custom" || draft.provider === "html";
  const sameService = saved.provider === draft.provider && saved.endpoint === draft.endpoint;
  const hasSavedKey = sameService && saved.hasKey && !clearKey;
  // 服务地址 / API Key 用**输入行**（业主第 2 条第三型）：名称在上、输入框占满卡片、说明在下。
  // 原来是选择行（两列网格），输入框放右列会被挤成半行，右侧被卡片裁掉。
  const endpointField = (
    <SettingsInputRow label={STR.network.serviceAddress}>
      <Field width="full"><input type="url" aria-label={STR.network.serviceAddressAria} value={draft.endpoint} placeholder={draft.provider === "searxng" ? "https://search.example.com" : "https://search.example.com/search"} onChange={(e) => { change({ endpoint: e.target.value }); setClearKey(false); }} /></Field>
    </SettingsInputRow>
  );

  return (
    <SettingsPage title={STR.network.title}>
      <form className="network-settings" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset disabled={busy !== null}>
          {/* 范围标题（2026-12-02 业主第 6 条）。
              原来取 `saved.workspace` 的目录名 —— 业主看到的是「cairn」，因为仓库目录就叫这个。
              那不是「说明范围」，是**内部路径泄漏到界面**：换台机器、换个目录名，这行字就变了，
              而它要回答的问题（「这些设置对谁生效」）从来不变。
              所以改成固定文案：这些是**本工作区**的联网搜索设置，与全局设置分开存。 */}
          <SettingsSection title={STR.network.currentProject}>
            <SettingsRow label={STR.network.enableLabel}>
              {/* 2026-12-02：这里原来是裸 <input type="checkbox">，实测渲染成一个白方块
                  （.ns-switch 的样式没跟上来），而隔壁「联网免批」用的是 Switch —— 同一页两种开关。
                  业主第 2 条「布尔值一律用开关」，统一到 Switch。 */}
              <Switch
                checked={draft.enabled}
                label={STR.network.enableLabel}
                onChange={(next) => change({ enabled: next })}
              />
            </SettingsRow>
            <SettingsRow label={STR.network.webAutoApprove}>
              <Switch
                checked={webAuto}
                label={STR.network.webAutoApprove}
                onChange={(next) => {
                  setWebAuto(next);
                  void window.agent.setSettings({ webAutoApprove: next }).then(() => props.onSaved?.()).catch((err: unknown) => {
                    if (alive.current) setError({ summary: STR.network.saveFailedPrefix.replace(/[：:]$/, ""), detail: err instanceof Error ? err.message : String(err) });
                  });
                }}
              />
            </SettingsRow>
            <SettingsRow label={STR.network.proxyFakeIp} desc={STR.network.proxyFakeIpHint}>
              <Switch
                checked={proxyFakeIp}
                label={STR.network.proxyFakeIp}
                onChange={(next) => {
                  setProxyFakeIp(next);
                  void window.agent.setSettings({ allowProxyFakeIp: next }).then(() => props.onSaved?.()).catch((err: unknown) => {
                    if (alive.current) setError({ summary: STR.network.saveFailedPrefix.replace(/[：:]$/, ""), detail: err instanceof Error ? err.message : String(err) });
                  });
                }}
              />
            </SettingsRow>
            <SettingsRow label={STR.network.providerLabel}>
              <Field width="full" select><select aria-label={STR.network.providerLabel} value={draft.provider} onChange={(e) => {
                const provider = e.target.value as SearchProvider;
                change({ provider, endpoint: provider === saved.provider ? saved.endpoint : PROVIDERS[provider].endpoint, allowLocalEndpoint: provider === saved.provider && saved.allowLocalEndpoint });
                setClearKey(false); if (keyInput.current) keyInput.current.value = "";
              }}>{Object.entries(PROVIDERS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}</select></Field>
            </SettingsRow>
            {customEndpoint && endpointField}
            <SettingsInputRow label={preset.key ? STR.network.apiKey : STR.network.apiKeyOptional}>
              <div className="ns-secret">
                <Field width="full"><input ref={keyInput} type={showKey ? "text" : "password"} autoComplete="off" spellCheck={false} aria-label={STR.network.apiKeyAria} placeholder={hasSavedKey ? STR.network.keySavedKeepEmpty : STR.network.keyPastePlaceholder} onChange={() => { setTest(null); setNotice(null); setError(null); setClearKey(false); }} /></Field>
                <button type="button" className="mini-btn ns-eye" aria-label={showKey ? STR.network.hideKeyAria : STR.network.showKeyAria} onClick={() => setShowKey((value) => !value)}>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</button>
              </div>
              {hasSavedKey && <button type="button" className="mini-btn ghost" onClick={() => { setClearKey(true); setTest(null); setNotice(STR.network.removeKeyNotice); }}>{STR.network.removeSavedKey}</button>}
              {sameService && saved.keySource === "environment" && <p className="ss-hint">{STR.network.envKeyHint}</p>}
              {!saved.secureStorageAvailable && <p className="sp-note warn">{STR.network.secureStorageUnavailable}</p>}
            </SettingsInputRow>
          </SettingsSection>
          <details className="ns-advanced">
            <summary>{STR.network.advancedOptions}</summary>
            {!customEndpoint && endpointField}
            {/* 不传 desc：这一行没有独立说明。曾把无障碍串当 desc 显示，
                结果标题和说明是同一句话（截图实测两行都写「允许本机或局域网…」）。 */}
            <SettingsRow label={STR.network.allowLocalLabel}>
              {/* 同「启用联网搜索」：裸 checkbox 会渲染成白方块，布尔值一律走 Switch。 */}
              <Switch
                checked={draft.allowLocalEndpoint}
                label={STR.network.allowLocalLabel}
                onChange={(next) => change({ allowLocalEndpoint: next })}
              />
            </SettingsRow>
          </details>
          <div className="ns-actions">
            <button type="button" className="mini-btn" onClick={() => void testConnection()}>{busy === "test" ? <Loader2 size={14} className="ns-spinner" /> : <Globe size={14} />} {busy === "test" ? STR.network.testing : STR.network.test}</button>
            <button type="submit" className="mini-btn primary">{busy === "save" ? STR.network.saving : STR.network.save}</button>
          </div>
        </fieldset>
        <div className="ns-feedback" aria-live="polite">
          {error !== null && <ErrorBanner summary={error.summary} {...(error.detail !== undefined ? { detail: error.detail } : {})} />}
          {notice !== null && <p className="ns-result"><Check size={15} aria-hidden="true" />{notice}</p>}
          {test !== null && <p className={"ns-result" + (test.ok ? " success" : " error")} role="status">{test.ok ? <><Check size={15} aria-hidden="true" />{STR.network.testOkPrefix + test.elapsedMs + STR.network.testOkMs + test.resultCount + STR.network.testOkCountSuffix}</> : test.error ?? STR.network.testFail}</p>}
        </div>
      </form>
    </SettingsPage>
  );
}
