/**
 * popover-listbox 选择器（专用原语，非设置行控件）。
 *
 * 边界：设置页的选择走 `SelectRow`（原生 `<select>`，业主裁决：小尺寸/内嵌弹窗原生最稳），
 * 本组件只给需要自定义弹层定位与键盘导航（Home/End/方向键/activedescendant）的场景。
 * 拿它替 SelectRow 会同时丢掉原生弹层的无障碍免费实现并引入定位/互斥债——禁止。
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export function UiSelect<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}): React.JSX.Element {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeValue, setActiveValue] = useState<T | null>(null);
  const options = props.options.map((option, index) => ({ ...option, id: `${listId}-${String(index)}` }));
  const enabled = options.filter((option) => option.disabled !== true);
  const selected = options.find((option) => option.value === props.value);
  const disabled = props.disabled === true || enabled.length === 0;
  const expanded = open && !disabled;
  const active = enabled.find((option) => option.value === activeValue)
    ?? enabled.find((option) => option.value === props.value)
    ?? enabled[0];
  const activeId = active?.id;

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    const list = listRef.current;
    if (!expanded || list === null) return;
    if (!list.matches(":popover-open")) list.showPopover();
    if (activeId !== undefined) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, expanded]);

  const commit = (value?: T): void => {
    setOpen(false);
    if (value !== undefined && value !== props.value) props.onChange(value);
  };

  const move = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const { key } = event;
    if (expanded && key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (expanded && (key === "Enter" || key === " ")) {
      event.preventDefault();
      commit(active?.value);
      return;
    }
    const index = active === undefined ? 0 : enabled.indexOf(active);
    let next: number;
    switch (key) {
      case "Home": next = 0; break;
      case "End": next = enabled.length - 1; break;
      case "ArrowDown": next = expanded ? Math.min(index + 1, enabled.length - 1) : index; break;
      case "ArrowUp": next = expanded ? Math.max(index - 1, 0) : 0; break;
      default: return;
    }
    event.preventDefault();
    setActiveValue(enabled[next]?.value ?? null);
    setOpen(true);
  };

  return (
    <div className="ui-list-select">
      <button
        type="button"
        className="ui-list-select-trigger"
        role="combobox"
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded ? activeId : undefined}
        disabled={disabled}
        onKeyDown={move}
        onClick={() => {
          if (!expanded) setActiveValue(null);
          setOpen(!expanded);
        }}
        onBlur={() => { if (expanded) commit(active?.value); }}
      >
        {selected?.label ?? props.label}
      </button>
      {expanded && (
        <div ref={listRef} className="ui-list-select-options" id={listId} role="listbox" aria-label={props.label} {...{ popover: "manual" }}>
          {options.map((option) => (
            <div
              key={option.value}
              id={option.id}
              role="option"
              aria-selected={option.value === props.value}
              aria-disabled={option.disabled}
              data-active={option.id === activeId}
              onPointerDown={(event) => { event.preventDefault(); }}
              onClick={() => { if (option.disabled !== true) commit(option.value); }}
            >
              {option.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
