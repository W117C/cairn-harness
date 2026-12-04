import { CUSTOM_INSTRUCTIONS_MAX_BYTES } from "../../../../../../src/user-instructions";
import { STR } from "../../strings";
import { Button, Row } from "../ui";
import "./agent-settings.css";

/** 个性化（2026-12-03 控件统一第 4 批）：外壳走 ui/Row + ui/Button；
 *  多行输入仍是 textarea（ui 套件只有单行 TextInput），行为与文案不动。 */
export function PersonalizationSection(props: {
  saved: string;
  draft: string | null;
  onDraft: (draft: string | null) => void;
  onSave: (value: string) => Promise<void>;
  saving: boolean;
  unavailable: boolean;
}): React.JSX.Element {
  const value = props.draft ?? props.saved;
  const bytes = new TextEncoder().encode(value).length;
  const dirty = value !== props.saved;
  const saveable = dirty && bytes <= CUSTOM_INSTRUCTIONS_MAX_BYTES && !props.saving && !props.unavailable;

  const save = (): void => {
    if (saveable) void props.onSave(value);
  };

  return (
    <form className="agent-settings-editor" onSubmit={(event) => { event.preventDefault(); save(); }}>
      {/* 原生 label 关联（2026-12-03 评审 m3）：可视标签由 Row 承担，这里保留一枚
          visually-hidden 的 <label htmlFor>，读屏/辅助技术拿到的仍是真正的表单标签，
          不是只靠 aria-label 的替代名。 */}
      <label htmlFor="custom-instructions" className="agent-settings-sr-label">{STR.personalization.label}</label>
      <Row
        label={STR.personalization.label}
        stacked
        control={
          <textarea id="custom-instructions" className="agent-settings-textarea" value={value} rows={9}
            placeholder={STR.personalization.placeholder}
            aria-describedby="custom-instructions-limit"
            aria-invalid={bytes > CUSTOM_INSTRUCTIONS_MAX_BYTES}
            disabled={props.saving || props.unavailable}
            onChange={(event) => props.onDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                save();
              }
            }}
          />
        }
      />
      <div className="agent-settings-actions">
        <span className="sp-note" id="custom-instructions-limit">
          {bytes.toLocaleString()} / {CUSTOM_INSTRUCTIONS_MAX_BYTES.toLocaleString()} {STR.personalization.bytesSuffix}
          {bytes > CUSTOM_INSTRUCTIONS_MAX_BYTES ? STR.personalization.overLimit : dirty ? STR.personalization.dirty : ""}
        </span>
        <Button tone="ghost" disabled={!dirty || props.saving} onClick={() => props.onDraft(null)}>{STR.personalization.cancel}</Button>
        <Button tone="primary" type="submit" disabled={!saveable}>{props.saving ? STR.personalization.saving : STR.personalization.save}</Button>
      </div>
    </form>
  );
}
