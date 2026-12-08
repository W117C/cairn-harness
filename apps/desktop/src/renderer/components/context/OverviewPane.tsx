import { useEffect, useState } from "react";
import {
  Activity,
  BookOpen,
  ChevronRight,
  Circle,
  CircleCheck,
  FileCode2,
  FolderOpen,
  GitPullRequestDraft,
  Globe,
  Puzzle,
  TerminalSquare,
} from "lucide-react";
import type { GoalTrace } from "../../../../../../src/agent/goal-trace";
import { changeLabel } from "../../derived/change-labels";
import { formatClock } from "../../derived/format-duration";
import type { SessionOverview } from "../../derived/session-overview";
import { useStrings } from "../../state/locale";
import { GoalChip } from "../GoalChip";
import "./overview-pane.css";

export interface OverviewPaneProps {
  overview: SessionOverview;
  sessionId: string | null;
  workspace: string | null;
  running: boolean;
  terminalOpen: boolean;
  pluginSidebarOpen?: boolean;
  goalVisible?: boolean;
  goalTrace?: GoalTrace | null;
  onSelectTab: (tab: "changes" | "files" | "browser") => void;
  onToggleTerminal: () => void;
  onTogglePluginSidebar: () => void;
  onOpenTeam: () => void;
  onOpenDetails: () => void;
  onPauseGoal?: () => void;
  onResumeGoal?: () => void;
  onClearGoal?: () => void;
  onDismissGoal?: () => void;
}

