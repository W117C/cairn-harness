// 插件侧栏/面板视图（供 PluginSurface 按需加载；整页目的地由 PluginsWorkspace 承担）。
import { useEffect, useMemo, useState } from "react";
import { Puzzle } from "lucide-react";
import type { PluginPanelSnapshot } from "../../../../../src/agent/plugins";
import { STR } from "../strings";
import { Switch } from "./Switch";
import { Button, EmptyState, InputRow, ListRow, Row, Section, TechDetails } from "./ui";
import { McpServerRow } from "./McpServerRow";
import { PageFrame } from "./PageFrame";
import { categoryLabel } from "./plugins/labels";
import { Drawer, PaneCard } from "./app-page-chrome";

const LEGACY_PLUGIN_FILTERS = [
  { id: "all", label: "全部" },
  { id: "trusted", label: "已信任" },
  { id: "untrusted", label: "未信任" },
] as const;

export function PluginsPane(props: {
  snap: PluginPanelSnapshot;
  onError: (m: string) => void;
  refresh: () => void;
  /** 快照是按窗口工作区取的；正文也读同一个根——少了它主进程会按最近一轮 run 的工作区找，
   *  点开项目技能时可能读成别的项目（或直接「未找到技能」）。 */
  workspace?: string | null;
  filter?: string;
  onFilter?: (filter: string) => void;
  onInvoke?: (invoke: string) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState("all");
  const [sel, setSel] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [trustBusy, setTrustBusy] = useState<string | null>(null);
  // 插件技能的正文预览（2026-10-18）：按 /plugin:skill 拉一次，展开/收起不重复请求。
  const [bodyFor, setBodyFor] = useState<string | null>(null);
  const [bodies, setBodies] = useState<Record<string, { loading: boolean; text?: string; error?: string }>>({});
  // userConfig 编辑草稿（只存在渲染层；敏感值写入后不回读，输入框保持空=不变）。
  const [ucDraft, setUcDraft] = useState<Record<string, string>>({});
  const [ucBusy, setUcBusy] = useState(false);
  useEffect(() => { setUcDraft({}); }, [sel]);
  const toggleBody = (invoke: string): void => {
    if (bodyFor === invoke) { setBodyFor(null); return; }
    setBodyFor(invoke);
    if (bodies[invoke] !== undefined) return;
    setBodies((prev) => ({ ...prev, [invoke]: { loading: true } }));
    void window.agent.skillBody(invoke, props.workspace ?? undefined).then((r) => {
      setBodies((prev) => ({ ...prev, [invoke]: r.ok ? { loading: false, text: r.body ?? "" } : { loading: false, error: r.error ?? "读取失败" } }));
    }).catch((err: unknown) => {
      setBodies((prev) => ({ ...prev, [invoke]: { loading: false, error: err instanceof Error ? err.message : String(err) } }));
    });
  };
  const plugins = props.snap;
  // 第 1145 页：MCP 汇总结论按快照记忆；抽屉/信任开关等局部状态不重建两张表。
  const mcpSummaries = useMemo(() => plugins.mcpServerSummaries ?? [], [plugins.mcpServerSummaries]);
  const { activeMcpByPlugin, mcpSummaryByKey } = useMemo(() => {
    // 第 1120 页：MCP 激活计数/汇总按一次遍历建表，行与详情不再各自 filter/find。
    const activeMcpByPlugin = new Map<string, number>();
    const mcpSummaryByKey = new Map<string, (typeof mcpSummaries)[number]>();
    for (const s of mcpSummaries) {
      if (s.active) activeMcpByPlugin.set(s.plugin, (activeMcpByPlugin.get(s.plugin) ?? 0) + 1);
      mcpSummaryByKey.set(s.key, s);
    }
    return { activeMcpByPlugin, mcpSummaryByKey };
  }, [mcpSummaries]);
  const activeMcpTools = useMemo(() => plugins.activeMcpTools ?? [], [plugins.activeMcpTools]);
  // 旧快照/手写夹具没有这三格时显示「未记录」，不把缺席读成「没有激活」。
  const hasMcpActiveData = plugins.mcpServerSummaries !== undefined
    || plugins.activeMcpServers !== undefined || plugins.activeMcpTools !== undefined;
  const filter = props.filter ?? localFilter;
  const setFilter = props.onFilter ?? setLocalFilter;
  const q = query.trim().toLowerCase();
  // 第 1139 页：插件行、选中项与所选插件的 MCP 行按输入记忆；抽屉/表单等局部状态不重扫。
  const rows = useMemo(() => plugins.plugins
    .filter((p) => (filter === "all" ? true : filter === "trusted" ? p.trust === "trusted" : p.trust !== "trusted"))
    .filter((p) => (p.name + p.scope).toLowerCase().includes(q)), [plugins.plugins, filter, q]);
  const selected = useMemo(() => sel === null ? null : plugins.plugins.find((x) => x.name === sel) ?? null, [plugins.plugins, sel]);
  const selectedMcp = useMemo(() => selected === null ? [] : plugins.mcpServers.filter((m) => m.plugin === selected.name), [plugins.mcpServers, selected]);
  useEffect(() => { setBodyFor(null); }, [sel]);
  // 批 6（总纲阶段 3-3）：数据为 0 时只显示 EmptyState，不摆统计卡与筛选。
  if (plugins.plugins.length === 0) {
    return (
      <PageFrame
        title="插件"
        search={{ label: "搜索插件", value: query, onChange: setQuery }}
        onRefresh={props.refresh}
        filters={LEGACY_PLUGIN_FILTERS}
        activeFilter={filter}
        onFilter={setFilter}
      >
        <EmptyState icon={<Puzzle size={22} />} text="还没有插件。" />
        <TechDetails><span>插件目录：工作区 .agent/plugins/</span></TechDetails>
      </PageFrame>
    );
  }
  // 双列卡片默认铺 6 张，其余收进「查看…另有 N 项」（与技能中心同款，2026-10-24）。
  const shown = showAll ? rows : rows.slice(0, 6);
  const hidden = rows.length - shown.length;
  return (
    <PageFrame
      title="插件"
      search={{ label: "搜索插件", value: query, onChange: setQuery }}
      onRefresh={props.refresh}
      filters={LEGACY_PLUGIN_FILTERS}
      activeFilter={filter}
      onFilter={setFilter}
    >
      <div className={"ap-split" + (selected !== null ? " has-drawer" : "")}>
        <div className="ap-gridcol">
          {rows.length === 0 && <EmptyState text="没有匹配的插件" />}
          <div className="ap-grid">
            {shown.map((p) => {
              const activeForPlugin = activeMcpByPlugin.get(p.name) ?? 0;
              return (
                <PaneCard
                  key={p.name}
                  ico={p.name.slice(0, 1).toUpperCase()}
                  name={p.name}
                  sub={`${p.scope} · 技能 ${String(p.counts.skills)} · MCP ${String(p.counts.mcp)}${activeForPlugin > 0 ? " · 已激活 " + String(activeForPlugin) : ""}`}
                  trusted={p.trust === "trusted"}
                  trustTitle={p.trust === "trusted" ? "已信任" : "未信任——点卡片查看并决定"}
                  selected={sel === p.name}
                  onOpen={() => setSel(p.name)}
                />
              );
            })}
          </div>
          {hidden > 0 && (
            <Button tone="ghost" onClick={() => setShowAll(true)}>
              查看{shown.slice(-2).map((p) => p.name).join("、")}，另有 {String(hidden)} 项
            </Button>
          )}
        </div>
        {selected !== null && (
          <Drawer key={sel} title={selected.name} sub={`${selected.scope} · 信任态：${selected.trust}`} onClose={() => setSel(null)}>
            <Section title="组成">
              <Row
                label="能力计数"
                desc={`${categoryLabel("skills")} ${String(selected.counts.skills)} · ${categoryLabel("commands")} ${String(selected.counts.commands)} · ${categoryLabel("agents")} ${String(selected.counts.agents)} · ${categoryLabel("hooks")} ${String(selected.counts.hooks)} · ${categoryLabel("mcp")} ${String(selected.counts.mcp)}（激活 ${hasMcpActiveData ? String(activeMcpByPlugin.get(selected.name) ?? 0) : "—"}） · ${categoryLabel("lsp")} ${String(selected.counts.lspActive)}/${String(selected.counts.lsp)}`}
              />
            </Section>
            <Section title={`技能（${String(selected.skills?.length ?? 0)}）`}>
              {(selected.skills ?? []).length === 0
                ? null
                : (selected.skills ?? []).map((sk) => (
                  <div key={sk.invoke} className="plugin-skill">
                    <ListRow
                      title={sk.invoke}
                      desc={sk.description}
                      actions={(
                        <Button ariaLabel={bodyFor === sk.invoke ? "收起正文" : "读正文"} onClick={() => toggleBody(sk.invoke)}>
                          {bodyFor === sk.invoke ? "收起正文" : "读正文"}
                        </Button>
                      )}
                    />
                    {bodyFor === sk.invoke && (
                      bodies[sk.invoke]?.loading === true ? <EmptyState text="读取中…" />
                      : bodies[sk.invoke]?.error !== undefined ? <EmptyState text={`读取失败：${bodies[sk.invoke]?.error ?? ""}`} />
                      : <pre className="skill-body">{bodies[sk.invoke]?.text}</pre>
                    )}
                  </div>
                ))}
            </Section>
            <Section title={`命令（${String(selected.commands?.length ?? 0)}）`}>
              {(selected.commands ?? []).length === 0
                ? null
                : (selected.commands ?? []).map((c) => (
                  <ListRow
                    key={c.invoke}
                    title={c.invoke}
                    desc={c.description}
                    {...(props.onInvoke === undefined ? {} : {
                      actions: <Button onClick={() => { props.onInvoke?.(c.invoke); }}>{STR.pluginSurface.fill}</Button>,
                    })}
                  />
                ))}
            </Section>
            <Section title={`配置（${String(selected.userConfig?.length ?? 0)}）`}>
              {(selected.userConfig ?? []).length === 0
                ? null
                : (selected.userConfig ?? []).map((f) => {
                  const key = selected.name + "::" + f.key;
                  return (
                    <InputRow
                      key={f.key}
                      label={(f.title ?? f.key) + (f.required ? " *" : "")}
                      {...(f.sensitive || f.description !== undefined
                        ? { desc: [f.sensitive ? "值经 safeStorage 加密，界面不回显" : null, f.description ?? null].filter((part): part is string => part !== null).join("；") }
                        : {})}
                      type={f.sensitive ? "password" : "text"}
                      value={ucDraft[key] ?? ""}
                      placeholder={f.hasValue ? "已设置（留空保持不变）" : f.missing ? "未设置（必填）" : "未设置"}
                      onChange={(value) => setUcDraft((prev) => ({ ...prev, [key]: value }))}
                      ariaLabel={(f.title ?? f.key) + (f.required ? " *" : "")}
                    />
                  );
                })}
              {(selected.userConfig ?? []).length > 0 && (
                <Button
                  tone="primary"
                  disabled={ucBusy}
                  onClick={() => {
                    const values: Record<string, string> = {};
                    for (const [k, v] of Object.entries(ucDraft)) {
                      if (!k.startsWith(selected.name + "::")) continue;
                      if (v === "") continue; // 留空 = 保持不变（含敏感值无法回显）
                      values[k.slice(selected.name.length + 2)] = v;
                    }
                    if (Object.keys(values).length === 0) { props.onError("没有要保存的配置项（留空 = 保持不变）"); return; }
                    setUcBusy(true);
                    void window.agent.pluginUserConfigSet(selected.name, values).then((r) => {
                      if (!r.ok) props.onError(r.error ?? "配置保存失败");
                      else { setUcDraft({}); props.refresh(); }
                    }).catch((err: unknown) => props.onError(`配置保存失败：${err instanceof Error ? err.message : String(err)}`))
                      .finally(() => setUcBusy(false));
                  }}
                >保存配置</Button>
              )}
            </Section>
            <Section title="信任">
              <Row
                label="信任该插件"
                desc="未信任不激活（技能与 MCP 均不挂载）；决议走 pluginDecide。"
                control={(
                  <Switch
                    label="信任该插件"
                    checked={selected.trust === "trusted"}
                    busy={trustBusy === selected.name}
                    onText="已信任"
                    offText="未信任"
                    onChange={(next) => {
                      setTrustBusy(selected.name);
                      void window.agent.pluginDecide(selected.name, next, props.workspace ?? undefined).then((r) => {
                        if (!r.ok) props.onError(r.error ?? "信任决议失败");
                        else props.refresh();
                      }).catch((err: unknown) => props.onError(`信任决议失败：${err instanceof Error ? err.message : String(err)}`))
                        .finally(() => setTrustBusy(null));
                    }}
                  />
                )}
              />
            </Section>
            {(selected.errors.length > 0 || selected.warnings.length > 0) && (
              <Section title="错误与警告">
                {selected.errors.map((e, i) => <Row key={`e${String(i)}`} label="错误" desc={e} />)}
                {selected.warnings.map((w, i) => <Row key={`w${String(i)}`} label="警告" desc={w} />)}
              </Section>
            )}
            <Section title={`该插件 MCP（${String(selectedMcp.length)}）`}>
              {/* 2026-11-17（移植设计收敛 R2 A 档）：二次报零收敛为标题计数。 */}
              {selectedMcp.map((m) => {
                const key = selected.name + "/" + m.server;
                const toolPrefix = "mcp__plugin_" + selected.name + "_" + m.server + "__";
                const activeNames = activeMcpTools
                  .filter((s) => s.startsWith(toolPrefix))
                  .map((s) => s.slice(toolPrefix.length));
                // 旧快照可能只有 activeMcpServers / activeMcpTools 没有 summaries：按原始集回退，
                // 不把「有 active 记录但缺汇总」显示成未激活。
                const summary = mcpSummaryByKey.get(key)
                  ?? ((plugins.activeMcpServers ?? []).includes(key)
                    ? { key, plugin: selected.name, server: m.server, toolCount: m.tools.length, active: true, activeMode: "server" as const, activeToolCount: m.tools.length }
                    : activeNames.length > 0
                      ? { key, plugin: selected.name, server: m.server, toolCount: m.tools.length, active: true, activeMode: "tools" as const, activeToolCount: activeNames.length }
                      : undefined);
                return (
                  <McpServerRow
                    key={m.server}
                    server={m.server}
                    state={m.state}
                    toolCount={m.tools.length}
                    {...(summary !== undefined ? { summary } : {})}
                    activeToolNames={activeNames}
                    {...(m.error !== undefined ? { error: m.error } : {})}
                    hasData={hasMcpActiveData}
                  />
                );
              })}
            </Section>
          </Drawer>
        )}
      </div>
    </PageFrame>
  );
}
