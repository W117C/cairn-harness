import { STR } from "../strings";

export function WorkResultCard(props: {
  summary: string;
  canPreview: boolean;
  onPreview: () => void;
  onExport: () => void;
}): React.JSX.Element {
  return (
    <div className="work-result-card" role="status" aria-label={STR.workResult.aria}>
      <p className="work-result-summary">{props.summary}</p>
      <div className="work-result-actions">
        {props.canPreview && (
          <button type="button" className="btn-ghost" onClick={props.onPreview}>{STR.workResult.view}</button>
        )}
        <button type="button" className="btn-ghost" onClick={props.onExport}>{STR.workResult.takeaway}</button>
      </div>
    </div>
  );
}
