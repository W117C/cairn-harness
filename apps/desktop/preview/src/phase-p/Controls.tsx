import { useEffect, useId, useRef, type ReactNode } from "react"
import { Check, X } from "lucide-react"
import { toast } from "sonner"

export function Menu({label, trigger, children, className, right}: {
  label: string; trigger: ReactNode; children: ReactNode; className?: string; right?: boolean
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  function position() {
    const box = anchor.current!.getBoundingClientRect()
    const node = panel.current!
    const left = right ? box.right - node.offsetWidth : box.left
    const top = box.bottom + 5 + node.offsetHeight < innerHeight ? box.bottom + 5 : box.top - node.offsetHeight - 5
    node.style.left = Math.max(6, Math.min(left, innerWidth - node.offsetWidth - 6)) + "px"
    node.style.top = Math.max(6, top) + "px"
  }
  return <>
    <button ref={anchor} type="button" className={className} title={label} aria-label={label} popoverTarget={id}>{trigger}</button>
    <div popover="auto" id={id} className="menu" ref={panel} onToggle={e=>{
      if(e.newState==="open") {
        position()
        panel.current?.querySelector("button")?.focus({preventScroll:true})
      }
    }} onKeyDown={e=>{
      if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return
      e.preventDefault()
      const all=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
      const i=all.indexOf(document.activeElement as HTMLButtonElement)
      all[e.key==="Home"?0:e.key==="End"?all.length-1:(i+(e.key==="ArrowDown"?1:-1)+all.length)%all.length]?.focus()
    }} onClick={e=>{
      if ((e.target as Element).closest("button")) panel.current?.hidePopover()
    }}>{children}</div>
  </>
}

export function Options({values, value, select}:{values:readonly string[];value:string;select:(v:string)=>void}){
  return values.map(v=><button key={v} onClick={()=>select(v)} aria-pressed={value===v}>{v}{value===v&&<Check className="end"/>}</button>)
}

export function Modal({title,close,children,wide}:{title:string;close:()=>void;children:ReactNode;wide?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const d=ref.current!
    d.showModal()
    d.querySelector('input')?.focus()
    return ()=>d.close()
  },[])
  return <dialog aria-label={title} ref={ref} className={wide?"wide":""} onCancel={close}
    onClick={e=>{if(e.target===ref.current) close()}}>
    <div className="modal-body">
      <header><h2>{title}</h2><button className="end icon" onClick={close} aria-label="关闭"><X/></button></header>
      {children}
    </div>
  </dialog>
}

export async function copy(text:string){
  try { await navigator.clipboard.writeText(text); toast("已复制") }
  catch { toast("无法访问剪贴板，请选中文字复制") }
}
