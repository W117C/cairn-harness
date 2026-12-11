// 时间线窗格（P3-2 检查器「时间线」Tab = Cairn 核心卖点的可见面）：事件日志 → 步骤序列，
// 点击一步跳到对话中的对应位置（App 经 data-event-id 锚 scrollIntoView；折叠轮先展开）。
// 数据面 = projections.timelineItems（纯函数：只取在场字段——不编时间、不摆占位步）。
// 布局 = 竖轴 + 节点圆点；kind 词在窄列（240–420）里最省位：你 / 回复 / 工具 / 用量。
import { relativeTime, type TimelineItem } from "../projections";
import { useNow } from "../useNow";
import { useStrings } from "../state/locale";

export function TimelinePane(props: { items: readonly TimelineItem[]; onJump?: (eventId: number) => void }): React.JSX.Element {
  const now = useNow();
  const strings = useStrings();
  if (props.items.length === 0) {
    return <div className="isp-empty">{strings.timeline.empty}</div>;
  }
  return (
    <ol className="tl-list">
      {props.items.map((it) => (
        <li className="tl-row" key={it.eventId}>
          <button className="tl-item" title={strings.timeline.jump} onClick={() => props.onJump?.(it.eventId)}>
            <span className={`tl-kind ${it.kind}`}>{strings.timeline[it.kind]}</span>
            <span className="tl-label">{it.label}</span>
            {it.at !== undefined && <span className="tl-at">{relativeTime(now, it.at)}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}
