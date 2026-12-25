// 记忆系统页（2026-11-05 重做：内容前置卡片网格 —— Mem0/Letta 的开源记忆 UI 语言：
// 正文前两行直接上卡，元信息退为卡脚；层别徽标随卡走。搜索/筛选/排序/导出/详情抽屉/删除全保留）。
import { Fragment, useEffect, useMemo, useState } from "react";
import { BookOpen, Brain } from "lucide-react";
import type { MemorySnapshot, MemoryTopicPayload } from "../../../../../src/main/ipc-protocol";
import { renderInline } from "../markdown";
import { bodyLines, fullTime, indexLines, memoryExportMarkdown, memoryRows, memorySemanticGroup, relativeTime } from "../memory-view";
import { PAGE_CONTEXT_ITEMS } from "../navigation";
import { useNow } from "../useNow";
import { ConfirmDialog } from "./ConfirmDialog";
import { PageFrame } from "./PageFrame";
import { EmptyState } from "./settings-ui";
import { Drawer, Notice } from "./app-page-chrome";

type MemoryStatusValue = NonNullable<MemoryTopicPayload["status"]>;

function tierLabel(tier: MemoryTopicPayload["tier"]): string {
  switch (tier) {
    case "session": return "会话";
    case "rule": return "规则";
    case "preference": return "偏好";
    case "candidate": return "候选";
    default: return "未分级";
  }
}

function statusLabel(status: MemoryTopicPayload["status"]): string {
  switch (status) {
    case "paused": return "已暂停";
    case "revoked": return "已停用";
    default: return "生效中";
  }
}

function sourceLabel(source: string | undefined): string {
  switch (source) {
    case "user_explicit": return "用户明示";
    case "user_override": return "用户覆盖";
    case "session_distill": return "会话沉淀";
    case "statistical_candidate": return "统计候选";
    default: return source ?? "未标注";
  }
}

export async function updateMemoryTopicStatus(
  layer: "project" | "global",
  topic: string,
  status: MemoryStatusValue,
  deps: {
    setMemoryStatus: (scope: "project" | "global", topic: string, status: MemoryStatusValue) => Promise<{ ok: boolean; error?: string }>;
    onError: (m: string) => void;
    onSuccess: (notice: string) => void;
    refresh: () => void;
  },
): Promise<void> {
  const r = await deps.setMemoryStatus(layer, topic, status);
  if (!r.ok) {
    deps.onError(r.error ?? "更新状态失败");
  } else {
    deps.onSuccess(status === "paused" ? "已暂停该记忆" : status === "revoked" ? "已停用该记忆" : "已恢复该记忆");
    deps.refresh();
  }
}

