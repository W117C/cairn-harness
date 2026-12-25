// 首启向导（v1.0.0）：欢迎 → DeepSeek 密钥与连接测试 → 默认权限档。
// 完成后落盘 provider/model/mode/onboarded；Esc/点遮罩不能关掉向导。密钥步骤可以「稍后再填」。
import { useEffect, useRef, useState } from "react";
import type { PermissionMode } from "../../../../../src/main/ipc-protocol";
import { MODE_LABEL } from "../permission-labels";
import { STR } from "../strings";
import { CairnMark } from "./CairnMark";
import { ModalSurface } from "./ModalSurface";
import { Banner, Field, OptionCard } from "./settings-ui";
import "./onboarding.css";

export const ONBOARDING_MODEL = "deepseek-flash";
export const ONBOARDING_PROVIDER = "deepseek";

export type OnboardingProviderId = "deepseek" | "anthropic" | "openai" | "gemini" | "glm";

export interface OnboardingProviderOption {
  readonly id: OnboardingProviderId;
  readonly label: string;
  readonly defaultModel: string;
  readonly envHint: string;
  readonly portal: string;
}

export const ONBOARDING_PROVIDERS: readonly OnboardingProviderOption[] = [
  { id: "deepseek", label: "DeepSeek", defaultModel: "deepseek-flash", envHint: "DEEPSEEK_API_KEY", portal: "platform.deepseek.com" },
  { id: "anthropic", label: "Anthropic", defaultModel: "claude-sonnet-4-5", envHint: "ANTHROPIC_API_KEY", portal: "console.anthropic.com" },
  { id: "openai", label: "OpenAI", defaultModel: "gpt-4o", envHint: "OPENAI_API_KEY", portal: "platform.openai.com" },
  { id: "gemini", label: "Gemini", defaultModel: "gemini-2.5-flash", envHint: "GEMINI_API_KEY", portal: "aistudio.google.com" },
  { id: "glm", label: "智谱 GLM", defaultModel: "glm-5.3-flash", envHint: "GLM_API_KEY", portal: "open.bigmodel.cn" },
];

export function defaultOnboardingModel(provider: OnboardingProviderId): string {
  return ONBOARDING_PROVIDERS.find((p) => p.id === provider)?.defaultModel ?? ONBOARDING_MODEL;
}

/** 向导收尾写进设置的那一份 patch（缺省仍为 DeepSeek + deepseek-flash，兼容既有判卷）。 */
export function onboardingSettings(
  mode: PermissionMode,
  provider: OnboardingProviderId = ONBOARDING_PROVIDER,
  model: string = defaultOnboardingModel(provider),
): {
  provider: OnboardingProviderId;
  model: string;
  mode: PermissionMode;
  onboarded: true;
} {
  return { provider, model, mode, onboarded: true };
}

/** 密钥步骤：已保存/环境变量已有，或用户点了稍后再填，都可以进入下一步。 */
export function onboardingKeyStepReady(configured: boolean, skipped: boolean): boolean {
  return configured || skipped;
}

/** 向导只列三档；完全允许留给设置页里显式再选。 */
const WIZARD_MODES: readonly PermissionMode[] = ["default", "read-only", "auto"];

type Step = 1 | 2 | 3;

export interface OnboardingProps {
  /** 写设置 + 刷新 provider 状态；reject ⇒ 本页红字，不关闭。 */
  onComplete: (mode: PermissionMode, provider?: OnboardingProviderId, model?: string) => Promise<void>;
}

type CheckMsg = { tone: "wait" | "ok" | "err"; text: string; hint?: string };

