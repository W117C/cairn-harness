// 「点哪里改哪里」预览流程（docs/PROJECT-DESIGN.md §9.4 第 1 条 v1）：
//  · 改前/改后对比：选元素时截「改前」，点「对比改前」截当前页作「改后」并排看（新 IPC browserCapture）；
//  · 改完自动刷新：run 收束且浏览器正看预览页 ⇒ reload；
//  · ⌘⇧S 在没有就绪预览时先起当前工作区的预览，等页面加载完再进入选择。
// 本仓桌面端没有 jsdom：纯判据真跑（isPreviewTabUrl / shouldReloadPreviewAfterRun），
// 渲染层接线读「面」（不是单文件），主进程接线单独读源码。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INVOKE_CHANNELS } from "../src/main/channels";
import { canAutoStartStaticPreview, parsePreviewTargets, planAutoPreview } from "../src/renderer/preview-auto";
import { isPreviewTabUrl, previewInWorkspace, shouldReloadPreviewAfterRun } from "../src/renderer/preview-compare";
import { workspaceHasRunning } from "../src/renderer/state/session-identity";
import { readAppSurface } from "./helpers/app-surface";

const repo = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("改完自动刷新预览的判据（纯函数）", () => {
  it("同 origin 才算预览页：预览服务固定在本机回环的随机端口", () => {
    expect(isPreviewTabUrl("http://127.0.0.1:5173/", "http://127.0.0.1:5173/index.html")).toBe(true);
    expect(isPreviewTabUrl("http://127.0.0.1:5173/index.html", "http://127.0.0.1:5173/")).toBe(true);
    expect(isPreviewTabUrl("http://127.0.0.1:5173/", "https://example.com/")).toBe(false);
    expect(isPreviewTabUrl("http://127.0.0.1:5173/", "http://127.0.0.1:6006/")).toBe(false);
  });

  it("缺 URL / 非法 URL 一律 false（不猜）", () => {
    expect(isPreviewTabUrl(undefined, "http://127.0.0.1:5173/")).toBe(false);
    expect(isPreviewTabUrl("http://127.0.0.1:5173/", undefined)).toBe(false);
    expect(isPreviewTabUrl("", "http://127.0.0.1:5173/")).toBe(false);
    expect(isPreviewTabUrl("not a url", "http://127.0.0.1:5173/")).toBe(false);
  });

  it("只有「在跑 → 收束」那一拍、且活动标签就是预览页时才刷新", () => {
    const preview = "http://127.0.0.1:5173/";
    expect(shouldReloadPreviewAfterRun(true, false, preview, "http://127.0.0.1:5173/")).toBe(true);
    expect(shouldReloadPreviewAfterRun(false, true, preview, "http://127.0.0.1:5173/")).toBe(false); // 开跑，不刷
    expect(shouldReloadPreviewAfterRun(true, true, preview, "http://127.0.0.1:5173/")).toBe(false); // 还在跑
    expect(shouldReloadPreviewAfterRun(false, false, preview, "http://127.0.0.1:5173/")).toBe(false); // 本来就没在跑
    expect(shouldReloadPreviewAfterRun(true, false, preview, "https://example.com/")).toBe(false); // 别的网页不误刷
    expect(shouldReloadPreviewAfterRun(true, false, undefined, "http://127.0.0.1:5173/")).toBe(false); // 没有预览
  });

  it("previewInWorkspace：目录本身与目录里的 HTML 文件才算，前缀相近的别的工作区不算", () => {
    expect(previewInWorkspace("/a/b", "/a/b")).toBe(true);
    expect(previewInWorkspace("/a/b/index.html", "/a/b")).toBe(true);
    expect(previewInWorkspace("/a/bc/x.html", "/a/b")).toBe(false);
    expect(previewInWorkspace("/x/y", null)).toBe(true);
  });

  it("workspaceHasRunning：按 runKey 的 JSON 元组归属工作区；裸 id 键不计", () => {
    const keys = new Set([JSON.stringify(["/a", "s1"]), "bare-id"]);
    expect(workspaceHasRunning(keys, "/a")).toBe(true);
    expect(workspaceHasRunning(keys, "/b")).toBe(false);
    expect(workspaceHasRunning(new Set(["bare-id"]), "/a")).toBe(false);
    expect(workspaceHasRunning(keys, null)).toBe(false);
  });
});

