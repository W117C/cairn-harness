// 快捷键速查段——2026-11-12（第 1067 页）从 settings-sections.tsx 按区拆分至此，
// 沿用 GeneralSection / McpSection / HooksSection 的 settings/ 子文件 + monolith 重导出模式（对外 API 面不变）。
// 2026-12-03 控件统一第 4 批：自写 kx-* 行壳换成 ui/Section + ui/Card + ui/Row；
// 键帽仍用 .kx-keys（同一枚键的样子全应用只有一套），文案与分组不变。
import { STR } from "../../strings";
import { Card, Row, Section } from "../ui";
import { SHORTCUT_GROUPS } from "../../shortcuts";

/** 快捷键（P3-3 · brief 九节）：核心表渲染自 SHORTCUTS（单一事实源——Sidebar/命令面板 tooltip 同源）；
 *  完整速查（含窗格/视图键）按 ⌘/ 弹层。 */
export function ShortcutsSection(): React.JSX.Element {
  return (
    /* 2026-11-02：此前只列 13 条核心键，但 ⌘/ 弹层有 40+ 条（含窗格/视图/查找族）——
       同一件事两份数据，设置页成了精简版。现在直接渲染完整分组表（SHORTCUT_GROUPS，
       与 ⌘/ 弹层同一事实源）；核心键仍由 SHORTCUTS 承担 tooltip 取键。 */
    /* 2026-11-16（移植 R3 A 档）：「完整速查表按 ⌘/…」段 hint 删——这一页本身就是完整表。 */
    <Section title={STR.shortcutsSection.title}>
      {SHORTCUT_GROUPS.map((g) => (
        <Section key={g.title} title={g.title}>
          <Card>
            {g.rows.map((row) => (
              <Row
                key={`${g.title}:${row.keys}:${row.what}`}
                label={<span className="kx-what">{row.what}</span>}
                control={<kbd className="kx-keys">{row.keys}</kbd>}
              />
            ))}
          </Card>
        </Section>
      ))}
    </Section>
  );
}
