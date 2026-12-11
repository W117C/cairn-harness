// 阶段 3.5-3：逐个能力页读侧栏中段实际渲染了什么。只读。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";
const D="/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const p=mkdtempSync(join(tmpdir(),"sb-p-")), w=mkdtempSync(join(tmpdir(),"sb-w-"));
const b=buildSeedFixture({profileDir:p,workspaceDir:w,clean:true});
const app=await electron.launch({args:[D,"--no-sandbox",`--user-data-dir=${p}`],cwd:D,
 env:{...process.env,CAIRN_SNAPSHOT:"1",VITE_DEV_SERVER_URL:"http://localhost:5173",...b.env},headless:true,timeout:120000});
const page=await app.firstWindow({timeout:120000});
await page.waitForFunction(()=>document.getElementById("root")?.children.length>0,null,{timeout:60000});
await page.setViewportSize({width:1440,height:900}); await page.waitForTimeout(1500);
// 展开能力组
const cap=page.locator('[data-rail-group="capabilities"] button').first();
if ((await cap.getAttribute("aria-expanded"))==="false") { await cap.click(); await page.waitForTimeout(400); }
const read=()=>page.evaluate(()=>{
  const sessions=document.querySelectorAll(".session").length;
  const pageCtx=document.querySelectorAll(".page-context-item").length;
  const active=[...document.querySelectorAll(".app-rail-item[aria-current]")].map(e=>e.getAttribute("data-row"));
  const buckets=document.querySelectorAll(".s-bucket").length;
  return {sessions,pageCtx,buckets,active};
});
console.log("chat:", JSON.stringify(await read()));
for (const row of ["skills","plugins","memory","worktrees","automation","evolve","usage"]) {
  const it=page.locator(`.app-rail-item[data-row="${row}"]`).first();
  if ((await it.count())===0) { console.log(`${row}: 导航项不存在`); continue; }
  await it.click(); await page.waitForTimeout(1100);
  console.log(`${row}:`, JSON.stringify(await read()));
}
await app.close(); rmSync(p,{recursive:true,force:true}); rmSync(w,{recursive:true,force:true}); process.exit(0);
