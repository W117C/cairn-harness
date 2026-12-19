export const projects = ["cairn-harness", "atelier", "未选择项目"]
export const models = ["DeepSeek V4.1 Flash", "DeepSeek V4 Pro", "Qwen3 Coder"]
export const branches = ["main", "feature/workspace", "fix/sidebar"]
export const files = {
  "App.tsx": 'import { Sidebar } from "./Sidebar"\n\nexport function App() {\n  return <main><Sidebar /></main>\n}',
  "Sidebar.tsx": 'export function Sidebar() {\n  return <aside>最近会话</aside>\n}',
  "theme.css": ".sidebar {\n  width: 288px;\n  background: var(--surface);\n}",
  "README.md": "# 工作台\n\n使用 pnpm dev 启动本地预览。\n按 ⌘ K 搜索会话。",
}
export const snippets = {
  "修复侧栏搜索": "搜索结果为空时，按 Esc 收起搜索框，并把焦点交还给搜索按钮。",
  "生成工作周报": "根据本周的工作记录整理周报，列出进展、风险和下一步。",
  "检查代码": "审查当前改动，列出潜在问题和建议的回归测试。",
}
export type Input = { text: string; attachments: string[] }
export type Phase = "reading" | "approval" | "working" | "writing" | "done" | "denied" | "stopped" | "failed"
type Demo = "review" | "edit" | "notes" | "project" | "preview"
export type Turn = Input & { phase: Phase; demo: Demo; additions: string[]; length: number }
export type Session = {
  id: string; title: string; project: string; branch: string; turns: Turn[]
  draft: Input; queue: (Input & { code: boolean })[]; pinned: boolean; archived: boolean; auto: boolean
}
export const blank = (): Input => ({ text: "", attachments: [] })
export function session(id: string, project = projects[0], branch = branches[0]): Session {
  return { id, title: "新会话", project, branch, turns: [], draft: blank(), queue: [], pinned: false, archived: false, auto: false }
}
export const hasChanges = (s: Session) => s.turns.some(t => t.demo === "edit" && t.phase === "done")
export const busy = (s: Session) => ["reading", "approval", "working", "writing"].includes(s.turns.at(-1)?.phase ?? "")
export const reply = {
  review: "有一处布局需要调整。窗口从 1264 px 加宽到 1265 px 时，输入区两侧留白各增加 25 px，输入框反而变窄了 50 px。\n\n建议让输入框和正文共用同一个宽度上限，并用连续变化的留白替代跳变。",
  edit: "已在模拟工作区把侧栏从 304 px 调整到 288 px，并让背景跟随主题切换。现在对话区多了 16 px 的空间。\n\n打开右侧的改动面板可以查看差异。",
  notes: "本周小结\n\n完成了桌面端的布局测量和交互梳理，确认了单侧栏、双模式与消息排队的操作方式。\n\n下一步优先验证窄窗输入、运行中切换会话，以及审批后的任务恢复。",
  project: "这个示例项目分成三部分。App.tsx 组合页面，Sidebar.tsx 管理会话列表，theme.css 统一布局和配色。\n\n可以先从 App.tsx 进入，再打开右侧文件面板查看对应实现。",
  preview: "本轮演示已完成。这里使用的是本地示例数据，没有向模型发送你的内容。\n\n你可以继续输入，或从右侧面板查看示例文件和改动。",
}
export const sampleCode = ".conversation {\n  width: min(100% - 32px, 768px);\n  margin-inline: auto;\n}"
function start(s: Session, input: Input, code: boolean): Session {
  const demo = /修改|修复|更新|执行|运行|实现|添加|重构|创建|写入/.test(input.text) ? "edit"
    : /审查|检查|布局|评审/.test(input.text) ? "review"
    : /周报|总结|整理|计划|纪要/.test(input.text) ? "notes"
    : /项目|架构|代码|结构/.test(input.text) ? "project" : code ? "project" : "preview"
  const title = s.turns.length ? s.title : (input.text || input.attachments[0]).split("\n")[0].slice(0, 36)
  return { ...s, title, turns: [...s.turns, { ...input, phase: "reading", additions: [], demo, length: 0 }] }
}
export function lastTurn(s: Session, patch: Partial<Turn>): Session {
  const turn = s.turns.at(-1)
  return turn ? { ...s, turns: [...s.turns.slice(0,-1), { ...turn, ...patch }] } : s
}
export function submit(s: Session, intent: "send" | "queue" | "interrupt", code: boolean): Session {
  const input = { ...s.draft, text: s.draft.text.trim() }
  if (!input.text && !input.attachments.length) return s
  const next = { ...s, draft: blank() }
  if (!busy(s)) return start(next, input, code)
  if (intent === "interrupt") return start(lastTurn(next, { phase: "stopped" }), input, code)
  if (intent === "queue" || s.turns.at(-1)?.phase === "approval") return { ...next, queue: [...s.queue, { ...input, code }] }
  return lastTurn(next, { additions: [...s.turns.at(-1)!.additions, [input.text, ...input.attachments].filter(Boolean).join(" · ")] })
}
export function advance(s: Session): Session {
  const turn = s.turns.at(-1)
  if (!turn) return s
  if (turn.phase === "reading") return lastTurn(s, { phase: turn.demo === "edit" && !s.auto ? "approval" : "working" })
  if (turn.phase === "working") return lastTurn(s, { phase: "writing" })
  if (turn.phase === "writing") {
    const length = turn.length + 3
    return lastTurn(s, { length, phase: length >= reply[turn.demo].length ? "done" : "writing" })
  }
  if (!busy(s) && s.queue.length) return start({ ...s, queue: s.queue.slice(1) }, s.queue[0], s.queue[0].code)
  return s
}
export function examples(): Session[] {
  const rows: [string, string, Demo, Phase, number][] = [
    ["优化工作台的响应式布局", "帮我检查输入框在不同窗口下的宽度变化。", "review", "done", 0],
    ["调整侧栏会话样式", "修改侧栏，给会话标题留出更多空间。", "edit", "approval", 0],
    ["梳理桌面端项目结构", "解释一下这个项目的目录结构。", "project", "done", 0],
    ["修复窄窗口的输入体验", "修改窄窗口下输入区的样式。", "edit", "done", 0],
    ["检查主题切换逻辑", "检查主题切换的样式依赖。", "review", "failed", 1],
    ["整理组件目录", "梳理项目结构。", "project", "done", 1],
    ["撰写本周工作总结", "帮我整理本周的进展。", "notes", "done", 2],
    ["规划下一轮体验测试", "总结下一轮的测试计划。", "notes", "done", 2],
  ]
  return rows.map(([title,text,demo,phase,p],i) => ({
    ...session("example"+i,projects[p]), title,
    turns: [{text,phase,demo,attachments:[],additions:[],length:phase==="done" ? reply[demo].length : 0}],
  }))
}
