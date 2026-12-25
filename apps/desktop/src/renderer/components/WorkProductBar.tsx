import { STR } from "../strings";
import type { ProductKind } from "../derived/work-surface";
import "./work-product-bar.css";

export function WorkProgressStrip(props: { running: boolean; phaseLabel: string }): React.JSX.Element | null {
  if (!props.running) return null;
  return (
    <div className="work-progress-strip" role="status" aria-live="polite">
      {STR.workProduct.progress.replace("{phase}", props.phaseLabel || STR.workProduct.working)}
    </div>
  );
}

export function WorkProductBar(props: {
  kind: ProductKind;
  summary: string;
  hint?: string;
  showAccept: boolean;
  onPreview: () => void;
  onPick: () => void;
  onTryRun: () => void;
  onReveal: (() => void) | undefined;
  onAccept: () => void;
  onRevise: () => void;
}): React.JSX.Element | null {
  if (props.kind === "working" && !props.showAccept) return null;
  if (props.kind === "unsupported" && !props.showAccept) return null;
  const showDiagnosis = props.kind === "webpage" || props.kind === "try-run";
  const title = props.kind === "webpage" ? STR.workProduct.webpageTitle
    : props.kind === "try-run" ? STR.workProduct.tryRunTitle
    : STR.workProduct.readyTitle;
  return (
    <section className="work-product-bar" aria-label={STR.workProduct.aria}>
      <div className="wpb-title">{title}</div>
      {showDiagnosis && props.summary !== "" && <div className="wpb-summary">{props.summary}</div>}
      {showDiagnosis && props.hint !== undefined && props.hint !== "" && <div className="wpb-summary">{props.hint}</div>}
      <div className="wpb-actions">
        {props.kind === "webpage" && (
          <>
            <button type="button" className="mini-btn" onClick={props.onPreview}>{STR.workProduct.view}</button>
            <button type="button" className="mini-btn" onClick={props.onPick}>{STR.workProduct.pick}</button>
          </>
        )}
        {props.kind === "try-run" && (
          <>
            <button type="button" className="mini-btn" onClick={props.onTryRun}>{STR.workProduct.tryRun}</button>
          </>
        )}
        {props.onReveal !== undefined && (
          <button type="button" className="mini-btn" onClick={props.onReveal}>{STR.workProduct.reveal}</button>
        )}
        {props.showAccept && (
          <>
            <button type="button" className="mini-btn" onClick={props.onAccept}>{STR.workProduct.accept}</button>
            <button type="button" className="mini-btn" onClick={props.onRevise}>{STR.workProduct.revise}</button>
          </>
        )}
      </div>
    </section>
  );
}
