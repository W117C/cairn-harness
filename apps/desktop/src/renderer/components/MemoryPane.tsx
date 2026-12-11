// 记忆系统页（2026-11-05 重做：内容前置卡片网格 —— Mem0/Letta 的开源记忆 UI 语言：
// 正文前两行直接上卡，元信息退为卡脚；层别徽标随卡走。搜索/筛选/排序/导出/详情抽屉/删除全保留）。
// 2026-12-02 页面骨架迁移：壳交给 PageFrame(PageShell)，小节用 Section + Card，
// 空状态用 ui/EmptyState（一句话），下拉与按钮用 SelectRow / Button；
// 页面不再自带工具栏（.memory-toolbar）、不再自写宽度，也不摆第二枚 h1。
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Brain, Search } from "lucide-react";
import type { MemorySnapshot } from "../../../../../src/main/ipc-protocol";
import { Markdown, renderInline } from "../markdown";
import { bodyLines, fullTime, indexLines, memoryExportMarkdown, memoryRows, memorySemanticGroup, relativeTime } from "../memory-view";
import { PAGE_CONTEXT_ITEMS } from "../navigation";
import { useNow } from "../useNow";
import { ConfirmDialog } from "./ConfirmDialog";
import { PageFrame } from "./PageFrame";
import { Button, EmptyState } from "./ui";
import { MEMORY_STR } from "./strings-memory";
import { Drawer, Notice } from "./app-page-chrome";

/** 记忆标题：**只有真的被截断才弹提示**，且提示在标题上方（2026-12-03 业主第 1 条）。
 *
 *  原来的 `title=` 是系统提示：位置由系统决定，实测会压在卡片正文上——而正文才是这张卡要读的东西。
 *  这里改成自绘：量 scrollWidth > clientWidth 才弹；`bottom:100%` 把它放到标题上方，
 *  正文在下方，两者不重叠。完整显示时**不弹**（提示只说一次，别复述屏幕上的字）。
 *  读屏不吃这条：卡片的 aria-label 已含完整主题名。 */
function MemoryTitle(props: { text: string }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [tip, setTip] = useState(false);
  const measure = (): void => {
    const el = ref.current;
    setTip(el !== null && el.scrollWidth > el.clientWidth + 1);
  };
  return (
    <span className="nm" ref={ref} onMouseEnter={measure} onMouseLeave={() => { setTip(false); }}>
      {props.text}
      {tip && <span className="nm-tip" role="tooltip">{props.text}</span>}
    </span>
  );
}

