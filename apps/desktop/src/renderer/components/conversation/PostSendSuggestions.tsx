import { QuickStarts } from "../../p2/QuickStarts";
import { useStrings } from "../../state/locale";

export interface PostSendSuggestionsProps {
  items: readonly string[];
  onPick(text: string): void;
}

export function PostSendSuggestions({ items, onPick }: PostSendSuggestionsProps): React.JSX.Element {
  const STR = useStrings();
  return (
    <div className="post-send-suggestions" data-cds="PostSendSuggestions" role="group" aria-label={STR.quickStarts.suggestedNext}>
      <QuickStarts items={items} firstRunSub={null} onPick={onPick} />
    </div>
  );
}