describe("预览常驻的存储与自动判据（纯函数）", () => {
  it("parsePreviewTargets：坏 JSON / 非对象 / 空键值 / 非字符串值一律丢弃", () => {
    expect(parsePreviewTargets(null)).toEqual({});
    expect(parsePreviewTargets("")).toEqual({});
    expect(parsePreviewTargets("{bad")).toEqual({});
    expect(parsePreviewTargets("[1,2]")).toEqual({});
    expect(parsePreviewTargets('{"\\/a":"\\/a","\\/b":"\\/b\\/index.html","":"x","\\/c":"","\\/d":3}'))
      .toEqual({ "/a": "/a", "/b": "/b/index.html" });
  });

  it("canAutoStartStaticPreview：只有受控静态目录才自动起（Vite 首次要装依赖，不自动）", () => {
    expect(canAutoStartStaticPreview({ verdict: "supported", runKind: "static" })).toBe(true);
    expect(canAutoStartStaticPreview({ verdict: "supported", runKind: "vite" })).toBe(false);
    expect(canAutoStartStaticPreview({ verdict: "needs-info", runKind: "static" })).toBe(false);
    expect(canAutoStartStaticPreview(null)).toBe(false);
  });
});

describe("planAutoPreview（预览常驻状态机，表驱动）", () => {
  const base = { activeSession: true, handled: false, liveStatus: null, rememberedTarget: undefined } as const;

  it("首页（没会话）什么都不做", () => {
    expect(planAutoPreview({ ...base, activeSession: false, rememberedTarget: "/a" })).toEqual({ kind: "none" });
  });

  it("预览在途中（preparing/starting）不抢", () => {
    expect(planAutoPreview({ ...base, liveStatus: "preparing", rememberedTarget: "/a" })).toEqual({ kind: "none" });
    expect(planAutoPreview({ ...base, liveStatus: "starting" })).toEqual({ kind: "none" });
  });

  it("ready 只在本次进入工作区第一次接回窗格；已接过（切会话/快照刷新）不再抢", () => {
    expect(planAutoPreview({ ...base, liveStatus: "ready" })).toEqual({ kind: "ensure-pane" });
    expect(planAutoPreview({ ...base, liveStatus: "ready", handled: true })).toEqual({ kind: "none" });
  });

  it("failed：有记住的目标就忘掉，没有就不动；stopped（用户停的）不擅自重开", () => {
    expect(planAutoPreview({ ...base, liveStatus: "failed", rememberedTarget: "/a" })).toEqual({ kind: "forget" });
    expect(planAutoPreview({ ...base, liveStatus: "failed" })).toEqual({ kind: "none" });
    expect(planAutoPreview({ ...base, liveStatus: "stopped", rememberedTarget: "/a" })).toEqual({ kind: "none" });
  });

  it("没有活预览：有记住的目标就重开；没有就诊断；已处理过则不动", () => {
    expect(planAutoPreview({ ...base, rememberedTarget: "/a/index.html" })).toEqual({ kind: "open", target: "/a/index.html" });
    expect(planAutoPreview(base)).toEqual({ kind: "diagnose" });
    expect(planAutoPreview({ ...base, handled: true })).toEqual({ kind: "none" });
  });
});

