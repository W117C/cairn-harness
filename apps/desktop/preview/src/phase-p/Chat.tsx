import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react"
import { ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert, CircleStop, ClipboardList, CodeXml, Copy, CornerDownLeft, FileText, Folder, GitBranch, GitCompare, ListPlus, Monitor, Paperclip, Play, Plus, RotateCcw, ShieldCheck, ShieldQuestion, Square, X } from "lucide-react"
import { toast } from "sonner"
import { Menu, Options, copy } from "./Controls"
import { Progress, fileNames, type Panel } from "./Panels"
import { advance, branches, busy, lastTurn, models, projects, reply, sampleCode, snippets, submit, type Session, type Turn } from "./session"

export type Update = (fn:(s:Session)=>Session)=>void
export function Player({session:s, update}:{session:Session;update:Update}){
  const t=s.turns.at(-1)
  const ready=!busy(s)&&s.queue.length>0
  useEffect(()=>{
    if(!t||t.phase==="approval"||(!busy(s)&&!ready))return
    const delay=t.phase==="reading"?2200:t.phase==="working"?4000:t.phase==="writing"?65:550
    const id=setTimeout(()=>update(advance),delay)
    return ()=>clearTimeout(id)
  },[t?.phase,t?.length,s.turns.length,ready])
  return null
}
export function Conversation({s,update,open,code}:{s:Session;update:Update;open:(p:Panel)=>void;code:boolean}){
  const scroll=useRef<HTMLDivElement>(null)
  const follow=useRef(true)
  const last=s.turns.at(-1)!
  useLayoutEffect(()=>{
    if(follow.current||last.phase==="approval")scroll.current!.scrollTop=scroll.current!.scrollHeight
  },[last,s.queue.length])
  function regenerate(t:Turn){
    update(current=>{
      const next=submit({...current,draft:{text:t.text,attachments:t.attachments}},"send",code)
      return {...next,draft:current.draft}
    })
    follow.current=true
  }
  return <div ref={scroll} className="transcript" onScroll={e=>{
    const el=e.currentTarget
    follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<65
  }}>
    <div className="measure">
      {s.turns.map((t,i)=>{
        const working=t.phase==="reading"||t.phase==="working"
        const failed=t.phase==="failed"
        const text=reply[t.demo].slice(0,t.length)
        return <article className="turn" key={i}>
          <div className="user-message">{t.attachments.map(f=><small key={f}><FileText/>{f}</small>)}{t.text}</div>
          <details className="trace">
            <summary><ChevronRight/>{failed?<><CircleAlert className="risk"/>读取文件失败</>:t.phase==="reading"?"正在读取项目…":t.demo==="notes"?"已整理本周记录":"已读取 3 个文件"}</summary>
            {failed?<p>未找到旧版主题文件。请使用当前项目配置重试。</p>:t.demo==="notes"?<p>会话摘要、变更记录和待办清单</p>:<pre>App.tsx{"\n"}Sidebar.tsx{"\n"}theme.css</pre>}
          </details>
          {t.additions.map((v,j)=><div key={j} className="user-message">{v}</div>)}
          {working&&<><Progress session={s}/><details className="trace"><summary><span className="mark spin"/>思考中<ChevronRight/></summary>
            <p>正在核对项目上下文与本轮要求。</p></details></>}
          {t.phase==="approval"&&<p>需要将侧栏的新样式写入示例文件 <code>theme.css</code>。请确认是否允许本次修改。</p>}
          {t.phase==="denied"&&<p className="muted">已拒绝写入，文件保持原样。</p>}
          {t.phase==="stopped"&&<p className="muted">已停止本轮任务。</p>}
          {text.split("\n\n").map((v,k)=>v&&<p key={k}>{v}</p>)}
          {t.phase==="done"&&t.demo==="review"&&<div className="codeblock">
            <div>CSS<button title="复制代码" onClick={()=>copy(sampleCode)}><Copy/>复制</button></div>
            <pre><span>.conversation</span>{" {\n  "}<b>width</b>{": min(100% - 32px, 768px);\n  "}<b>margin-inline</b>{": auto;\n}"}</pre>
          </div>}
          {t.phase==="done"&&(t.demo==="edit"||t.demo==="project")&&<button className="deliver" onClick={()=>open(t.demo==="edit"?"改动":"文件")}>
            {t.demo==="edit"?<><GitCompare/>theme.css <small className="good">+2</small><small className="risk">−1</small></>:<><Folder/>查看项目文件</>}<ChevronRight className="end"/>
          </button>}
          {["done","failed","denied","stopped"].includes(t.phase)&&<div className="actions">
            {text&&<button title="复制回复" aria-label="复制回复" onClick={()=>copy(text+(t.demo==="review"?"\n"+sampleCode:""))}><Copy/></button>}
            {!busy(s)&&<button aria-label={failed?"重试":"重新生成"} title={failed?"重试":"重新生成"} onClick={()=>regenerate(t)}><RotateCcw/>{failed&&"重试"}</button>}
          </div>}
        </article>
      })}
    </div>
  </div>
}

