import type { StreamRow } from "./stream";

export interface PostSendSuggestionsProjection {
  visible: boolean;
  items: readonly string[];
}

export function projectPostSendSuggestions(
  rows: readonly StreamRow[],
  candidates: readonly string[],
  running: boolean = false,
): PostSendSuggestionsProjection {
  const last = rows.at(-1);
  const visible = !running && candidates.length > 0 && last?.kind === "assistant" && last.live === false;
  return { visible, items: visible ? candidates.slice(0, 4) : [] };
}
