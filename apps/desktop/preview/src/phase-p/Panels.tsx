import { useState } from "react"
import { Check, ChevronRight, Circle, FileCode, FileText, Folder, GitBranch, GitCompare, Globe, ListChecks, Monitor, Plus, SquareTerminal, X } from "lucide-react"
import { files, hasChanges, type Session } from "./session"
import { Menu } from "./Controls"

export const tools = { "改动": GitCompare, "浏览器": Globe, "文件": Folder, "终端": SquareTerminal }
export type Tool = keyof typeof tools
export type Panel = Tool | "活动" | "侧面板"
export const toolNames = Object.keys(tools) as Tool[]
export const fileNames = Object.keys(files) as (keyof typeof files)[]
const steps = ["读取项目与会话上下文", "分析任务并整理结果", "返回答复"]
export function Progress({session:s}:{session:Session}){
  const phase=s.turns.at(-1)?.phase
  const current=phase==="reading"?0:phase==="working"||phase==="approval"?1:phase==="writing"?2:phase==="done"?3:-1
  if(current<0)return <p className="muted">{!phase?"发送消息后，任务进度会出现在这里。":phase==="denied"?"已拒绝本次操作":phase==="failed"?"任务失败，等待重试":"任务已停止"}</p>
  return <div className="steps">{steps.map((t,i)=><div key={t}>
      {i<current?<Check className="good"/>:i===current&&phase!=="approval"?<span className="spinner"/>:<Circle/>}
      {i===1&&phase==="approval"?"等待写入授权":t}
    </div>)}</div>
}

function Terminal({project,modified}:{project:string;modified:boolean}){
  const [log,setLog]=useState<string[]>([])
  return <form className="terminal" onSubmit={e=>{
    e.preventDefault()
    const field=e.currentTarget.elements.namedItem("command") as HTMLInputElement
    const line=field.value.trim()
    if(!line)return
    const result:Record<string,string>={pwd:"~/"+project,ls:fileNames.join("   "), "git status":modified?"modified: theme.css":"working tree clean",help:"ls   pwd   git status   clear"}
    setLog(line==="clear"?[]:[...log,"$ "+line, Object.hasOwn(result,line)?result[line]:"模拟终端仅支持 help 列出的命令。"])
    field.value=""
    requestAnimationFrame(()=>field.scrollIntoView({block:"nearest"}))
  }}>
    <div className="muted">模拟终端 · 输入 help 查看命令</div>
    <pre>{log.join("\n")}</pre>
    <label>$ <input aria-label="终端命令" name="command" autoComplete="off" spellCheck={false}/></label>
  </form>
}
function Browser(){
  const [about,setAbout]=useState(false)
  return <div className="browser">
    <code>localhost:3000/{about?"about":""}</code>
    <article><small>ATELIER　/　工作室</small>
      <h2>{about?"关于我们":"让想法落地。"}</h2>
      <p>{about?"独立设计与开发团队，专注小而实用的数字产品。":"我们为创造者设计轻便的工作工具。"}</p>
      <button onClick={()=>setAbout(!about)}>{about?"返回首页":"了解更多"} <ChevronRight/></button>
    </article>
  </div>
}
export function Panels({session:s,panel,tabs,open,close,remove,projectFile,selectFile}:{
  session: Session; panel:Panel|null; tabs:Tool[]; open:(v:Panel)=>void; close:()=>void;remove:(v:Tool)=>void
  projectFile:keyof typeof files;selectFile:(f:keyof typeof files)=>void
}){
  const modified=hasChanges(s)
  return <aside className="panels" hidden={!panel} aria-label="工作面板">
    <header>
      {panel==="活动" || !tabs.length ? <b>{panel}</b> :
        <div className="tabs">{tabs.map(t=>{const Icon=tools[t];return <div key={t} data-active={panel===t}>
          <button title={t} aria-label={t} aria-pressed={panel===t} onClick={()=>open(t)}><Icon/>{panel===t&&t}</button>
          <button aria-label={"关闭"+t} onClick={()=>remove(t)}><X size={13}/></button></div>})}</div>}
      <div className="end"/>
      {panel!=="活动"&&<Menu label="打开标签页" trigger={<Plus/>} right className="icon">
        {toolNames.map(t=>{const Icon=tools[t];return <button key={t} onClick={()=>open(t)}><Icon/>{t}</button>})}
      </Menu>}
      <button className="icon" aria-label="收起面板" onClick={close}><X/></button>
    </header>
    {panel==="活动"&&<div className="activity">
      <h3><ListChecks/>任务进度</h3><Progress session={s}/>
      {s.queue.length>0&&<><h3>排队中</h3>{s.queue.map((q,i)=><p key={i}>{q.text||q.attachments.join("、")}</p>)}</>}
      <h3>环境</h3><div><Folder/>{s.project}</div><div><Monitor/>本地</div>{s.project!=="未选择项目"&&<div><GitBranch/>{s.branch}</div>}
      <h3>工作区</h3><button onClick={()=>open("改动")}><GitCompare/>查看示例改动<ChevronRight className="end"/></button>
    </div>}
    {panel==="侧面板"&&<div className="tool-start">
      <h3>在侧面板中打开</h3>
      {toolNames.map(t=>{const Icon=tools[t];return <button key={t} onClick={()=>open(t)}><Icon/>{t}<ChevronRight className="end"/></button>})}
    </div>}
    {tabs.map(t=><section hidden={panel!==t} key={t}>
      {t==="文件"&&<>
        <div className="filelist">{fileNames.map(f=><button aria-pressed={projectFile===f} key={f} onClick={()=>selectFile(f)}><FileCode/>{f}</button>)}</div>
        <h3><FileText/>{projectFile}</h3><pre>{projectFile==="theme.css"&&!modified ? ".sidebar {\n  width: 304px;\n}" : files[projectFile]}</pre>
      </>}
      {t==="终端"&&<Terminal project={s.project} modified={modified} key={s.id+s.project}/>}
      {t==="浏览器"&&<Browser/>}
      {t==="改动"&&<><h3><FileCode/>theme.css <small className="end">{modified?"已应用 · 模拟":s.turns.at(-1)?.phase==="approval"?"待授权":"示例差异"}</small></h3>
        <pre className="diff">{"  .sidebar {\n"}<del>−   width: 304px;</del><ins>+   width: 288px;</ins><ins>+   background: var(--surface);</ins>{"  }"}</pre>
        <button onClick={()=>{selectFile("theme.css");open("文件")}}>打开文件 <ChevronRight/></button></>}
    </section>)}
  </aside>
}