export function MemoryPane(props: {
  snap: MemorySnapshot;
  onError: (m: string) => void;
  refresh: () => void;
  filter?: string;
  onFilter?: (filter: string) => void;
  /** 直达设置·高级的「记忆与成本」（沉淀开关在那里，记忆页此前无处可去）。 */
  onOpenMemorySettings?: () => void;
}): React.JSX.Element {
  const memory = props.snap;
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState("all");
  const [sortByName, setSortByName] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const now = useNow();
  // 删除主题确认（2026-10-17：原生 confirm → 产品自绘卡）
  const [topicAsk, setTopicAsk] = useState<{ layer: "project" | "global"; topic: string } | null>(null);
  const filter = props.filter ?? localFilter;
  const setFilter = props.onFilter ?? setLocalFilter;
  // 第 1127 页：记忆行只在 snapshot/搜索/筛选/排序变化时重建，选中与导出状态不重扫。
  const sorted = useMemo(() => memoryRows(memory, query, filter, sortByName), [memory, query, filter, sortByName]);
  // 「全部」下按语义分组：同类主题挨在一起，层别仍由卡片徽标表达；筛选到单层时不重复组头。
  const grouped = filter === "all";
  const [selLayer, selTopic] = sel === null ? [null, null] : [sel.slice(0, sel.indexOf(":")), sel.slice(sel.indexOf(":") + 1)];
  // 第 1129 页：选中主题的查找也按 sorted/层/主题记忆，导出忙碌等局部状态不重扫。
  const selected = useMemo(() => sorted.find((row) => row.layer === selLayer && row.topic.topic === selTopic)?.topic ?? null, [sorted, selLayer, selTopic]);
  const selectedLayer = selLayer === "project" ? memory.project : memory.global;
  // 第 1121 页：正文行只 split 一次；空态判断与逐行渲染共用同一结果。
  const selectedBody = selected === null ? [] : bodyLines(selected.body);
  useEffect(() => {
    if (sel !== null && selected === null) setSel(null);
  }, [sel, selected]);
  const exportMemory = async (): Promise<void> => {
    setExportBusy(true);
    setNotice(null);
    try {
      const r = await window.agent.exportMemory(memoryExportMarkdown(memory), "cairn-memory.md");
      if (r.ok) setNotice(`已导出：${r.path ?? "记忆文件"}`);
      else if (r.canceled !== true) props.onError(`导出记忆失败：${r.error ?? "未知原因"}`);
    } catch (err) {
      props.onError(`导出记忆失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExportBusy(false);
    }
  };
  const pendingRefs = memory.project.pendingExternalRefs.length + memory.global.pendingExternalRefs.length;
  // 页头动作走 PageShell.tools（与搜索/筛选同一行）：导出与记忆设置各一枚按钮。
  const headerActions = (
    <>
      <Button onClick={() => { void exportMemory(); }} disabled={exportBusy} title={MEMORY_STR.exportTip}>
        {exportBusy ? "导出中…" : "导出记忆…"}
      </Button>
      {props.onOpenMemorySettings !== undefined && (
        <Button onClick={props.onOpenMemorySettings} title={MEMORY_STR.settingsTip}>
          {MEMORY_STR.settingsAction}
        </Button>
      )}
      {/* 2026-12-04（阶段 3C-4）：排序移到工具栏右侧。
          原来它独占一整张卡片（卡里只有一个下拉），那是给一行控件套了一层容器。 */}
      <label className="memory-sort">
        <span className="memory-sort-label">{MEMORY_STR.sortLabel}</span>
        <select
          value={sortByName ? "name" : "recent"}
          onChange={(e) => { setSortByName(e.target.value === "name"); }}
        >
          <option value="recent">{MEMORY_STR.sortRecent}</option>
          <option value="name">{MEMORY_STR.sortName}</option>
        </select>
      </label>
    </>
  );
  /* 计数并进筛选标签（3C-4）：原来「主题 项目层 3 · 全局层 2 · 待批引用 0」
     是一行与筛选标签重复的统计。标签自己带数就够了，不再另起一行。 */
  const memoryFilters = PAGE_CONTEXT_ITEMS.memory.map((f) => {
    const n = f.id === "project" ? memory.project.topics.length
      : f.id === "global" ? memory.global.topics.length
      : memory.project.topics.length + memory.global.topics.length;
    return { ...f, label: `${f.label} ${String(n)}` };
  });
  // 批 6（总纲阶段 3-3）：数据为 0 时只显示 EmptyState，不摆统计与筛选。
  if (memory.project.topics.length + memory.global.topics.length === 0) {
    return (
      <PageFrame
        title="记忆"
        search={{ label: "搜索记忆", value: query, onChange: setQuery }}
        onRefresh={props.refresh}
        filters={PAGE_CONTEXT_ITEMS.memory}
        activeFilter={filter}
        onFilter={setFilter}
      >
        <EmptyState
          icon={<Brain size={22} aria-hidden="true" />}
          text={MEMORY_STR.emptyText}
          {...(props.onOpenMemorySettings !== undefined
            ? { action: <Button onClick={props.onOpenMemorySettings} title={MEMORY_STR.settingsTip}>{MEMORY_STR.settingsAction}</Button> }
            : {})}
        />
      </PageFrame>
    );
  }
  return (
    <PageFrame
      title="记忆"
      actions={headerActions}
      search={{ label: "搜索记忆", value: query, onChange: setQuery }}
      onRefresh={props.refresh}
      filters={memoryFilters}
      activeFilter={filter}
      onFilter={setFilter}
    >
      {/* 2026-12-04（阶段 3C-4）：删掉「主题」小节头与那张只装一个排序下拉的卡片。
          计数已并进上方筛选标签；排序已进工具栏。
          「待批引用」= 记忆里引用了外部来源、还没决定采不采纳的条数
          （memory-handlers.ts:45：既不在 approved 也不在 declined）。
          改成普通话，且**为 0 时不显示** —— 一个恒为 0 的计数是噪声。 */}
      <div className="ap-gridcol">
          {pendingRefs > 0 && (
            <div className="consequence" role="status">
              {MEMORY_STR.scopePending} <strong>{String(pendingRefs)}</strong>
            </div>
          )}
          <Notice text={notice} />
          <div className={"ap-split" + (selected !== null ? " has-drawer" : "")}>
            {sorted.length === 0 ? (
              <EmptyState icon={<Search size={20} aria-hidden="true" />} text={MEMORY_STR.noMatch} />
            ) : (
              <div className="memory-grid">
                {sorted.map((r, index) => (
                  <Fragment key={`${r.layer}:${r.topic.topic}`}>
                    {grouped && (index === 0 || memorySemanticGroup(sorted[index - 1]!.topic) !== memorySemanticGroup(r.topic)) && (
                      <div className="ap-group-label memory-grid-label">
                        {memorySemanticGroup(r.topic)} · {String(sorted.filter((x) => memorySemanticGroup(x.topic) === memorySemanticGroup(r.topic)).length)}
                      </div>
                    )}
                    {/* 内容前置卡（Mem0 语言）：正文前两行直接上卡，元信息退为卡脚——点开才有详情。 */}
                    <button type="button"
                      className={"memory-card" + (sel === `${r.layer}:${r.topic.topic}` ? " on" : "")}
                      aria-label={`查看记忆主题 ${r.topic.topic}`}
                      onClick={() => setSel(`${r.layer}:${r.topic.topic}`)}
                    >
                      <span className="memory-card-head">
                        <BookOpen size={14} aria-hidden="true" />
                        <MemoryTitle text={r.topic.topic} />
                        <span className="memory-layer-pill">{r.layer === "project" ? "项目" : "全局"}</span>
                      </span>
                      <span className="memory-card-body">
                        {r.topic.body.trim() === "" ? <span className="memory-card-none">暂无正文</span>
                          : bodyLines(r.topic.body).slice(0, 2).map((line, i) => (
                            <span key={String(i)} className="memory-card-line">{renderInline(line, false, "text")}</span>
                          ))}
                      </span>
                      {/* 字节数同样收进悬停（与详情抽屉同一口径）：卡脚只留「什么时候改的」。 */}
                      <span className="memory-card-foot" title={`${fullTime(r.topic.modified)} · ${String(r.topic.bytes)} B`}>
                        {relativeTime(r.topic.modified, now)}
                      </span>
                    </button>
                  </Fragment>
                ))}
              </div>
            )}
            {/* 2026-12-05（阶段 4-6）：字节数从元信息行收进悬停提示（subTitle）。
                「349 B」不是读者要做的判断——他不靠文件大小决定读不读这条记忆。 */}
            {selected !== null && (
              <Drawer
                key={sel}
                title={selected.topic}
                sub={`${selLayer === "project" ? "项目层" : "全局层"} · ${relativeTime(selected.modified, now)}`}
                subTitle={`${fullTime(selected.modified)} · ${String(selected.bytes)} B`}
                onClose={() => setSel(null)}
              >
                {/* D（2026-10-16 记忆页重做）：顺序 = 标题+元信息 → 主题正文 → 索引 → 待批外部引用 → 删除（底置）。
                    主题正文 v13 接通：正文随快照来（frontmatter 已剥）；空正文给一句话回落，不摆空壳。 */}
                <section className="ap-sec">
                  <h3>主题正文</h3>
                  {selectedBody.length === 0 && <div className="ap-empty">此主题暂无正文</div>}
                  {/* 2026-12-05（阶段 4-6）：正文按 markdown 渲染。
                      原先逐行 renderInline 只处理行内强调，代码围栅 ``` 以原文上屏（实测），
                      列表也不成列表。改用与对话流同一个 Markdown 组件，不另写一套解析。
                      selectedBody 仍只 split 一次，供空态判断（判卷钉的那个不变量）。 */}
                  <div className="ap-drawer-body">
                    <Markdown text={selected.body} />
                  </div>
                </section>
                <section className="ap-sec">
                  <h3>索引（MEMORY.md）</h3>
                  {selectedLayer.index === null
                    ? <div className="ap-empty">尚无索引</div>
                    : (
                      // E：逐行渲染（行首「- 」已剥；**加粗**/`代码` 交 renderInline，原样上屏问题修在这里）。
                      <div className="ap-index">
                        {indexLines(selectedLayer.index).map((line, i) => (
                          <div key={String(i)} className="ap-index-line">{renderInline(line)}</div>
                        ))}
                      </div>
                    )}
                </section>
                {(memory.project.pendingExternalRefs.length + memory.global.pendingExternalRefs.length > 0) && <section className="ap-sec">
                  <h3>待批外部引用</h3>
                  {/* 摘要里的「待批引用」是两层合计；本层为空时说明另一层的条目仍列在下面（标「另层」）。 */}
                  {selectedLayer.pendingExternalRefs.length === 0 && (
                    <div className="ap-li">
                      <span className="p">本层没有待批引用（摘要里的数字含两层；另一层的在下面标「另层」）</span>
                    </div>
                  )}
                  {selectedLayer.pendingExternalRefs.map((p) => <div key={p} className="ap-li"><span className="kind">引用</span><span className="p">{p}</span></div>)}
                  {(selLayer === "project" ? memory.global : memory.project).pendingExternalRefs.map((p) => (
                    <div key={"other:" + p} className="ap-li"><span className="kind">另层</span><span className="p">{p}</span></div>
                  ))}
                </section>}
                {/* D：危险操作收进面板底部——描边红小按钮 + 二次确认（ConfirmDialog）。 */}
                <div className="ap-drawer-foot">
                  <section className="ap-sec">
                    <h3>删除</h3>
                    <div className="ap-kv">只有你能删（模型没有删除权）；删除后立即生效。</div>
                    <button
                      className="mini-btn danger-text"
                      onClick={() => { setTopicAsk({ layer: selLayer as "project" | "global", topic: selected.topic }); }}
                    >删除主题</button>
                  </section>
                </div>
              </Drawer>
            )}
          </div>
      </div>
      {topicAsk !== null && (
        <ConfirmDialog
          title={`删除记忆主题「${topicAsk.topic}」？`}
          note="删除后立即生效；该主题下的记忆条目一并移除。"
          confirmLabel="删除"
          danger
          onClose={() => setTopicAsk(null)}
          onConfirm={() => {
            const ask = topicAsk;
            setTopicAsk(null);
            void window.agent.deleteMemory(ask.layer, ask.topic).then((r) => {
              if (!r.ok) props.onError(r.error ?? "删除失败");
              else { setSel(null); setNotice("主题已删除"); props.refresh(); }
            }).catch((err: unknown) => props.onError(`删除失败：${err instanceof Error ? err.message : String(err)}`));
          }}
        />
      )}
    </PageFrame>
  );
}
