// 阶段 3A-3：文本输入聚焦时——内部无焦点框、外层边框加深且 ≥3:1。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";
const D="/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const p=mkdtempSync(join(tmpdir(),"if-p-")), w=mkdtempSync(join(tmpdir(),"if-w-"));
const b=buildSeedFixture({profileDir:p,workspaceDir:w,clean:true});
const app=await electron.launch({args:[D,"--no-sandbox",`--user-data-dir=${p}`],cwd:D,
 env:{...process.env,CAIRN_SNAPSHOT:"1",VITE_DEV_SERVER_URL:"http://localhost:5173",...b.env},headless:true,timeout:120000});
const page=await app.firstWindow({timeout:120000});
await page.waitForFunction(()=>document.getElementById("root")?.children.length>0,null,{timeout:60000});
await page.setViewportSize({width:1440,height:900}); await page.waitForTimeout(1500);

/* 2026-12-05（阶段 3.6-4）：focus 与读值**必须分开**。
   .composer-card / .ui-search 等容器有 transition: border-color .12s，
   focus() 后立刻读 computed 拿到的是过渡起始值（3.5-6 实测）。
   这里先 focus，等 400ms 落定，再读。 */
const check = async (label, inputSel, wrapSel) => {
  const ok = await page.evaluate((s) => { const e = document.querySelector(s); if (!e) return false; e.focus(); return true; }, inputSel);
  if (!ok) return { label, err: "无输入框" };
  await page.waitForTimeout(400);
  return page.evaluate(({inputSel,wrapSel,label})=>{
  const parse=(s)=>{const c=s.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
    if(c) return {r:+c[1]*255,g:+c[2]*255,b:+c[3]*255,a:c[4]===undefined?1:+c[4]};
    const m=s.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\)/);
    return m?{r:+m[1],g:+m[2],b:+m[3],a:m[4]===undefined?1:+m[4]}:null;};
  const over=(f,bg)=>({r:f.r*f.a+bg.r*(1-f.a),g:f.g*f.a+bg.g*(1-f.a),b:f.b*f.a+bg.b*(1-f.a)});
  const lum=(c)=>{const f=(v)=>{const x=v/255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b);};
  const ratio=(a,b)=>{const l1=lum(a),l2=lum(b);return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);};
  const inp=document.querySelector(inputSel); if(!inp) return {label,err:"无输入框"};
  const cs=getComputedStyle(inp);
  const wrap=inp.closest(wrapSel);  // 用祖先，不用 querySelector —— 页面可能有多个同类容器
  const wcs=wrap?getComputedStyle(wrap):null;
  const pageBg=parse(getComputedStyle(document.body).backgroundColor);
  const bc=wcs?parse(wcs.borderColor):null;
  const composited=bc?over(bc,pageBg):null;
  const rules=[];
  const walk=(rs,ctx)=>{ for(const r of rs){
    if(r.cssRules){ walk(r.cssRules, ctx+"@"+(r.constructor.name)+":"+(r.name||r.conditionText||"")); continue; }
    if(!r.selectorText) continue;
    try{ if(wrap&&wrap.matches(r.selectorText)&&(r.style.borderColor||r.style.border||r.style.borderTopColor))
      rules.push(ctx+" "+r.selectorText.slice(0,55)+" => "+(r.style.borderColor||r.style.border||r.style.borderTopColor)+" ["+(r.style.getPropertyPriority("border-color")||r.style.getPropertyPriority("border")||"-")+"]"); }catch{}
  }};
  for(const sh of document.styleSheets){let rs;try{rs=sh.cssRules;}catch{continue;} walk(rs,"");}
  const chain=[]; let q=inp; for(let i=0;i<12&&q;i++){chain.push(q.tagName+"."+(typeof q.className==="string"?q.className:""));q=q.parentElement;}
  return {label, matchedBorderRules:rules, chain, active:document.activeElement===inp, wrapMatches:wrap?wrap.matches(":focus-within"):null,
    matchesHi: wrap?wrap.matches(".app .main .composer-card:focus-within"):null,
    inlineBorder: wrap?wrap.style.borderColor||"(无)":"", 
    innerOutline:`${cs.outlineWidth} ${cs.outlineStyle}`,
    innerShadow:cs.boxShadow==="none"?"none":"有",
    wrapBorder:wcs?`${wcs.borderTopWidth} ${wcs.borderColor}`:"无外层",
    contrast:composited?+ratio(composited,pageBg).toFixed(2):null};
},{inputSel,wrapSel,label});
};

console.log("首页:", JSON.stringify(await check("任务输入框","[data-composer-input]",".composer-card")));
await page.locator(".account-settings").first().click(); await page.waitForTimeout(900);
console.log("设置:", JSON.stringify(await check("设置搜索",".sp-nav-search-input",".sp-nav-search")));
await page.locator(".sp-nav-item",{hasText:"模型与 Provider"}).first().click(); await page.waitForTimeout(800);
console.log("Provider:", JSON.stringify(await check("Provider 输入",".ss-field > input, .ss-input",".ss-field")));
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
await page.locator('.app-rail-item[data-row="plugins"]').first().click().catch(()=>{}); await page.waitForTimeout(1200);
console.log("插件市场:", JSON.stringify(await check("市场搜索",".ui-search > input",".ui-search")));
await app.close(); rmSync(p,{recursive:true,force:true}); rmSync(w,{recursive:true,force:true}); process.exit(0);
