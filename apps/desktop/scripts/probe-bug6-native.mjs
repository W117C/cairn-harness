// bug 6 独立证据：用 macOS 真实鼠标事件（cliclick / osascript）拖标题栏空白处。
// Playwright 的 page.mouse 走 CDP Input.dispatchMouseEvent，不经系统窗口拖拽路径，
// 所以「窗口未动」不能证明 -webkit-app-region: drag 失效。这里用系统级事件验证。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
const DESKTOP = "/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const profile = mkdtempSync(join(tmpdir(), "cairn-bug6-native-"));
const app = await electron.launch({ args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: DESKTOP + "/../..", VITE_DEV_SERVER_URL: "http://localhost:5173" }, headless: false, timeout: 120000 });
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60000 });
await page.setViewportSize({ width: 1200, height: 800 });
await page.waitForTimeout(1200);
// 窗口移到屏幕内已知位置
await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setBounds({ x: 100, y: 100, width: 1200, height: 800 }); });
await page.waitForTimeout(600);
const gap = await page.evaluate(() => {
  const header = document.querySelector(".session-header");
  const hr = header.getBoundingClientRect();
  const covered = [];
  for (const el of header.querySelectorAll("*")) { const cs = getComputedStyle(el); if (cs.display === "none") continue; const r = el.getBoundingClientRect(); if (r.width === 0) continue; covered.push([Math.round(r.x), Math.round(r.x + r.width)]); }
  const y = Math.round(hr.y + hr.height / 2);
  for (let x = Math.round(hr.x) + 4; x < Math.round(hr.x + hr.width) - 4; x += 8) if (!covered.some(([a, b]) => x >= a && x < b)) return { x, y };
  return null;
});
const w0 = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0].getBounds(); return { x: w.x, y: w.y }; });
console.log("窗口初始:", JSON.stringify(w0), " 空白点(页面坐标):", JSON.stringify(gap));
// 页面坐标 → 屏幕坐标（窗口内容区原点 = 窗口 bounds + 标题栏偏移；frameless 时约等于 bounds）
const screenX = w0.x + gap.x, screenY = w0.y + gap.y;
console.log(`系统级拖动：屏幕(${screenX},${screenY}) → (+160,+80)`);
// osascript 不能拖拽；用 Swift + CoreGraphics 发系统级鼠标事件（macOS 自带 swift）。
// 这条路径经 HID event tap，会走真实的窗口拖拽逻辑 —— 与 CDP 合成事件不同。
const swiftSrc = `
import CoreGraphics
import Foundation
let x0 = Double(${screenX}), y0 = Double(${screenY})
func post(_ t: CGEventType, _ x: Double, _ y: Double) {
  if let e = CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left) {
    e.post(tap: .cghidEventTap)
  }
}
post(.mouseMoved, x0, y0); usleep(150_000)
post(.leftMouseDown, x0, y0); usleep(150_000)
for i in 1...16 { post(.leftMouseDragged, x0 + Double(i) * 10, y0 + Double(i) * 5); usleep(30_000) }
usleep(150_000)
post(.leftMouseUp, x0 + 160, y0 + 80); usleep(300_000)
print("done")
`;
const swiftFile = join(profile, "drag.swift");
writeFileSync(swiftFile, swiftSrc);
try { execSync(`/usr/bin/swift ${JSON.stringify(swiftFile)}`, { stdio: "inherit" }); }
catch (e) { console.log("Swift 拖动失败:", String(e).slice(0, 160)); }
await page.waitForTimeout(700);
const w1 = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0].getBounds(); return { x: w.x, y: w.y }; });
const moved = w0.x !== w1.x || w0.y !== w1.y;
console.log("窗口拖动后:", JSON.stringify(w1), moved ? "✓ 窗口移动（drag 真实生效）" : "✗ 窗口未动");
await app.close(); try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