export function Onboarding(props: OnboardingProps): React.JSX.Element {
  const O = STR.onboarding;
  const [step, setStep] = useState<Step>(1);
  const [provider, setProvider] = useState<OnboardingProviderId>(ONBOARDING_PROVIDER);
  const [configuredSet, setConfiguredSet] = useState<ReadonlySet<string>>(new Set());
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<CheckMsg | null>(null);
  const [mode, setMode] = useState<PermissionMode>("default");
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skippedKey, setSkippedKey] = useState(false);
  const keyRef = useRef<HTMLInputElement | null>(null);
  const activeProvider = ONBOARDING_PROVIDERS.find((p) => p.id === provider) ?? ONBOARDING_PROVIDERS[0]!;
  const configured = configuredSet.has(provider);
  const keyStepReady = onboardingKeyStepReady(configured, skippedKey);

  useEffect(() => {
    void window.agent.providerKeyStatus().then((s) => {
      setConfiguredSet(new Set([...s.stored, ...s.envProviders]));
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (step === 2) keyRef.current?.focus();
  }, [step]);

  const selectProvider = (next: OnboardingProviderId): void => {
    setProvider(next);
    setKey("");
    setCheck(null);
  };

  const saveAndCheck = (): void => {
    const value = key.trim();
    if (value === "" || busy) return;
    setBusy(true);
    setError(null);
    setCheck({ tone: "wait", text: O.checkSaving });
    void window.agent.providerKeySet(provider, value).then(async (saved) => {
      if (!saved.ok) {
        setCheck({ tone: "err", text: saved.error ?? O.saveFailed });
        return;
      }
      setKey("");
      setConfiguredSet((prev) => new Set(prev).add(provider));
      setCheck({ tone: "wait", text: O.checkTesting });
      const r = await window.agent.providerCheck(provider);
      if (r.ok) setCheck({ tone: "ok", text: O.checkOk.replace("{n}", String(r.modelCount)) });
      else setCheck({ tone: "err", text: r.message, hint: r.hint });
    }).catch((err: unknown) => {
      setCheck({ tone: "err", text: err instanceof Error ? err.message : String(err) });
    }).finally(() => { setBusy(false); });
  };

  const finish = (): void => {
    if (finishing) return;
    setFinishing(true);
    setError(null);
    void props.onComplete(mode, provider, activeProvider.defaultModel).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
      setFinishing(false);
    });
  };

  const stepLabel = O.stepOf.replace("{n}", String(step)).replace("{total}", "3");

  return (
    <ModalSurface className="onboard-scrim" label={O.aria} onClose={() => undefined}>
      <div className="onboard-card">
        <div className="onboard-head">
          <CairnMark className="onboard-mark" />
          <div className="onboard-progress">
            <span className="onboard-dots" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <span key={n} className={"onboard-dot" + (n === step ? " on" : n < step ? " done" : "")} />
              ))}
            </span>
            <span className="onboard-step" aria-label={stepLabel}>{stepLabel}</span>
          </div>
        </div>

        {step === 1 && (
          <>
            <h1 className="onboard-title">{O.welcomeTitle}</h1>
            <p className="onboard-lead">{O.welcomeLead}</p>
            <ul className="onboard-points">
              <li>{O.pointLocal}</li>
              <li>{O.pointModel}</li>
              <li>{O.pointReview}</li>
              <li>{O.pointKey}</li>
            </ul>
            <div className="onboard-actions">
              <button type="button" className="mini-btn primary onboard-next" onClick={() => { setStep(2); }}>
                {O.start}
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <h1 className="onboard-title">{provider === ONBOARDING_PROVIDER ? O.keyTitle : `配置 ${activeProvider.label}`}</h1>
            <p className="onboard-lead">
              {`默认推荐 ${activeProvider.label} 的 ${activeProvider.defaultModel} 模型。可以现在粘贴 API Key，也可以稍后再到设置里填写。`}
            </p>
            <div className="onboard-providers" role="radiogroup" aria-label="选择模型服务商">
              {ONBOARDING_PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={provider === p.id}
                  className={"onboard-pv-pill" + (provider === p.id ? " on" : "")}
                  onClick={() => selectProvider(p.id)}
                >
                  <span>{p.label}</span>
                  {configuredSet.has(p.id) && <span className="onboard-pv-dot" aria-hidden="true" />}
                </button>
              ))}
            </div>
            {configured && check === null && (
              <Banner tone="info">{`这台电脑上已经配置好 ${activeProvider.label} 密钥，可以直接进入下一步。`}</Banner>
            )}
            <div className="ss-field-block">
              <label className="ss-flabel" htmlFor="onboard-provider-key">{`${activeProvider.label} API Key`}</label>
              <div className="ss-frow">
                <Field width="full">
                  <input
                    id="onboard-provider-key"
                    ref={keyRef}
                    type="password"
                    aria-label={`${activeProvider.label} API Key`}
                    placeholder={O.keyPlaceholder}
                    value={key}
                    onChange={(e) => { setKey(e.target.value); }}
                    onKeyDown={(e) => { if (e.key === "Enter") saveAndCheck(); }}
                  />
                </Field>
                <button type="button" className="mini-btn primary" disabled={busy || key.trim() === ""} onClick={saveAndCheck}>
                  {busy ? O.saving : O.saveAndTest}
                </button>
              </div>
            </div>
            {check !== null && (
              <div className={`sp-note ${check.tone === "ok" ? "ok" : check.tone === "err" ? "err" : ""}`} role="status">
                {check.text}
                {check.hint !== undefined && <div className="sp-dim">{check.hint}</div>}
              </div>
            )}
            <p className="onboard-hint">{`还没有 Key？到 ${activeProvider.portal} 创建一个，或设置环境变量 ${activeProvider.envHint}。也可以稍后再填。`}</p>
            <div className="onboard-actions">
              <button type="button" className="mini-btn" onClick={() => { setStep(1); }}>{O.back}</button>
              <button type="button" className="mini-btn onboard-skip" onClick={() => { setSkippedKey(true); setStep(3); }}>
                {O.skipKey}
              </button>
              <button type="button" className="mini-btn primary onboard-next" disabled={!keyStepReady} onClick={() => { setStep(3); }}>
                {O.next}
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <h1 className="onboard-title">{O.modeTitle}</h1>
            <p className="onboard-lead">{O.modeLead}</p>
            <div className="ss-opt-list onboard-modes" role="radiogroup" aria-label={O.modeTitle}>
              {WIZARD_MODES.map((id) => {
                const info = MODE_LABEL[id];
                return (
                  <OptionCard
                    key={id}
                    checked={mode === id}
                    title={info.label}
                    desc={info.desc}
                    {...(id === "auto" ? { tone: "warn" as const } : {})}
                    onSelect={() => { setMode(id); }}
                  />
                );
              })}
            </div>
            {error !== null && <div className="sp-note err" role="alert">{error}</div>}
            <div className="onboard-actions">
              <button type="button" className="mini-btn" onClick={() => { setStep(2); }}>{O.back}</button>
              <button type="button" className="mini-btn primary onboard-next" disabled={finishing} onClick={finish}>
                {finishing ? O.finishing : O.finish}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalSurface>
  );
}
