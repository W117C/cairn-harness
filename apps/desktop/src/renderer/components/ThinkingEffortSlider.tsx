import { BrainCircuit, RotateCcw } from "lucide-react";
import type { CSSProperties } from "react";
import { useId } from "react";
import { useStrings } from "../state/locale";
import { thinkingLevelHint, thinkingLevelLabel } from "./thinking-levels";
import "./thinking-effort-slider.css";

export interface ThinkingEffortSliderProps {
  levels: readonly string[];
  value: string;
  defaultLevel?: string;
  modelName?: string;
  disabled?: boolean;
  onChange: (level: string) => void;
}

export function ThinkingEffortSlider(props: ThinkingEffortSliderProps): React.JSX.Element | null {
  const STR = useStrings();
  const inputId = useId();
  if (props.levels.length === 0) return null;

  const currentIndex = Math.max(0, props.levels.indexOf(props.value));
  const maxIndex = Math.max(0, props.levels.length - 1);
  const currentId = props.levels[currentIndex] ?? props.levels[0]!;
  const currentLabel = thinkingLevelLabel(currentId, STR.modelPicker);
  const currentHint = thinkingLevelHint(currentId, STR.modelPicker);
  const showReset =
    props.defaultLevel !== undefined &&
    props.levels.includes(props.defaultLevel) &&
    currentId !== props.defaultLevel;

  const sliderStyle = {
    "--control-value": currentIndex,
    "--attr-min": 0,
    "--attr-max": maxIndex,
  } as CSSProperties;

  return (
    <div className="effort-slider-card">
      <div className="effort-slider-head">
        <BrainCircuit size={13} className="effort-slider-ico" aria-hidden="true" />
        <label htmlFor={props.levels.length > 1 ? inputId : undefined} className="mp-effort-title">
          {STR.modelPicker.effortLabel}
        </label>
        <span className="effort-current-badge">{currentLabel}</span>
        {props.modelName !== undefined && props.modelName !== "" && (
          <span className="effort-model-tag" title={props.modelName}>{props.modelName}</span>
        )}
        {showReset && (
          <button
            type="button"
            className="effort-reset-btn"
            disabled={props.disabled}
            onClick={() => {
              if (props.defaultLevel !== undefined) props.onChange(props.defaultLevel);
            }}
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>{STR.modelPicker.effortReset}</span>
          </button>
        )}
      </div>

      {props.levels.length > 1 && (
        <input
          id={inputId}
          type="range"
          className="effort-range"
          min={0}
          max={maxIndex}
          step={1}
          value={currentIndex}
          disabled={props.disabled}
          aria-label={STR.modelPicker.effortAria}
          aria-valuetext={currentHint !== "" ? `${currentLabel}（${currentHint}）` : currentLabel}
          style={sliderStyle}
          onChange={(e) => {
            const idx = Number(e.currentTarget.value);
            const next = props.levels[idx];
            if (next !== undefined && next !== props.value) props.onChange(next);
          }}
        />
      )}

      <div className="mp-effort-seg effort-ticks" role="group" aria-label={STR.modelPicker.effortAria}>
        {props.levels.map((lv) => (
          <button
            key={"seg-" + lv}
            type="button"
            className="mp-seg-btn"
            data-e={lv}
            aria-pressed={currentId === lv}
            disabled={props.disabled}
            title={thinkingLevelHint(lv, STR.modelPicker)}
            onClick={() => props.onChange(lv)}
          >
            {thinkingLevelLabel(lv, STR.modelPicker)}
          </button>
        ))}
      </div>
    </div>
  );
}