export function MemoryPane(props: {
  snap: MemorySnapshot;
  onError: (m: string) => void;
  refresh: () => void;
  filter?: string;
  onFilter?: (filter: string) => void;
  /** 直达设置·高级的「记忆与成本」（沉淀开关在那里，记忆页此前无处可去）。 */
  onOpenMemorySettings?: () => void;
  initialSelected?: string | null;
}): React.JSX.Element {
  const memory = props.snap;
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState("all");
  const [sortByName, setSortByName] = useState(false);
  const [sel, setSel] = useState<string | null>(props.initialSelected ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const now = useNow();
  // 删除主题确认（2026-10-17：原生 confirm → 产品自绘卡）
  const [topicAsk, setTopicAsk] = useState<{ layer: "project" | "global"; topic: string } | null>(null);
  const filter = props.filter ?? localFilter;
  const setFilter = props.onFilter ?? setLocalFilter;
  const sorted = useMemo(
    () => memoryRows(memory, query, filter, sortByName),
    [memory, query, filter, sortByName],
  );
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of sorted) {
      const g = memorySemanticGroup(row.topic);
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return counts;
  }, [sorted]);
  // 「全部」下按语义分组：同类主题挨在一起，层别仍由卡片徽标表达；筛选到单层时不重复组头。
  const grouped = filter === "all";
  const [selLayer, selTopic] = sel === null ? [null, null] : [sel.slice(0, sel.indexOf(":")), sel.slice(sel.indexOf(":") + 1)];
  const selected = useMemo(
    () => sorted.find((row) => row.layer === selLayer && row.topic.topic === selTopic)?.topic ?? null,
    [sorted, selLayer, selTopic],
  );
  const selectedLayer = selLayer === "project" ? memory.project : memory.global;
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
  const updateStatus = async (layer: "project" | "global", topic: string, status: MemoryStatusValue): Promise<void> => {
    setStatusBusy(true);
    setNotice(null);
    try {
      await updateMemoryTopicStatus(layer, topic, status, {
        setMemoryStatus: window.agent.setMemoryStatus,
        onError: props.onError,
        onSuccess: setNotice,
        refresh: props.refresh,
      });
    } catch (err) {
      props.onError(`更新状态失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStatusBusy(false);
    }
  };
  // 批 6（总纲阶段 3-3）：数据为 0 时只显示 EmptyState，不摆统计卡与筛选。
  if (memory.project.topics.length + memory.global.topics.length === 0) {
    return (
      <PageFrame
        title="记忆"
        subtitle="记住你的偏好和项目背景，下次对话无需重复说明；你随时可以查看、暂停或删除。"
        search={{ label: "搜索记忆", value: query, onChange: setQuery }}
        onRefresh={props.refresh}
        filters={PAGE_CONTEXT_ITEMS.memory}
        activeFilter={filter}
        onFilter={setFilter}
      >
        <EmptyState
          icon={<Brain size={22} />}
          title="还没有记忆"
          desc="Cairn 会在对话中记下项目约定和你的偏好。"
          {...(props.onOpenMemorySettings !== undefined
            ? { action: <button className="mini-btn primary" title="自动沉淀、跨文件波及等开关在设置·高级里" onClick={props.onOpenMemorySettings}>记忆设置…</button> }
            : {})}
        />
      </PageFrame>
    );
  }
  return (
    <PageFrame
      title="记忆"
      subtitle="记住你的偏好和项目背景，下次对话无需重复说明；你随时可以查看、暂停或删除。"
      search={{ label: "搜索记忆", value: query, onChange: setQuery }}
      onRefresh={props.refresh}
      filters={PAGE_CONTEXT_ITEMS.memory}
      activeFilter={filter}
      onFilter={setFilter}
    >
      <div className="memory-toolbar">
        <div className="ap-toolbar">
          <div className="memory-sort-seg" role="group" aria-label="记忆排序">
            <button type="button" className={"page-frame-chip" + (!sortByName ? " on" : "")} aria-pressed={!sortByName} onClick={() => setSortByName(false)}>最近更新</button>
            <button type="button" className={"page-frame-chip" + (sortByName ? " on" : "")} aria-pressed={sortByName} onClick={() => setSortByName(true)}>按名称</button>
          </div>
          {(memory.project.pendingExternalRefs.length + memory.global.pendingExternalRefs.length) > 0 && (
            <span className="chip warn" role="status">
              待批引用 {String(memory.project.pendingExternalRefs.length + memory.global.pendingExternalRefs.length)}
            </span>
          )}
          <button className="mini-btn" disabled={exportBusy} onClick={() => { void exportMemory(); }}>
            {exportBusy ? "导出中…" : "导出记忆…"}
          </button>
          {props.onOpenMemorySettings !== undefined && (
            <button className="mini-btn" onClick={props.onOpenMemorySettings} title="自动沉淀、跨文件波及等开关在设置·高级里">
              记忆设置…
            </button>
          )}
        </div>
      </div>
      <div className="ap-actions-row"><Notice text={notice} /></div>
      <div className={"ap-split" + (selected !== null ? " has-drawer" : "")}>
        <div className="memory-grid">
          {sorted.length === 0 && <div className="ap-empty">没有匹配的主题</div>}
          {sorted.map((r, index) => (
            <Fragment key={`${r.layer}:${r.topic.topic}`}>
              {grouped && (index === 0 || memorySemanticGroup(sorted[index - 1]!.topic) !== memorySemanticGroup(r.topic)) && (
                <div className="ap-group-label memory-grid-label">
                  {memorySemanticGroup(r.topic)} · {String(groupCounts.get(memorySemanticGroup(r.topic)) ?? 0)}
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
                  <span className="nm" title={r.topic.topic}>{r.topic.topic}</span>
                  {grouped && <span className="memory-layer-pill">{r.layer === "project" ? "项目" : "全局"}</span>}
                  {r.topic.tier !== undefined && (
                    <span className="memory-layer-pill" data-memory-tier={r.topic.tier}>{tierLabel(r.topic.tier)}</span>
                  )}
                  {(r.topic.status === "paused" || r.topic.status === "revoked") && (
                    <span className="memory-layer-pill" data-memory-status={r.topic.status}>
                      {statusLabel(r.topic.status)}
                    </span>
                  )}
                </span>
                <span className="memory-card-body">
                  {r.topic.body.trim() === "" ? <span className="memory-card-none">暂无正文</span>
                    : bodyLines(r.topic.body).slice(0, 2).map((line, i) => (
                      <span key={String(i)} className="memory-card-line">{renderInline(line, false, "text")}</span>
                    ))}
                </span>
                <span className="memory-card-foot" title={fullTime(r.topic.modified)}>
                  {relativeTime(r.topic.modified, now)}
                  {r.topic.source !== undefined && ` · ${sourceLabel(r.topic.source)}`}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
        {selected !== null && (
          <Drawer
            key={sel}
            title={selected.topic}
            sub={`${selLayer === "project" ? "项目层" : "全局层"} · ${String(selected.bytes)} B · ${relativeTime(selected.modified, now)}`}
            subTitle={fullTime(selected.modified)}
            onClose={() => setSel(null)}
          >
            {/* D（2026-10-16 记忆页重做）：顺序 = 标题+元信息 → 主题正文 → 索引 → 待批外部引用 → 治理与来源 → 删除（底置）。
                主题正文 v13 接通：正文随快照来（frontmatter 已剥）；空正文给一句话回落，不摆空壳。 */}
            <section className="ap-sec">
              <h3>主题正文</h3>
              {bodyLines(selected.body).length === 0 && <div className="ap-empty">此主题暂无正文</div>}
              <div className="ap-drawer-body">
                {bodyLines(selected.body).map((line, i) => (
                  <div key={String(i)} className="ap-body-line">{renderInline(line)}</div>
                ))}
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
            <section className="ap-sec">
              <h3>治理与来源</h3>
              <div className="ap-kv">层级：{selected.tier !== undefined ? `${tierLabel(selected.tier)} (${selected.tier})` : "未分级"}</div>
              <div className="ap-kv" data-memory-status={selected.status ?? "active"}>状态：{statusLabel(selected.status)}</div>
              <div className="ap-kv">来源：{selected.source !== undefined ? `${sourceLabel(selected.source)} (${selected.source})` : "未标注"}</div>
              {selected.confirmedAt !== undefined && (
                <div className="ap-kv" title={selected.confirmedAt}>确认时间：{fullTime(selected.confirmedAt)}</div>
              )}
              {selected.supersedes !== undefined && (
                <div className="ap-kv">取代旧规则：{selected.supersedes}</div>
              )}
            </section>
            {/* D：危险操作收进面板底部——描边红小按钮 + 二次确认（ConfirmDialog）。 */}
            <div className="ap-drawer-foot">
              <section className="ap-sec">
                <h3>状态控制</h3>
                <div className="ap-actions-row">
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={statusBusy}
                    onClick={() => {
                      const nextStatus: MemoryStatusValue = selected.status === "paused" || selected.status === "revoked" ? "active" : "paused";
                      void updateStatus(selLayer as "project" | "global", selected.topic, nextStatus);
                    }}
                  >
                    {selected.status === "paused" || selected.status === "revoked" ? "恢复" : "暂停"}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={statusBusy || selected.status === "revoked"}
                    onClick={() => {
                      void updateStatus(selLayer as "project" | "global", selected.topic, "revoked");
                    }}
                  >
                    停用
                  </button>
                </div>
              </section>
              <section className="ap-sec">
                <h3>删除</h3>
                <div className="ap-kv">只有你能删（模型没有删除权）；删除后无法恢复。</div>
                <button
                  className="mini-btn danger-text"
                  onClick={() => { setTopicAsk({ layer: selLayer as "project" | "global", topic: selected.topic }); }}
                >删除这条记忆</button>
              </section>
            </div>
          </Drawer>
        )}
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