export function OverviewPane(props: OverviewPaneProps): React.JSX.Element {
  const strings = useStrings();
  const cp = strings.contextPane;
  const { overview } = props;
  const [bgTaskCount, setBgTaskCount] = useState(0);

  useEffect(() => {
    const sid = props.sessionId;
    const reader = typeof window !== "undefined" ? window.agent?.backgroundTaskList : undefined;
    if (sid === null || typeof reader !== "function") { setBgTaskCount(0); return; }
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const list = await reader(sid, props.workspace ?? undefined);
        if (alive) setBgTaskCount(Array.isArray(list) ? list.length : 0);
      } catch {
        if (alive) setBgTaskCount(0);
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [props.sessionId, props.workspace]);

  const shownFiles = overview.files.slice(0, 4);
  const todos = overview.todos;
  const allTodosDone = todos !== null && todos.total > 0 && todos.done >= todos.total;
  const showCompleted = !props.running && (allTodosDone || (todos === null && (overview.toolCallCount > 0 || overview.files.length > 0)));
  const statusText = props.running ? cp.statusRunning : showCompleted ? cp.statusDone : cp.statusReady;
  const pct = overview.progressPct ?? (showCompleted ? 100 : null);
  const hasCounters = overview.subagentCount > 0 || bgTaskCount > 0;
  const showFooter = overview.toolCallCount > 0 || overview.durationSec > 0;

  return (
    <div className="ov-root" data-overview-pane="true">
      <div className="ov-nav">
        <button type="button" className="ov-nav-row" onClick={() => { props.onSelectTab("changes"); }}>
          <span className="ov-nav-ico" aria-hidden="true"><GitPullRequestDraft size={14} /></span>
          <span className="ov-nav-label">{cp.review}</span>
          {overview.files.length > 0 && <span className="ov-nav-meta ok">{overview.files.length}</span>}
        </button>
        <button type="button" className="ov-nav-row" onClick={() => { props.onSelectTab("files"); }}>
          <span className="ov-nav-ico" aria-hidden="true"><FolderOpen size={14} /></span>
          <span className="ov-nav-label">{cp.files}</span>
        </button>
        <button type="button" className="ov-nav-row" aria-pressed={props.terminalOpen} onClick={props.onToggleTerminal}>
          <span className="ov-nav-ico" aria-hidden="true"><TerminalSquare size={14} /></span>
          <span className="ov-nav-label">{cp.terminal}</span>
          {props.terminalOpen && <span className="ov-nav-trail"><span className="ov-nav-dot" aria-hidden="true" /></span>}
        </button>
        <button type="button" className="ov-nav-row" onClick={() => { props.onSelectTab("browser"); }}>
          <span className="ov-nav-ico" aria-hidden="true"><Globe size={14} /></span>
          <span className="ov-nav-label">{cp.browser}</span>
        </button>
        <button type="button" className="ov-nav-row" onClick={props.onTogglePluginSidebar}>
          <span className="ov-nav-ico" aria-hidden="true"><Puzzle size={14} /></span>
          <span className="ov-nav-label">{cp.plugins}</span>
          <span className="ov-nav-trail" aria-hidden="true"><ChevronRight size={13} /></span>
        </button>
      </div>

      {hasCounters && (
        <div className="ov-counters">
          {overview.subagentCount > 0 && (
            <button type="button" className="ov-counter-row" onClick={props.onOpenTeam}>
              <span>{cp.subagents}</span>
              <span className="ov-counter-num">{overview.subagentCount}</span>
            </button>
          )}
          {bgTaskCount > 0 && (
            <div className="ov-counter-row">
              <span>{cp.bgTasks}</span>
              <span className="ov-counter-num">{bgTaskCount}</span>
            </div>
          )}
        </div>
      )}

      {overview.files.length > 0 && (
        <section className="ov-section" aria-label={cp.modifiedFiles}>
          <div className="ov-sec-head">
            <span>{cp.modifiedFiles}</span>
            <span className="ov-sec-count">{overview.files.length}</span>
          </div>
          <div className="ov-files">
            {shownFiles.map((f) => (
              <button
                key={f.path}
                type="button"
                className="ov-file-row"
                title={f.path}
                onClick={() => { props.onSelectTab("changes"); }}
              >
                <span className="ov-file-tag" data-change={f.change} aria-hidden="true">
                  <FileCode2 size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 3 }} />
                  {changeLabel(f.change, strings.changeLabels)}
                </span>
                <span className="ov-file-name">{f.name}</span>
                {f.dir !== "" && <span className="ov-file-dir">{f.dir}</span>}
              </button>
            ))}
          </div>
          {overview.files.length > 4 && (
            <button type="button" className="ov-view-all" onClick={() => { props.onSelectTab("changes"); }}>
              {cp.viewAll}
            </button>
          )}
        </section>
      )}

      {overview.skillsUsed.length > 0 && (
        <section className="ov-section" aria-label={cp.skillsUsed}>
          <div className="ov-sec-head">
            <span>{cp.skillsUsed}</span>
            <span className="ov-sec-count">{overview.skillsUsed.length}</span>
          </div>
          <div className="ov-skills">
            {overview.skillsUsed.map((name) => (
              <div key={name} className="ov-skill-row">
                <BookOpen size={12} aria-hidden="true" />
                <span>{name}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="ov-progress" aria-label={cp.taskProgress}>
        {props.goalVisible === true && props.goalTrace !== undefined && props.goalTrace !== null && (
          <GoalChip
            trace={props.goalTrace}
            menuSide="top"
            onPause={() => { props.onPauseGoal?.(); }}
            onResume={() => { props.onResumeGoal?.(); }}
            onClear={() => { props.onClearGoal?.(); }}
            onDismiss={() => { props.onDismissGoal?.(); }}
          />
        )}
        <div className="ov-sec-head">
          <span>{cp.taskProgress}</span>
          {todos !== null && <span className="ov-sec-count">{`${String(todos.done)}/${String(todos.total)}`}</span>}
        </div>
        <div className="ov-prog-card">
          <div className="ov-prog-status">
            <span className={showCompleted ? "ov-prog-ico done" : props.running ? "ov-prog-ico run" : "ov-prog-ico"} aria-hidden="true">
              {showCompleted ? <CircleCheck size={14} /> : props.running ? <Activity size={14} /> : <Circle size={14} />}
            </span>
            <span>{statusText}</span>
            {pct !== null && <span className="ov-prog-pct">{`${String(pct)}%`}</span>}
          </div>
          {pct !== null && (
            <div className="ov-prog-track" aria-hidden="true">
              <div className="ov-prog-fill" style={{ width: `${String(pct)}%` }} />
            </div>
          )}
          {todos !== null && todos.items.length > 0 && (
            <ul className="ov-todo-list" aria-label={strings.work.todoListAria}>
              {todos.items.map((item, i) => (
                <li key={`${String(i)}:${item.text}`} className={"ov-todo-item" + (item.state === "done" ? " done" : "")}>
                  {item.state === "done" ? <CircleCheck size={12} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}
                  <span className="ov-todo-text" title={item.text}>{item.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {showFooter && (
          <div className="ov-foot">
            <button type="button" className="ov-foot-btn" onClick={props.onOpenDetails}>
              <span>{cp.toolCalls.replace("{count}", String(overview.toolCallCount))}</span>
              <ChevronRight size={12} aria-hidden="true" />
            </button>
            <span>{cp.elapsed.replace("{time}", formatClock(overview.durationSec))}</span>
          </div>
        )}
      </section>
    </div>
  );
}