const starters = [
  [CodeXml, "了解项目结构", "解释这个项目的结构和主要入口"],
  [GitCompare, "审查代码改动", snippets["检查代码"]],
  [Play, "修复侧栏样式", "修改侧栏宽度到 288 px，并更新背景色"],
] as const
const everyday = [
  [ClipboardList, "整理工作周报", snippets["生成工作周报"]],
  [FileText, "提炼会议纪要", "整理会议纪要并列出待办事项"],
  [Folder, "梳理项目资料", "帮我梳理项目资料和目录结构"],
] as const
type ComposerProps={s:Session;code:boolean;update:Update;model:string;setModel:(v:string)=>void;effort:string;setEffort:(v:string)=>void;open:(v:Panel)=>void}
export function Composer({s,code,update,model,setModel,effort,setEffort,open}:ComposerProps) {
  const home=!s.turns.length, running=busy(s), gate=s.turns.at(-1)?.phase==="approval"
  const {text,attachments}=s.draft
  const has=!!text.trim()||attachments.length>0
  const input=useRef<HTMLTextAreaElement>(null)
  const pick=useRef<HTMLInputElement>(null)
  const patch=(change:Partial<Session>)=>update(current=>({...current,...change}))
  const fill=(value:string)=>{
    patch({draft:{text:value,attachments}})
    input.current?.focus()
  }
  const attach=(names:string[])=>{
    patch({draft:{text,attachments:[...new Set([...attachments,...names])]}})
    input.current?.focus()
  }
  const send=(how:"send"|"queue"|"interrupt")=>{
    if(!has)return
    update(current=>submit(current,how,code))
    if(running)toast(how==="interrupt"?"已打断，开始新一轮":gate||how==="queue"?"已加入队列":"已补充到当前任务")
    input.current?.focus()
  }
  const suggestions=/(^|\s)\/$/.test(text)?Object.keys(snippets):text.endsWith("@")?fileNames:[]
  function choose(v:string){
    const before=text.slice(0,-1)
    if(text.endsWith("/"))fill(before+snippets[v as keyof typeof snippets])
    else { patch({draft:{text:before,attachments:[...new Set([...attachments,v])]}});input.current?.focus() }
  }
  function key(e:KeyboardEvent<HTMLTextAreaElement>){
    if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return
    if(e.key==="Escape"&&suggestions.length){e.stopPropagation();fill(text.slice(0,-1));return}
    if(e.key!=="Enter"||e.shiftKey||e.altKey)return
    e.preventDefault()
    if(suggestions.length)choose(suggestions[0])
    else send(e.metaKey||e.ctrlKey?"queue":"send")
  }
  useLayoutEffect(()=>{input.current?.focus({preventScroll:true})},[s.id,home])
  useLayoutEffect(()=>{
    const el=input.current!
    el.style.height="0px"
    el.style.height=el.scrollHeight+"px"
  },[text,home])
  return <div className={home?"landing":"dock"}>
    <div className="measure">
      {home&&<h1><span className="mark"/>{code?"今天想构建什么？":"今天想做点什么？"}</h1>}
      {gate&&<section className="approval" aria-label="写入审批">
        <strong><ShieldQuestion/>允许修改 theme.css 吗？</strong>
        <p>仅本次 · 修改模拟工作区中的侧栏宽度与背景。</p>
        <div><button onClick={()=>open("改动")}>查看差异</button>
          <button className="end" onClick={()=>update(c=>lastTurn(c,{phase:"denied"}))}>拒绝</button>
          <button className="primary" onClick={()=>update(c=>lastTurn(c,{phase:"working"}))}>允许一次</button></div>
      </section>}
      {!!s.queue.length&&<div className="queue">{s.queue.map((item,i)=><div key={i}>
        <ListPlus/><span>排队 {i+1} · {item.text||item.attachments.join("、")}</span>
        <button className="end icon" title="移出队列" aria-label="移出队列" onClick={()=>patch({queue:s.queue.filter((_,j)=>j!==i)})}><X/></button>
      </div>)}</div>}
      {suggestions.length>0&&<div className="suggest">{suggestions.map(v=><button key={v} onClick={()=>choose(v)}>{v}</button>)}</div>}
      <div className="input-card">
        {attachments.length>0&&<div className="chips">{attachments.map(name=><button key={name} title={"移除 "+name} onClick={()=>patch({draft:{text,attachments:attachments.filter(v=>v!==name)}})}><FileText/><span>{name}</span><X/></button>)}</div>}
        <div className="inputrow">
          <textarea ref={input} rows={1} value={text} aria-label="任务输入" onKeyDown={key} onChange={e=>fill(e.target.value)}
            placeholder={gate?"等待授权，输入后回车排队":running?"回车补充，⌘ ↵ 排队":home?code?"描述任务或提出问题，输入 / 使用技能":"有问题，尽管问…":"继续对话…"}/>
          <input hidden type="file" multiple ref={pick} onChange={e=>{
            attach(Array.from(e.target.files??[],f=>f.name));e.target.value=""
          }}/>
          <Menu label="添加" className="icon add" trigger={<Plus/>}>
            <button onClick={()=>pick.current?.click()}><Paperclip/>添加附件（仅文件名）</button>
            <button onClick={()=>fill(text+"@")}><FileText/>引用项目文件</button>
            <button onClick={()=>fill(text?text+" /":"/")}><CodeXml/>使用技能</button>
          </Menu>
          <div className="send-actions">
            {running&&has&&<>
              <button className="icon" title="加入队列 ⌘ ↵" aria-label="加入队列" onClick={()=>send("queue")}><ListPlus/></button>
              {!gate&&<button className="icon" title="补充到当前任务" aria-label="补充到当前任务" onClick={()=>send("send")}><CornerDownLeft/></button>}
              <button className="interrupt" onClick={()=>send("interrupt")}><CircleStop/>打断并发送</button>
            </>}
            {running?<button className="stop" title="停止本轮" aria-label="停止本轮" onClick={()=>update(c=>lastTurn(c,{phase:"stopped"}))}><Square fill="currentColor"/></button>:
            <button className="send" disabled={!has} onClick={()=>send("send")} aria-label="发送" title="发送"><ArrowUp/></button>}
          </div>
        </div>
      </div>
      <div className="meta">
        <Menu label="选择项目" trigger={<><Folder/><span>{s.project===projects[2]?"选择项目":s.project}</span></>}>
          <Options values={projects} value={s.project} select={project=>patch({project,branch:branches[0]})}/>
        </Menu>
        {code&&<><span className="local"><Monitor/>本地</span>
          {s.project!==projects[2]&&<Menu label="选择分支" trigger={<><GitBranch/><span>{s.branch}</span></>}>
            <Options values={branches} value={s.branch} select={branch=>patch({branch})}/>
          </Menu>}</>}
        <div className="end"/>
        <Menu label="权限模式" className="icon" right trigger={s.auto?<ShieldCheck className="good"/>:<ShieldQuestion/>}>
          <small>模拟写入权限</small>
          <Options values={["每次询问","本会话自动允许"]} value={s.auto?"本会话自动允许":"每次询问"} select={v=>patch({auto:v==="本会话自动允许"})}/>
        </Menu>
        <Menu label="模型与思考强度" right className="model" trigger={<><span>{model}</span><small>{effort}</small><ChevronDown/></>}>
          <small>模型</small><Options values={models} value={model} select={setModel}/>
          <hr/><small>思考强度</small><Options values={["低","中","高","最大"]} value={effort} select={setEffort}/>
        </Menu>
        {!home&&<button className="context" aria-label="查看上下文与任务进度" title="上下文用量 · 模拟" onClick={()=>open("活动")}><i/></button>}
      </div>
      {home&&<div className="starters">{(code?starters:everyday).map(([Icon,title,value])=>
        <button key={title} onClick={()=>fill(value)}><Icon/>{title}<ArrowUpRight className="end"/></button>)}</div>}
    </div>
  </div>
}
