// 第 1312 页：@ 引用菜单从 Composer 拆出（模糊搜索/防抖/选中态仍由 Composer 持有）。
// 分工同 ComposerAttachMenu：菜单只把 state 摆成行，命中选择与悬停高亮由 Composer 注入。
import { FileText, Folder } from "lucide-react";
import { mentionBreadcrumb } from "../../mention";
import { useStrings } from "../../state/locale";

/** @ 引用的一条命中（文件 / 目录）。 */
export interface ComposerMentionHit {
  path: string;
  kind: "file" | "directory";
}

/** @ 引用的菜单态：Composer 持有（含防抖序号与结果），菜单只读。 */
export interface ComposerMentionState {
  start: number;
  query: string;
  hits: ComposerMentionHit[] | null;
  note?: string;
  truncated?: boolean;
  active: number;
}

export function ComposerMentionMenu(props: {
  state: ComposerMentionState;
  list: readonly ComposerMentionHit[];
  onChoose: (hit: ComposerMentionHit) => void;
  onHover: (index: number) => void;
}): React.JSX.Element {
  const STR = useStrings();
  const mention = props.state;
  const mentionList = props.list;
  return (
    <div className="mention-menu pop show" role="listbox" aria-label={STR.composer.mentionAria}>
      {mention.hits === null && <div className="menu-note">{STR.common.loading}</div>}
      {mention.hits !== null && mentionList.length === 0 && (
        <div className="menu-note">{mention.note ?? STR.composer.mentionEmpty}</div>
      )}
      {mentionList.map((hit, i) => {
        const crumb = mentionBreadcrumb(hit.path);
        return (
          <button
            key={`${hit.kind}:${hit.path}`}
            className={"menu-item" + (i === mention.active ? " on" : "")}
            role="option"
            aria-selected={i === mention.active}
            onMouseDown={(e) => { e.preventDefault(); props.onChoose(hit); }}
            onMouseEnter={() => { props.onHover(i); }}
          >
            <span className="mi-ico" aria-hidden="true">{hit.kind === "directory" ? <Folder size={12} /> : <FileText size={12} />}</span>
            <span>{crumb.name}{hit.kind === "directory" ? "/" : ""}</span>
            <span className="sub">{crumb.dir}</span>
          </button>
        );
      })}
      {mention.hits !== null && mentionList.length > 0 && mention.note !== undefined && (
        <div className="menu-note">{mention.note}</div>
      )}
      {/* 无结果时不摆「↑↓ 选择 · ⏎ 引用」——没有可选项的按键说明是误导。 */}
      {mentionList.length > 0 && <div className="menu-note">{STR.composer.mentionNav}</div>}
    </div>
  );
}
