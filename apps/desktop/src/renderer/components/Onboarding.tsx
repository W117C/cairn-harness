// 首启向导（v1.0.0）：欢迎 → DeepSeek 密钥与连接测试 → 默认权限档。
// 完成后落盘 provider/model/mode/onboarded；不可用 Esc/点遮罩跳过——否则会停在 demo 演示通道。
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

/** 向导收尾写进设置的那一份 patch（测试钉住 provider/model/onboarded 三格）。 */
export function onboardingSettings(mode: PermissionMode): {
  provider: "deepseek";
  model: string;
  mode: PermissionMode;
  onboarded: true;
} {
  return { provider: ONBOARDING_PROVIDER, model: ONBOARDING_MODEL, mode, onboarded: true };
}

/** 向导只列三档；完全允许留给设置页里显式再选。 */
const WIZARD_MODES: readonly PermissionMode[] = ["default", "read-only", "auto"];

type Step = 1 | 2 | 3;

export interface OnboardingProps {
  /** 写设置 + 刷新 provider 状态；reject ⇒ 本页红字，不关闭。 */
  onComplete: (mode: PermissionMode) => Promise<void>;
}

type CheckMsg = { tone: "wait" | "ok" | "err"; text: string; hint?: string };

export function Onboarding(props: OnboardingProps): React.JSX.Element {
  const O = STR.onboarding;
  const [step, setStep] = useState<Step>(1);
  const [configured, setConfigured] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<CheckMsg | null>(null);
  const [mode, setMode] = useState<PermissionMode>("default");
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void window.agent.providerKeyStatus().then((s) => {
      setConfigured(s.stored.includes(ONBOARDING_PROVIDER) || s.envProviders.includes(ONBOARDING_PROVIDER));
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (step === 2) keyRef.current?.focus();
  }, [step]);

  const saveAndCheck = (): void => {
    const value = key.trim();
    if (value === "" || busy) return;
    setBusy(true);
    setError(null);
    setCheck({ tone: "wait", text: O.checkSaving });
    void window.agent.providerKeySet(ONBOARDING_PROVIDER, value).then(async (saved) => {
      if (!saved.ok) {
        setCheck({ tone: "err", text: saved.error ?? O.saveFailed });
        return;
      }
      setKey("");
      setConfigured(true);
      setCheck({ tone: "wait", text: O.checkTesting });
      const r = await window.agent.providerCheck(ONBOARDING_PROVIDER);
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
    void props.onComplete(mode).catch((err: unknown) => {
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
          <span className="onboard-step" aria-label={stepLabel}>{stepLabel}</span>
        </div>

        {step === 1 && (
          <>
            <h1 className="onboard-title">{O.welcomeTitle}</h1>
            <p className="onboard-lead">{O.welcomeLead}</p>
            <ul className="onboard-points">
              <li>{O.pointLocal}</li>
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
            <h1 className="onboard-title">{O.keyTitle}</h1>
            <p className="onboard-lead">{O.keyLead}</p>
            {configured && check === null && (
              <Banner tone="info">{O.keyAlready}</Banner>
            )}
            <div className="ss-field-block">
              <label className="ss-flabel" htmlFor="onboard-deepseek-key">{O.keyLabel}</label>
              <div className="ss-frow">
                <Field width="full">
                  <input
                    id="onboard-deepseek-key"
                    ref={keyRef}
                    type="password"
                    aria-label={O.keyLabel}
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
            <p className="onboard-hint">{O.keyWhere}</p>
            <div className="onboard-actions">
              <button type="button" className="mini-btn" onClick={() => { setStep(1); }}>{O.back}</button>
              <button type="button" className="mini-btn primary onboard-next" disabled={!configured} onClick={() => { setStep(3); }}>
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
                    {...(id === "auto" ? { tone: "warn" as const, warn: O.autoWarn } : {})}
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