describe("改前/改后对比 + 自动刷新的接线", () => {
  const surface = readAppSurface();

  it("browserCapture 通道三面齐全：通道表 + 主进程 wired + 渲染层调用", () => {
    expect(INVOKE_CHANNELS.browserCapture).toBe("agent:browser-capture");
    const indexTs = repo("../src/main/index.ts");
    expect(indexTs).toMatch(/^\s*browserCapture\s*:\s*\(id, owner\)\s*=>\s*browserHost\.capture\(/m);
    expect(indexTs).toContain('key === "browserClose" || key === "browserPickElement" || key === "browserCapture"');
    expect(surface).toContain("window.agent.browserCapture(");
  });

  it("主进程 capture 用 capturePage 截当前视口，空图/没视图显式失败", () => {
    const hostTs = repo("../src/main/browser-host.ts");
    expect(hostTs).toContain("async capture(id: string, owner?: BrowserWindow | null)");
    expect(hostTs).toContain("await e.view.webContents.capturePage()");
    expect(hostTs).toContain("image.getSize().width");
    expect(hostTs).toContain("image.resize({ width: 1600 })");
    expect(hostTs).toContain(".toDataURL()");
    expect(hostTs).toContain("if (image.isEmpty()) return { ok: false");
  });

  it("选元素即截「改前」，工具栏有「对比改前」，对比层有改前/改后两张图", () => {
    expect(surface).toContain("对比改前");
    expect(surface).toContain("改前 / 改后");
    expect(surface).toContain('aria-label="改前改后对比"');
    expect(surface).toContain('aria-label="对比改前"');
    // 对比层是 DOM 叠在 .bp-view 里：打开期间原生视图必须收零，否则会盖住对比图。
    expect(surface).toContain("if (compareOpenRef.current) { hideAllViews(); return; }");
  });

  it("run 收束自动刷新预览：workspaceRunning 从 WorkbenchView 一路传到 BrowserPane", () => {
    expect(surface).toContain("workspaceHasRunning(runningSetVal, activeWorkspace)");
    expect(surface).toContain("workspaceRunning={workspaceRunning}");
    expect(surface).toContain("{...(workspaceRunning !== undefined ? { workspaceRunning } : {})}");
    expect(surface).toContain("{...(props.workspaceRunning !== undefined ? { workspaceRunning: props.workspaceRunning } : {})}");
    expect(surface).toContain("shouldReloadPreviewAfterRun(was, now, props.initialUrl, st?.url)");
    expect(surface).toContain("if (previewChanged) return;");
  });

  it("⌘⇧S 先起预览并等页面就绪：排队信号 + 待选择；不可预览的工作区不报预览错、退回旧行为", () => {
    expect(surface).toContain("setPickQueued(true)");
    expect(surface).toContain('window.agent.projectDiagnose(ws)');
    expect(surface).toContain('if (d.verdict === "supported") void openPreview(ws)');
    expect(surface).toContain("setPickSignal((s) => s + 1)");
    expect(surface).toContain("pendingPickRef.current = true");
    // 导航在途时不把旧页面当成选择目标（等 loading 结束 / 导航落定再选）；空窗格直接走 doPick 的提示。
    expect(surface).toContain("(st !== undefined && st.loading) || navPendingRef.current !== null");
    expect(surface).toContain("navPendingRef.current = { viewId, url }");
  });

  it("改前/改后与页面绑定：换页作废旧截图，迟到的截图结果被 token 丢弃", () => {
    expect(surface).toContain("compareTokenRef.current !== token");
    expect(surface).toContain("invalidateCompare();");
    expect(surface).toContain("navPendingRef.current = null");
  });

  it("预览常驻接线：记住上次目标、进入工作区自动接回、静态目录默认自动开、首页不抢跑", () => {
    expect(surface).toContain("parsePreviewTargets(window.localStorage.getItem(PREVIEW_TARGETS_KEY))");
    expect(surface).toContain("canAutoStartStaticPreview(d)");
    expect(surface).toContain("planAutoPreview({");
    expect(surface).toContain('if (!focusModeRef.current) openPane("browser");');
    expect(surface).toContain("if (activeId === null) return; // 首页不自动起预览");
    expect(surface).toContain("previewEntry !== null && previewEntry.ws === ws");
    expect(surface).toContain("useChrome({ setLastError, setLastNotice, setPickSignal, activeWorkspace, activeId, activeWorkspaceRef })");
  });
});
