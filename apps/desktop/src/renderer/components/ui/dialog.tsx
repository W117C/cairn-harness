import { useEffect, useId, useRef, type ReactNode } from "react";
import { useNativeViewOcclusion } from "../../state/native-view-occlusion";
import { scheduleAfterOverlayDismissal } from "../overlay-focus";

export function UiDialog(props: {
  title: ReactNode;
  description?: string;
  headerAction?: ReactNode;
  role?: "dialog" | "alertdialog";
  className?: string;
  onClose: () => void;
  children: ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useNativeViewOcclusion(true);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    let trigger: HTMLElement | null = null;
    const cancelOpen = scheduleAfterOverlayDismissal(() => {
      trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    });

    return () => {
      cancelOpen();
      if (dialog.open) dialog.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={props.className === undefined ? "ui-dialog" : `ui-dialog ${props.className}`}
      role={props.role ?? "dialog"}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={props.description === undefined ? undefined : descriptionId}
      data-modal-surface="true"
      {...{ closedby: "any" }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <div className="ui-dialog-head modal-head">
        <h2 className="ui-dialog-title" id={titleId}>{props.title}</h2>
        {props.headerAction}
      </div>
      {props.description !== undefined && <p className="ui-dialog-description" id={descriptionId}>{props.description}</p>}
      {props.children}
    </dialog>
  );
}
