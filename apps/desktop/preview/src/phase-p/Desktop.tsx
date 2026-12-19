import { useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { Archive, ArrowDownWideNarrow, ArrowUpRight, Bot, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Clock3, CodeXml, Ellipsis, GitPullRequest, List, MessageCircle, Monitor, Moon, PanelLeft, PanelRight, Pencil, Pin, Plus, Puzzle, Search, Settings, ShieldQuestion, Sun, X } from "lucide-react"
import { Toaster, toast } from "sonner"
import { Composer, Conversation, Player } from "./Chat"
import { Menu, Modal, Options } from "./Controls"
import { Panels, type Panel, type Tool } from "./Panels"
import { busy, examples, files, hasChanges, models, projects, session, type Session } from "./session"
import "./desktop.css"

const extras = { "记忆":Brain, "自动化":Clock3, "智能体":Bot, "已归档":Archive }
const catalog = {
  "插件": ["文件检索", "代码审查", "文档整理"],
  "记忆": ["优先使用简体中文", "项目使用 pnpm", "先查看改动再运行检查"],
  "自动化": ["周一 09:00 · 生成本周计划", "周五 17:00 · 汇总项目进展"],
  "智能体": ["代码审查助手", "资料研究助手", "文档编辑助手"],
}
type Overlay = keyof typeof extras | keyof typeof catalog | "搜索会话" | "设置" | "重命名"
const themes = { "跟随系统":Monitor, "浅色":Sun, "深色":Moon }
type Theme = keyof typeof themes
const media=matchMedia("(prefers-color-scheme: dark)")
const native=/Electron/.test(navigator.userAgent)
const modeKey="cairn.p.mode"
const initialCode=localStorage.getItem(modeKey)!=="cairn"
const initialTheme=localStorage.getItem("cairn.p.theme")
const pref=initialTheme && Object.hasOwn(themes,initialTheme)?initialTheme as Theme:"深色"

function Desktop(){
  const [theme,setTheme]=useState<Theme>(pref)
  const [night,setNight]=useState(media.matches)
  const [reduce,setReduce]=useState(false)
  const [code,setCode]=useState(initialCode)
  const [side,setSide]=useState(innerWidth>=760)
  const [panel,setPanel]=useState<Panel|null>(null)
  const [tabs,setTabs]=useState<Tool[]>([])
  const [file,setFile]=useState<keyof typeof files>("App.tsx")
  const [model,setModel]=useState(models[0])
  const [effort,setEffort]=useState("高")
  const [overlay,setOverlay]=useState<Overlay|null>(null)
  const [query,setQuery]=useState("")
  const [disabled,setDisabled]=useState<string[]>(["代码审查","资料研究助手"])
  const [collapsed,setCollapsed]=useState<string[]>([])
  const [order,setOrder]=useState("最近使用")
  const [all,setAll]=useState<Session[]>(()=>[session("start",initialCode?projects[0]:projects[2]),...examples()])
  const [history,setHistory]=useState(["start"])
  const [cursor,setCursor]=useState(0)
  const [width,setWidth]=useState(288)
  const seq=useRef(0)
  const s=all.find(v=>v.id===history[cursor])!
  const dark=theme==="跟随系统"?night:theme==="深色"
  const updateById=(id:string,fn:(v:Session)=>Session)=>setAll(prev=>prev.map(v=>v.id===id?fn(v):v))
  const update=(fn:(v:Session)=>Session)=>updateById(s.id,fn)
  function pop(next:Overlay){
    setQuery(next==="重命名"?s.title:"")
    setOverlay(next)
  }
  function visit(id:string){
    if(id!==s.id) {
      setHistory([...history.slice(0,cursor+1),id])
      setCursor(cursor+1)
    }
    if(innerWidth<760)setSide(false)
    setOverlay(null)
  }
  function create(project=code?s.project:projects[2]){
    const item=session("new"+(++seq.current),project,project===s.project?s.branch:undefined)
    setAll(old=>[item,...old.filter(t=>t.turns.length||t.draft.text||t.draft.attachments.length||history.includes(t.id))])
    visit(item.id)
  }
  function switchMode(value:boolean){
    setCode(value)
    if(innerWidth<760)setSide(false)
  }
  function togglePanel(view:Panel|null){
    setPanel(view)
    if(view&&view!=="活动"&&view!=="侧面板"&&!tabs.includes(view))setTabs([...tabs,view])
  }
  const tools=()=>togglePanel(panel&&panel!=="活动"?null:tabs.at(-1)??"侧面板")
  const activity=()=>togglePanel(panel==="活动"?null:"活动")
  const rename=(id:string)=>{
    if(id!==s.id)visit(id)
    setQuery(all.find(v=>v.id===id)!.title)
    setOverlay("重命名")
  }
  function context(v:Session){
    return <>
      <button onClick={()=>rename(v.id)}><Pencil/>重命名</button>
      <button onClick={()=>updateById(v.id,t=>({...t,pinned:!t.pinned}))}><Pin/>{v.pinned?"取消置顶":"置顶"}</button>
      <button disabled={busy(v)} onClick={()=>{
        updateById(v.id,t=>({...t,archived:!t.archived}))
        if(s.id===v.id&&!v.archived)create()
        toast(v.archived?"已恢复会话":"已归档，可在更多中恢复")
      }}><Archive/>{v.archived?"恢复会话":busy(v)?"任务结束后可归档":"归档"}</button>
    </>
  }
  useEffect(()=>{
    function sync(){setNight(media.matches)}
    media.addEventListener("change",sync)
    return ()=>media.removeEventListener("change",sync)
  },[])
  useEffect(()=>{
    const actual=dark?"dark":"light"
    document.documentElement.dataset.theme=actual
    document.documentElement.dataset.mode=actual
    localStorage.setItem("cairn.p.theme",theme)
    localStorage.setItem(modeKey,code?"code":"cairn")
  },[theme,code,dark])
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(e.isComposing||overlay||document.querySelector(":popover-open"))return
      if(e.key==="Escape"){
        if(panel)setPanel(null)
        else if(innerWidth<760)setSide(false)
      }
      if(!e.metaKey&&!e.ctrlKey)return
      switch(e.key.toLowerCase()){
        case "n":create();break
        case "k":pop("搜索会话");break
        case ",":pop("设置");break
        case "b":setSide(!side);break
        case "i":if(!e.altKey)return;tools();break
        default:return
      }
      e.preventDefault()
    }
    window.addEventListener("keydown",keys)
    return ()=>window.removeEventListener("keydown",keys)
  })
  const list=all.filter(v=>!v.archived&&(v.turns.length||v.draft.text||v.draft.attachments.length))
  const groups=code?["置顶",...projects]:["置顶","最近使用"]
  const search=overlay==="已归档"?all.filter(v=>v.archived):list
  const results=search.filter(v=>[v.title,v.project,...v.turns.map(t=>t.text)].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
  const nav=<>
    <button className="icon" aria-label="切换侧栏" title="侧栏 ⌘ B" onClick={()=>setSide(!side)}><PanelLeft/></button>
    <button className="icon" title="后退" aria-label="后退" disabled={!cursor} onClick={()=>setCursor(cursor-1)}><ChevronLeft/></button>
    <button className="icon" title="前进" aria-label="前进" disabled={cursor===history.length-1} onClick={()=>setCursor(cursor+1)}><ChevronRight/></button>
  </>
  const mode=<div className="mode" aria-label="工作模式">
    <button className="icon" title="Cairn · 通用" aria-label="Cairn" aria-pressed={!code} onClick={()=>switchMode(false)}><MessageCircle/></button>
    <button className="icon" title="Code · 编程" aria-label="Code" aria-pressed={code} onClick={()=>switchMode(true)}><CodeXml/></button>
  </div>
  return <div className={"desktop"+(native?" native":"")+(reduce?" reduce":"")}>
    <Toaster position="top-center" theme={dark?"dark":"light"} duration={1500}/>
    {all.filter(v=>busy(v)||v.queue.length).map(v=><Player key={v.id} session={v} update={fn=>updateById(v.id,fn)}/>)}
    {side&&<>
      <button className="shade navshade" aria-label="收起侧栏" onClick={()=>setSide(false)}/>
      <aside className="sidebar" style={{width}}>
        <header>{nav}{mode}</header>
        <nav>
          <button onClick={()=>create()} title="新建 ⌘ N"><Plus/>{code?"新建会话":"新建对话"}</button>
          <button onClick={()=>pop("搜索会话")} title="搜索 ⌘ K"><Search/>搜索</button>
          {!code&&<button onClick={()=>pop("自动化")}><Clock3/>定时任务</button>}
          <button onClick={()=>pop("插件")}><Puzzle/>插件</button>
          <Menu label="更多" trigger={<><Ellipsis/>更多</>}>
            {Object.entries(extras).map(([name,Icon])=><button key={name} onClick={()=>pop(name as Overlay)}><Icon/>{name}</button>)}
          </Menu>
        </nav>
        <div className="sessions">
          {groups.map(group=>{
            const rows=list.filter(t=>group==="置顶"?t.pinned:!t.pinned&&(!code||t.project===group))
            if(!rows.length)return null
            if(order==="按标题")rows.sort((a,b)=>a.title.localeCompare(b.title,"zh-CN"))
            const shut=collapsed.includes(group)
            return <section key={group}>
              <div className="group-title">
                <button aria-expanded={!shut} onClick={()=>setCollapsed(shut?collapsed.filter(v=>v!==group):[...collapsed,group])}>{group===projects[2]?"无文件夹":group}{shut?<ChevronRight/>:<ChevronDown/>}</button>
                <div className="end"/>
                <Menu label="会话排序" className="icon" trigger={<ArrowDownWideNarrow/>}><Options values={["最近使用","按标题"]} value={order} select={setOrder}/></Menu>
                <button className="icon" aria-label={"在"+group+"中新建"} title="新建会话" onClick={()=>create(projects.includes(group)?group:undefined)}><Plus/></button>
              </div>
              {!shut&&rows.map(v=><div className="session" data-active={s.id===v.id} key={v.id}>
                <button aria-current={s.id===v.id} onClick={()=>visit(v.id)} title={v.title}>
                  <span>{v.turns.length?v.title:v.draft.text||"附件草稿"}</span>
                  {v.draft.text||v.draft.attachments.length?<Pencil aria-label="有草稿"/>:v.turns.at(-1)?.phase==="approval"?<ShieldQuestion aria-label="等待授权" className="wait"/>:busy(v)?<span className="spinner" aria-label="运行中"/>:v.turns.at(-1)?.phase==="failed"?<CircleAlert aria-label="执行失败" className="risk"/>:hasChanges(v)?<GitPullRequest className="good" aria-label="有改动"/>:null}
                </button>
                <Menu label={"会话操作 "+v.title} className="icon context-menu" trigger={<Ellipsis/>}>{context(v)}</Menu>
              </div>)}
            </section>
          })}
        </div>
        <footer>
          <Menu label="账户菜单" className="profile" trigger={<><span className="avatar">Z</span>ze<ChevronDown className="end"/></>}>
            <small>Cairn · 本地交互原型</small>
            <button onClick={()=>pop("设置")}><Settings/>设置</button>
            <button onClick={()=>setReduce(!reduce)}>减弱动效{reduce&&<Check className="end"/>}</button>
          </Menu>
          <button className="icon" title="切换主题" aria-label="切换主题" onClick={()=>setTheme(dark?"浅色":"深色")}>{dark?<Sun/>:<Moon/>}</button>
        </footer>
        <div role="separator" aria-label="调整侧栏宽度" aria-valuemin={264} aria-valuemax={360} aria-valuenow={width} aria-orientation="vertical" tabIndex={0}
          onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(Math.max(264,Math.min(360,e.clientX)))}}
          onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight")setWidth(Math.max(264,Math.min(360,width+(e.key==="ArrowLeft"?-8:8))))}}
          onDoubleClick={()=>setWidth(288)}/>
      </aside>
    </>}
    <main>
      <header>
        {!side&&<div className="collapsed">{nav}{mode}</div>}
        <span className="title">{s.title}</span>
        {s.turns.length>0&&<Menu label="会话选项" className="icon" trigger={<Ellipsis/>}>{context(s)}</Menu>}
        <button className="icon end" aria-label="活动面板" title="活动面板" aria-pressed={panel==="活动"} onClick={activity}><List/></button>
        <button className="icon" aria-label="侧面板" title="侧面板 ⌘ ⌥ I" aria-pressed={!!panel&&panel!=="活动"} onClick={tools}><PanelRight/></button>
      </header>
      <div className="workspace">
        {!!s.turns.length&&<Conversation key={s.id} s={s} update={update} open={togglePanel} code={code}/>}
        <Composer {...{s,code,update,model,setModel,effort,setEffort}} open={togglePanel}/>
      </div>
    </main>
    {panel&&<button className="shade panelshade" aria-label="关闭工作面板" onClick={()=>setPanel(null)}/>}
    <Panels session={s} panel={panel} tabs={tabs} open={togglePanel} close={()=>setPanel(null)} projectFile={file} selectFile={setFile}
      remove={t=>{const keep=tabs.filter(k=>k!==t);setTabs(keep);if(panel===t)setPanel(keep.at(-1)??"侧面板")}}/>
    {overlay&&<Modal key={overlay} title={overlay} close={()=>setOverlay(null)} wide={overlay==="设置"}>
      {overlay==="设置"?<>
        <h3>外观</h3><div className="theme-select">{Object.entries(themes).map(([name,Icon])=>
          <button key={name} aria-pressed={theme===name} onClick={()=>setTheme(name as Theme)}><Icon/>{name}</button>)}</div>
        <button className="setting" role="switch" aria-checked={reduce} onClick={()=>setReduce(!reduce)}>减弱动效<i/></button>
        <h3>模型与思考</h3>
        <label className="setting">默认模型<select value={model} onChange={e=>setModel(e.target.value)}>{models.map(v=><option key={v}>{v}</option>)}</select></label>
        <label className="setting">思考强度<select value={effort} onChange={e=>setEffort(e.target.value)}>{["低","中","高","最大"].map(v=><option key={v}>{v}</option>)}</select></label>
        <h3>键盘快捷键</h3>
        <div className="setting">运行中补充消息<kbd>Enter</kbd></div><div className="setting">加入队列<kbd>⌘ Enter</kbd></div>
        <div className="setting">搜索会话<kbd>⌘ K</kbd></div>
        <p className="muted">Cairn · 交互原型　所有任务和工具均为本地模拟。</p>
      </>:overlay==="重命名"?<form onSubmit={e=>{e.preventDefault();if(query.trim()){update(t=>({...t,title:query.trim()}));setOverlay(null)}}}>
        <input aria-label="会话标题" value={query} onChange={e=>setQuery(e.target.value)}/><button className="primary end" disabled={!query.trim()}>保存</button>
      </form>:overlay==="搜索会话"||overlay==="已归档"?<>
        <input placeholder="搜索标题、项目或消息" aria-label="搜索标题、项目或消息" value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&results.length&&!results[0].archived)visit(results[0].id)}}/>
        {!results.length&&<p>没有匹配的会话</p>}
        {results.map(t=><button key={t.id} className="result" onClick={()=>{if(t.archived)updateById(t.id,v=>({...v,archived:false}));visit(t.id)}}>
          <MessageCircle/><span>{t.title}</span><small className="end">{t.archived?"恢复并打开":t.project}</small><ArrowUpRight/></button>)}
      </>:<>
        <small>模拟工作区 · 本次预览内生效</small>
        {catalog[overlay].map(v=><button key={v} className="setting" role="switch" aria-checked={!disabled.includes(v)} onClick={()=>setDisabled(disabled.includes(v)?disabled.filter(k=>k!==v):[...disabled,v])}>{v}<i/></button>)}
      </>}
    </Modal>}
  </div>
}
createRoot(document.getElementById("root")!).render(<Desktop/>)
