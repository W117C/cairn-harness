import type { KeyboardEvent, ReactNode, RefObject, TextareaHTMLAttributes } from "react";

export interface ComposerEditorProps {
  value: string;
  onChange(value: string): void;
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void;
  placeholder: string;
  disabled: boolean;
  textareaRef: RefObject<HTMLTextAreaElement>;
  attachments: ReactNode;
  mirror?: ReactNode;
  mirrored?: boolean;
  rowExtras?: ReactNode;
  textareaProps?: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className" | "defaultValue" | "disabled" | "onChange" | "onKeyDown" | "placeholder" | "ref" | "rows" | "value">;
}

export function ComposerEditor({
  value,
  onChange,
  onKeyDown,
  placeholder,
  disabled,
  textareaRef,
  attachments,
  mirror,
  mirrored = false,
  rowExtras,
  textareaProps,
}: ComposerEditorProps): React.JSX.Element {
  return (
    <div className="composer-editor" data-cds="ChatComposerEditor">
      {attachments}
      <div className="row2">
        <div className="composer-text-stack">
          {mirror}
          <textarea
            {...textareaProps}
            className={mirrored ? "mirrored" : undefined}
            data-composer-input="true"
            ref={textareaRef}
            rows={1}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        {rowExtras}
      </div>
    </div>
  );
}
