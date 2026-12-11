import "./dom-host-install";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

export function render(node: ReactNode, host: HTMLElement): Root {
  const root = createRoot(host);
  act(() => root.render(node));
  return root;
}
