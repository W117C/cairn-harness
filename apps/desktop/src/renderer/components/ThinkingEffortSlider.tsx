import { RotateCcw } from "lucide-react";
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

  const isBinary = props.levels.length <= 2;

  return (
    <div
      className="effort-slider-card"
      data-binary={isBinary ? "true" : undefined}
      data-model={props.modelName !== undefined && props.modelName !== "" ? props.modelName : undefined}
    >
      <div className="effort-slider-head">
        <label htmlFor={!isBinary ? inputId : undefined} className="mp-effort-title">
          {STR.modelPicker.effortLabel}
        </label>
        <span className="effort-head-right">
          <span className="effort-current-value">{currentLabel}</span>
          {showReset && (
            <button
              type="button"
              className="effort-reset-btn"
              disabled={props.disabled}
              aria-label={STR.modelPicker.effortReset}
              title={STR.modelPicker.effortReset}
              onClick={() => {
                if (props.defaultLevel !== undefined) props.onChange(props.defaultLevel);
              }}
            >
              <RotateCcw size={11} aria-hidden="true" />
            </button>
          )}
        </span>
      </div>

      {!isBinary && (
        <div className="effort-track-wrap" style={{ "--effort-count": props.levels.length } as CSSProperties}>
          <div className="effort-detents" aria-hidden="true">
            {props.levels.map((lv, idx) => (
              <span
                key={"detent-" + lv}
                className="effort-detent"
                data-active={idx <= currentIndex ? "true" : "false"}
                data-current={idx === currentIndex ? "true" : "false"}
              />
            ))}
          </div>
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
        </div>
      )}

      <div
        className={isBinary ? "mp-effort-seg effort-binary-seg" : "mp-effort-seg effort-ticks"}
        role="group"
        aria-label={STR.modelPicker.effortAria}
      >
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