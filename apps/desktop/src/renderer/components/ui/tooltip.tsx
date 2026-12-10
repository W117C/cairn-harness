import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function UiTooltip(props: {
  text: string;
  children: (descriptionId: string) => ReactNode;
}): React.JSX.Element {
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;

  useEffect(() => {
    const tip = ref.current;
    if (tip === null) return;
    if (!visible) {
      if (tip.matches(":popover-open")) tip.hidePopover();
      return;
    }
    if (!tip.matches(":popover-open")) tip.showPopover();

    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
    };
    document.addEventListener("keydown", dismiss, true);
    return () => { document.removeEventListener("keydown", dismiss, true); };
  }, [visible]);

  const child = props.children(id);
  return (
    <span
      className="ui-tooltip-anchor"
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        setHovered(true);
        setDismissed(false);
      }}
      onPointerLeave={() => { setHovered(false); }}
      onFocus={() => { setFocused(true); setDismissed(false); }}
      onBlur={() => { setFocused(false); }}
    >
      {child}
      <span ref={ref} className="ui-tooltip" id={id} role="tooltip" hidden={!visible} {...{ popover: "manual" }}>{props.text}</span>
    </span>
  );
}
