// 首启向导状态：只经 window.agent.setSettings 读写既有 onboarded 字段。
// 没有独占弹窗，不接管主区；跳过与完成都写盘，设置页可显式重跑。
import { useCallback, useEffect, useRef, useState } from "react";
import { buildOnboardingSteps, type OnboardingStep } from "../derived/onboarding";

export interface UseOnboardingInput {
  readonly providerOk: boolean | null;
  readonly hasWorkspace: boolean;
  readonly hasTemplate: boolean;
  readonly hasInjectedTask: boolean;
  readonly onError: (message: string) => void;
}

export interface OnboardingState {
  readonly visible: boolean;
  readonly steps: readonly OnboardingStep[];
  readonly progress: number;
  complete(): void;
  restart(): void;
}

export function useOnboarding(input: UseOnboardingInput): OnboardingState {
  const [loaded, setLoaded] = useState(false);
  const [onboarded, setOnboarded] = useState(true);
  const [generation, setGeneration] = useState(0);
  const errorRef = useRef(input.onError);
  errorRef.current = input.onError;

  useEffect(() => {
    const onSettingsChanged = (): void => { setGeneration((value) => value + 1); };
    window.addEventListener("cairn:settings-changed", onSettingsChanged);
    return () => window.removeEventListener("cairn:settings-changed", onSettingsChanged);
  }, []);

  useEffect(() => {
    let alive = true;
    void window.agent.getSettings().then((settings) => {
      if (!alive) return;
      setOnboarded(settings.onboarded);
      setLoaded(true);
    }, () => {
      if (!alive) return;
      setOnboarded(true);
      setLoaded(true);
    });
    return () => { alive = false; };
  }, [generation]);

  const write = useCallback((next: boolean): void => {
    void window.agent.setSettings({ onboarded: next }).then((settings) => {
      setOnboarded(settings.onboarded);
      window.dispatchEvent(new Event("cairn:settings-changed"));
    }).catch((error: unknown) => {
      errorRef.current(`引导状态保存失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, []);

  const steps = buildOnboardingSteps({
    providerOk: input.providerOk,
    hasWorkspace: input.hasWorkspace,
    hasTemplate: input.hasTemplate,
    hasInjectedTask: input.hasInjectedTask,
    completed: onboarded,
  });
  return {
    visible: loaded && !onboarded,
    steps,
    progress: steps.slice(0, 3).filter((step) => step.done).length,
    complete: () => { write(true); },
    restart: () => { write(false); },
  };
}
