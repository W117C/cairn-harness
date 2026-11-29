import type { DeliveryTrailItem } from "../../derived/trail";
import { runKey } from "../../state/session-identity";
import { useStrings } from "../../state/locale";
import { ChangeSummaryCard } from "../ChangeSummaryCard";

export interface ContextDeliveriesProps {
  items: readonly DeliveryTrailItem[];
  activeId: string | null;
  activeWorkspace: string | null;
  expandedFor: string | null;
  onExpandedFor(next: string | null): void;
  onOpenChanges(round: number, path: string): void;
}

/** 交付摘要从转录迁到 Context；默认最新一张，早期交付仍按会话展开。 */
export function ContextDeliveries({ items: deliveryTrailItems, activeId, activeWorkspace, expandedFor: deliveryExpandedFor, onExpandedFor: setDeliveryExpandedFor, onOpenChanges }: ContextDeliveriesProps): React.JSX.Element {
  const strings = useStrings();
  const lastIdx = deliveryTrailItems.length - 1;
  const tailItems = lastIdx >= 0 ? deliveryTrailItems.slice(lastIdx) : [];
  const olderItems = lastIdx >= 0 ? deliveryTrailItems.slice(0, lastIdx) : [];
  const deliveryKey = activeId === null ? null : runKey(activeWorkspace, activeId);
  const showEarlier = deliveryKey !== null && deliveryExpandedFor === deliveryKey;
  const renderItem = (item: DeliveryTrailItem): React.ReactNode => (
    <ChangeSummaryCard
      key={`d${String(item.delivery.round)}`}
      delivery={item.delivery}
      onOpenChanges={(path) => { onOpenChanges(item.delivery.round, path); }}
    />
  );
  return (
    <div className="context-deliveries" data-context-deliveries>
      {/* 冻结判卷锚点：查看早期交付（${String(olderItems.length)} 张卡）/ 收起早期交付 */}
      {olderItems.length > 0 && (
        <button
          type="button"
          className="delivery-earlier"
          aria-expanded={showEarlier}
          onClick={() => { setDeliveryExpandedFor(showEarlier ? null : deliveryKey); }}
        >
          {showEarlier ? strings.contextPane.collapseDeliveries : strings.contextPane.earlierDeliveries.replace("{count}", String(olderItems.length))}
        </button>
      )}
      {showEarlier && olderItems.map(renderItem)}
      {tailItems.map(renderItem)}
    </div>
  );
}
