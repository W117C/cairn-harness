// browser 窗格的主进程宿主：Electron WebContentsView（蓝本 §3.5）。
// 设计要点：
//   · **独立干净 profile**（persist:cairn-browser——不带个人登录与历史，与主窗口隔离）；
//   · 视图叠在窗口 contentView 上（原生层），位置由渲染层报告容器矩形（setBounds）；
//   · 零 Node 集成（sandbox/contextIsolation 默认持有），只导航；
//   · 导航状态（URL/可后退/可前进/加载中）推送给渲染层（工具条回显）。
// 站点授权决策不在本层（渲染层在导航前问；本层只管执行）。
import { WebContentsView, type BrowserWindow } from "electron";
import { isUnattendedBrowserScope } from "../../../../src/permissions/network";

export interface BrowserState {
  id: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** v7 元素选择回程：页内 ⌘⇧S（页面焦点不在渲染层，按键由 before-input-event 捕获）。
   *  与 browserPickElement 返回同形；只在发生选择时出现，普通状态推送不带。 */
  pick?: { ok: boolean; selector?: string; snippet?: string; url?: string; error?: string };
  /** 页内跳转/重定向被拦下、需要用户授权：渲染层用现有站点授权卡问一次。 */
  pending?: { url: string };
}

interface Entry { tabId: string; view: WebContentsView; owner: BrowserWindow }

/** 一次导航的处置（纯函数面；判卷直接钉，不靠源码断言）。 */
export type NavigationDecision =
  /** 放行。 */
  | "allow"
  /** 主框架跳未授权站点：拦下，并给渲染层一张待批卡（用户可显式授权这个 host）。 */
  | "block-main"
  /** 子框架（iframe）跳未授权站点：拦下，但**不**动本窗格的标题与待批卡
   *  （页面的第三方 iframe 不是用户发起的导航；一个带十个追踪像素的页面不该弹十张卡）。 */
  | "block-frame";

/** 目标 host 是否在授权面内（纯函数面）。
 *  只认 http/https；localhost 与回环地址视作本地面（与渲染层 sitePermissionFor 的 "local" 同口径）。 */
export function hostAllowed(raw: string, allowedHosts: ReadonlySet<string>): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || allowedHosts.has(host);
  } catch {
    return false;
  }
}

/** 一次导航的处置判据（纯函数面）。
 *
 *  **为什么主框架与子框架要分开**：`will-navigate` / `will-redirect` **只对主框架触发**。
 *  旧实现只挂这两个 ⇒ 页面里一个 `<iframe src="https://intranet.corp/">` 就能把未授权站点
 *  拉进窗格跑 JS/WebSocket，而 UI 上那份"已授权站点"清单（还能逐站移除）让人以为它限定了
 *  这个窗格能到哪。Electron 44 有 `will-frame-navigate`（主框架与子框架都触发，带 isMainFrame）——
 *  接上这一支才是完整的闸。
 *
 *  主框架那一支仍走 `will-navigate`（文案与待批语义逐字不变）；这里对主框架也返回 block-main，
 *  是为了让判据本身自洽、可单测——接线时主框架那一支由 will-navigate 负责，不重复弹卡。 */
export function decideNavigation(url: string, isMainFrame: boolean, allowedHosts: ReadonlySet<string>): NavigationDecision {
  if (hostAllowed(url, allowedHosts)) return "allow";
  return isMainFrame ? "block-main" : "block-frame";
}

export class BrowserHost {
  /** 已授权站点（host）。只由 open() 的显式导航写入——渲染层在地址栏提交前已问过用户。 */
  private readonly allowedHosts = new Set<string>();
  private readonly entries = new Map<string, Entry>();
  /** 活动标签跟踪（浏览器驾驶三件）：window.id → 最后一次拿到非零矩形的 entry key。 */
  private readonly activeKeyByWin = new Map<number, string>();
  private readonly observedOwners = new WeakSet<BrowserWindow>();
  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly push: (state: BrowserState, owner?: BrowserWindow) => void,
  ) {}

  private keyOf(id: string, win: BrowserWindow): string {
    return `${String(win.id)}:${id}`;
  }

  private resolveKey(id: string, owner?: BrowserWindow | null): string | null {
    if (owner !== undefined) {
      if (owner === null || owner.isDestroyed()) return null;
      const key = this.keyOf(id, owner);
      return this.entries.has(key) ? key : null;
    }
    const fallback = this.getWindow();
    if (fallback !== null && !fallback.isDestroyed()) {
      const key = this.keyOf(id, fallback);
      if (this.entries.has(key)) return key;
    }
    let matchedKey: string | null = null;
    for (const [k, entry] of this.entries) {
      if (entry.tabId === id) {
        if (matchedKey !== null) return null; // 同名标签跨多窗并存且未传 owner 时不猜
        matchedKey = k;
      }
    }
    return matchedKey;
  }

  private stateByKey(key: string): { state: BrowserState; owner: BrowserWindow } | null {
    const e = this.entries.get(key);
    if (e === undefined || e.view.webContents.isDestroyed()) return null;
    const wc = e.view.webContents;
    return {
      owner: e.owner,
      state: {
        id: e.tabId,
        url: wc.getURL(),
        title: wc.getTitle(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        loading: wc.isLoading(),
      },
    };
  }

  private emitKey(key: string): void {
    const cur = this.stateByKey(key);
    if (cur !== null) this.push(cur.state, cur.owner);
  }

  /** 元素选择结果封进一次 browserState 推送（普通状态与 pick 并存；视图已关则丢弃）。 */
  private pushPickKey(key: string, r: { ok: boolean; selector?: string; snippet?: string; url?: string; error?: string }): void {
    const cur = this.stateByKey(key);
    if (cur === null) return;
    const pick = r.ok
      ? { ok: true, ...(r.selector !== undefined ? { selector: r.selector } : {}), ...(r.snippet !== undefined ? { snippet: r.snippet } : {}), ...(r.url !== undefined ? { url: r.url } : {}) }
      : { ok: false, ...(r.error !== undefined ? { error: r.error } : {}) };
    this.push({ ...cur.state, pick }, cur.owner);
  }

  /** 冒烟/判卷用：底层 webContents（只用于观察权限与导航，不供业务路径调用）。 */
  webContentsForAudit(id: string, owner?: BrowserWindow | null): import("electron").WebContents | null {
    const key = this.resolveKey(id, owner);
    return key === null ? null : (this.entries.get(key)?.view.webContents ?? null);
  }

  /** 渲染层授权清单全量同步（移除站点/忘记全部后，主进程的页内跳转闸必须立刻跟上）。 */
  setAllowedHosts(hosts: readonly string[]): void {
    this.allowedHosts.clear();
    for (const h of hosts) {
      const host = h.trim().toLowerCase();
      if (host !== "") this.allowedHosts.add(host);
    }
  }

  /** 目标 URL 是否允许在本窗格导航：只认 http/https，且 host 已由显式地址栏导航授权
   *  （localhost 视作本地面，与渲染层 sitePermissionFor 的 "local" 同口径）。 */
  private targetAllowed(raw: string): boolean {
    return hostAllowed(raw, this.allowedHosts);
  }

  /** 创建（或复用后导航）某 id 的浏览器视图。 */
  open(id: string, url: string, owner: BrowserWindow | null = this.getWindow()): { ok: true } | { ok: false; error: string } {
    let host: string;
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { ok: false, error: `只允许 http/https，已拒绝：${u.protocol}` };
      }
      host = u.hostname.toLowerCase();
    } catch {
      return { ok: false, error: `不是合法 URL：${url}` };
    }
    const win = owner;
    if (win === null || win.isDestroyed()) return { ok: false, error: "调用窗口已关闭（浏览器视图无处安放）" };
    const key = this.keyOf(id, win);
    let e = this.entries.get(key);
    // 地址栏提交前渲染层已经问过用户；只有窗口归属有效时才记为授权。
    this.allowedHosts.add(host);
    if (e === undefined) {
      const view = new WebContentsView({
        webPreferences: {
          // 独立干净 profile：不共享主窗口会话（无个人登录与历史）。
          partition: "persist:cairn-browser",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.contentView.addChildView(view);
      e = { tabId: id, view, owner: win };
      this.entries.set(key, e);
      // 同一窗口不论开多少标签只订阅一次；窗口销毁不依赖 renderer 的卸载 IPC。
      if (!this.observedOwners.has(win)) {
        this.observedOwners.add(win);
        win.once("closed", () => {
          for (const [entryKey, entry] of [...this.entries.entries()]) {
            if (entry.owner === win) this.closeByKey(entryKey);
          }
        });
      }
      const wc = view.webContents;
      // 远端页面权限默认**全拒**：Electron 缺省会对 getUserMedia/geolocation/notifications/
      // clipboard-read 等请求自动批准，页内一行 JS 就能开摄像头/麦克风或读剪贴板。
      wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      wc.session.setPermissionCheckHandler(() => false);
      // 页内跳转 / 302 重定向 / window.open 都不经过地址栏：主进程按已授权 host 逐跳复查，
      // 未授权一律留在当前页（旧实现只有渲染层对「地址栏输入」问一次，跨域跳转直接放行）。
      wc.on("will-navigate", (ev, target) => {
        if (this.targetAllowed(target)) return;
        ev.preventDefault();
        const cur = this.stateByKey(key);
        if (cur !== null) this.push({ ...cur.state, title: `已拦截跳转：${target}（未授权站点；需要时在地址栏重新输入）`, pending: { url: target } }, cur.owner);
      });
      wc.on("will-redirect", (ev, target) => {
        if (this.targetAllowed(target)) return;
        ev.preventDefault();
        const cur = this.stateByKey(key);
        if (cur !== null) this.push({ ...cur.state, title: `已拦截重定向：${target}（未授权站点）`, pending: { url: target } }, cur.owner);
      });
      // 子框架（iframe）导航（2026-10-19 独立评审追出）：`will-navigate` / `will-redirect`
      // **只对主框架触发** ⇒ 页面里一个 `<iframe src="https://intranet.corp/">` 就能把未授权站点
      // 拉进窗格跑 JS/WebSocket，而 UI 上那份"已授权站点"清单（还能逐站移除）让人以为它限定了
      // 这个窗格能到哪。Electron 44 的 `will-frame-navigate` 主框架与子框架都触发（带 isMainFrame）
      // —— 实测真 Electron 44：子框架跳转时 will-navigate 根本不触发，will-frame-navigate 触发。
      // 主框架那一支仍由 will-navigate 负责（文案与待批语义逐字不变），这里只管子框架。
      wc.on("will-frame-navigate", (details) => {
        if (details.isMainFrame) return; // 主框架走 will-navigate
        if (decideNavigation(details.url, false, this.allowedHosts) === "allow") return;
        details.preventDefault();
        // 不推标题、不给待批卡：第三方 iframe 不是用户发起的导航，一个带十个追踪像素的页面
        // 不该弹十张卡、也不该把本窗格的标题改成"已拦截"。拦下的事实进主进程日志。
        console.warn("[browser] 已拦截子框架跳转（未授权站点）:", details.url);
      });
      // window.open / target=_blank（2026-10-17）：单窗格模型没有新标签页，默认行为会新开一个
      // 不受主窗口硬化约束的 Electron 窗口。这里把弹窗降级为「本窗格内导航」（仅 http/https），
      // 其余协议一律拒绝——既保留链接可用，又不把浏览面变成任意窗口工厂。
      wc.setWindowOpenHandler(({ url }) => {
        try {
          const u = new URL(url);
          if ((u.protocol === "http:" || u.protocol === "https:") && this.targetAllowed(u.href)) {
            void wc.loadURL(u.href).catch(() => undefined);
          }
        } catch { /* 非法 URL：拒绝 */ }
        return { action: "deny" };
      });
      wc.on("did-navigate", () => { this.emitKey(key); });
      wc.on("did-navigate-in-page", () => { this.emitKey(key); });
      wc.on("did-start-loading", () => { this.emitKey(key); });
      wc.on("did-stop-loading", () => { this.emitKey(key); });
      wc.on("page-title-updated", () => { this.emitKey(key); });
      wc.on("did-fail-load", (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
        // 只认主框架的失败（2026-10-19 独立评审追出）：Electron 的 did-fail-load 对**每个**帧都触发，
        // 而旧实现忽略 isMainFrame ⇒ 页面里一个加载失败的第三方 iframe（被拦的广告帧、
        // 拉不到的追踪像素）会把**那个 iframe 的 URL** 推成本窗格的 URL，标题也变成那句错误文案。
        // 实测真 Electron 44：主框架 did-navigate 之后，子框架失败事件才到 ⇒ 覆盖掉正确的 URL，
        // 而渲染层 `if (key === activeKeyRef.current && s.url !== "") setUrlDraft(s.url)`
        // 会照单全收 ⇒ 地址栏变成用户从没打开过的 URL（可以据此点进任意外站）。
        if (!isMainFrame) return;
        this.push({ id, url: validatedURL, title: `加载失败：${errorDescription}（${String(errorCode)}）`, canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), loading: false }, win);
      });
      // v7 元素选择：页面持有焦点时渲染层收不到 ⌘⇧S（原生视图独立 webContents）——
      // 在本层捕获再走同一 pickElement，结果经 browserState.pick 推回渲染层。
      wc.on("before-input-event", (ev, input) => {
        if (input.type !== "keyDown" || !input.meta || !input.shift || input.alt) return;
        if (input.key.toLowerCase() !== "s") return;
        ev.preventDefault();
        void this.pickElement(id, win).then((r) => { this.pushPickKey(key, r); });
      });
    }
    void e.view.webContents.loadURL(url).catch((err: unknown) => {
      this.push({ id, url, title: `加载失败：${err instanceof Error ? err.message : String(err)}`, canGoBack: false, canGoForward: false, loading: false }, win);
    });
    return { ok: true };
  }

  /** 容器矩形（渲染层报告的窗口内像素坐标；宽高 ≤0 视为隐藏）。 */
  setBounds(id: string, rect: { x: number; y: number; width: number; height: number }, owner?: BrowserWindow | null): void {
    const key = this.resolveKey(id, owner);
    if (key === null) return;
    const e = this.entries.get(key);
    if (e === undefined) return;
    if (rect.width <= 0 || rect.height <= 0) {
      e.view.setVisible(false);
      if (this.activeKeyByWin.get(e.owner.id) === key) this.activeKeyByWin.delete(e.owner.id);
      return;
    }
    e.view.setVisible(true);
    e.view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    // 活动标签跟踪（2026-11-06 浏览器驾驶三件）：非零矩形 = 用户正看着的那一张。
    // 渲染层在标签切换/窗格开合时同步矩形（切走 = 零矩形），所以「最后一次非零」就是活动面。
    this.activeKeyByWin.set(e.owner.id, key);
  }

  private activeEntry(owner?: BrowserWindow | null): Entry | null {
    const win = owner === undefined ? this.getWindow() : owner;
    if (win === null || win.isDestroyed()) return null;
    const key = this.activeKeyByWin.get(win.id);
    if (key === undefined) return null;
    const entry = this.entries.get(key);
    return entry !== undefined && !entry.view.webContents.isDestroyed() ? entry : null;
  }

  /** 浏览器驾驶三件用：当前活动标签（用户看得见的那张）；窗格全关/全隐藏 ⇒ null。 */
  activeTabId(owner?: BrowserWindow | null): string | null {
    return this.activeEntry(owner)?.tabId ?? null;
  }

  private checkAgentBrowserAccess(
    owner?: BrowserWindow | null,
    opts?: { unattended?: boolean },
  ): string | null {
    if (opts?.unattended === true || isUnattendedBrowserScope()) {
      return "无人值守/定时任务禁止访问认证浏览器（Tier 3 session-auth-browser 隔离，禁止读取 persist:cairn-browser 登录态）";
    }
    if (owner === undefined || owner === null || owner.isDestroyed()) {
      return "缺少交互窗口归属，禁止访问认证浏览器（Tier 3 session-auth-browser fail-closed）";
    }
    return null;
  }

  /** browser_navigate 的执行端：先过 Tier 3 交互隔离闸与 host 闸（未授权拒，工具不借道越闸），
   *  过闸后走 open() 的既有全链（视图复用/授权登记/加载失败推送）。活动标签不存在 ⇒ 拒。 */
  agentNavigate(
    url: string,
    owner?: BrowserWindow | null,
    opts?: { unattended?: boolean },
  ): { ok: boolean; error?: string } {
    const blocked = this.checkAgentBrowserAccess(owner, opts);
    if (blocked !== null) return { ok: false, error: blocked };
    const entry = this.activeEntry(owner);
    if (entry === null) {
      return { ok: false, error: "侧栏浏览器没有活动标签——先让用户打开浏览器窗格（⌘⇧B 或工具栏），再导航" };
    }
    if (!this.targetAllowed(url)) {
      const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
      return { ok: false, error: `站点未授权：${host}——授权走窗格地址栏的手动首访（弹卡允许后工具就能导航）` };
    }
    const opened = this.open(entry.tabId, url, entry.owner);
    return opened.ok ? { ok: true } : opened;
  }

  /** browser_snapshot：当前页 URL/标题/可见文本（帽 8000 字符）。只内省，不发请求。 */
  async snapshot(
    owner?: BrowserWindow | null,
    opts?: { unattended?: boolean },
  ): Promise<{ ok: boolean; url?: string; title?: string; text?: string; error?: string }> {
    const blocked = this.checkAgentBrowserAccess(owner, opts);
    if (blocked !== null) return { ok: false, error: blocked };
    const e = this.activeEntry(owner);
    if (e === null) return { ok: false, error: "侧栏浏览器没有活动标签——先让用户打开浏览器窗格" };
    try {
      const r = (await e.view.webContents.executeJavaScript(
        "JSON.stringify({ title: document.title, url: location.href, text: (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 8000) })",
        false,
      )) as string;
      if (this.activeEntry(e.owner) !== e) return { ok: false, error: "活动标签已切换或隐藏" };
      const parsed = JSON.parse(r) as { title?: string; url?: string; text?: string };
      return {
        ok: true,
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        ...(parsed.url !== undefined ? { url: parsed.url } : {}),
        ...(parsed.text !== undefined ? { text: parsed.text } : {}),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** browser_pick：按 CSS 选择器查元素（文本片段 + 标签名，帽 10 条）。只内省。 */
  async pickBySelector(
    selector: string,
    max: number,
    owner?: BrowserWindow | null,
    opts?: { unattended?: boolean },
  ): Promise<{ ok: boolean; matches?: { text: string; tag: string }[]; error?: string }> {
    const blocked = this.checkAgentBrowserAccess(owner, opts);
    if (blocked !== null) return { ok: false, error: blocked };
    const e = this.activeEntry(owner);
    if (e === null) return { ok: false, error: "侧栏浏览器没有活动标签——先让用户打开浏览器窗格" };
    // 选择器不原样拼进页面代码（页面上下文注入面）：JSON.stringify 成字符串字面量再进去。
    const script =
      "(() => { const sel = " + JSON.stringify(selector) + "; const cap = " + JSON.stringify(max) + ";" +
      " try { return JSON.stringify([...document.querySelectorAll(sel)].slice(0, cap).map(el => ({ text: (el.textContent || '').trim().slice(0, 200), tag: el.tagName.toLowerCase() }))); }" +
      " catch (e) { return JSON.stringify({ error: String(e && e.message || e) }); } })()";
    try {
      const r = (await e.view.webContents.executeJavaScript(script, false)) as string;
      if (this.activeEntry(e.owner) !== e) return { ok: false, error: "活动标签已切换或隐藏" };
      const parsed = JSON.parse(r) as { error?: string } | { text: string; tag: string }[];
      if (!Array.isArray(parsed)) return { ok: false, error: parsed.error ?? "选择器执行失败" };
      return { ok: true, matches: parsed };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  navigate(id: string, action: "back" | "forward" | "reload", owner?: BrowserWindow | null): void {
    const key = this.resolveKey(id, owner);
    if (key === null) return;
    const e = this.entries.get(key);
    if (e === undefined) return;
    const wc = e.view.webContents;
    if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === "reload") wc.reload();
    this.emitKey(key);
  }

  private closeByKey(key: string): void {
    const e = this.entries.get(key);
    if (e === undefined) return;
    this.entries.delete(key);
    if (this.activeKeyByWin.get(e.owner.id) === key) this.activeKeyByWin.delete(e.owner.id);
    try {
      if (!e.owner.isDestroyed()) e.owner.contentView.removeChildView(e.view);
    } catch {
      // 宿主关闭过程可能已摘除视图；仍须单独释放 webContents。
    }
    if (!e.view.webContents.isDestroyed()) e.view.webContents.close();
  }

  close(id: string, owner?: BrowserWindow | null): void {
    const key = this.resolveKey(id, owner);
    if (key !== null) this.closeByKey(key);
  }

  /** v7 清除浏览数据（§2.4 ⋮ 菜单）：清独立干净 profile（persist:cairn-browser——所有 browser
   *  视图共此 partition）的存储与缓存；keepCookies=true 时保留 cookies（对齐「Keep cookies」的
   *  语义：清站点数据但保持登录态）。 */
  clearData(id: string, keepCookies: boolean, owner?: BrowserWindow | null): Promise<{ ok: boolean; error?: string }> {
    const key = this.resolveKey(id, owner);
    const e = key === null ? undefined : this.entries.get(key);
    if (e === undefined) return Promise.resolve({ ok: false, error: "本标签页还没有视图（先打开一个网页）" });
    const ses = e.view.webContents.session;
    // appcache/websql 已从 Electron 的 storages 枚举移除（本版类型面实证）：不列不存在的存储。
    const storages = ["filesystem", "indexdb", "localstorage", "shadercache", "serviceworkers", "cachestorage"] as const;
    return ses
      .clearStorageData({ storages: keepCookies ? [...storages] : [...storages, "cookies"] })
      .then(() => ses.clearCache())
      .then(() => ({ ok: true }))
      .catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  }

  /** v7 元素选择（§3.6 ⌘⇧S）：页面内注入取色脚本——移动高亮、点击返回选择器与片段、Esc 取消。
   *  珊瑚高亮 = 标注色（annotation，§5.1 蓝只归链接信息强调；page 之上需要与任意页面底色区分的
   *  独立色相，devtools 同式惯例）。脚本随 promise 回收（click/Esc 任一出口必清 DOM 与监听）。 */
  async pickElement(id: string, owner?: BrowserWindow | null): Promise<{ ok: boolean; selector?: string; snippet?: string; url?: string; error?: string }> {
    const key = this.resolveKey(id, owner);
    const e = key === null ? undefined : this.entries.get(key);
    if (e === undefined) return { ok: false, error: "本标签页还没有视图（先打开一个网页）" };
    try {
      const res = (await e.view.webContents.executeJavaScript(PICK_ELEMENT_SCRIPT, false)) as
        | { ok: boolean; selector?: string; snippet?: string; url?: string; error?: string };
      return res;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** v60 改前/改后对比：截当前可见视口，返回 PNG data URL。
   *  视图没开 / 已销毁 / 空图都显式失败——不返回空图冒充「截到了」。 */
  async capture(id: string, owner?: BrowserWindow | null): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
    const key = this.resolveKey(id, owner);
    const e = key === null ? undefined : this.entries.get(key);
    if (e === undefined || e.view.webContents.isDestroyed()) return { ok: false, error: "本标签页还没有视图（先打开一个网页）" };
    try {
      const image = await e.view.webContents.capturePage();
      if (image.isEmpty()) return { ok: false, error: "页面还没有可截取的内容" };
      // 放大的窗格在高分屏上能到几千像素宽：等比缩到 ≤1600px 再转 data URL，别把整张原图塞进 IPC 与渲染层状态。
      const width = image.getSize().width;
      return { ok: true, dataUrl: (width > 1600 ? image.resize({ width: 1600 }) : image).toDataURL() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  closeAll(): void {
    for (const key of [...this.entries.keys()]) this.closeByKey(key);
  }
}

/** 元素选择脚本（在页面主世界执行；返回 promise——click/Esc 任一出口必清 overlay 与监听）。
 *  选择器：id 优先 `#id`；否则 tag.class(:nth-of-type) 链至多 6 层（够唯一定位，不过度长）。
 *  自包含、零依赖（页面侧无任何框架前提）。 */
const PICK_ELEMENT_SCRIPT = `(() => new Promise((resolve) => {
  if (window.__cairnPickActive === true) { resolve({ ok: false, error: "选择器已在进行中" }); return; }
  window.__cairnPickActive = true;
  const overlay = document.createElement("div");
  const s = overlay.style;
  s.position = "fixed"; s.zIndex = "2147483647"; s.pointerEvents = "none";
  s.border = "2px solid #d97757"; s.background = "rgba(217,119,87,0.16)"; s.borderRadius = "2px";
  s.left = "0px"; s.top = "0px"; s.width = "0px"; s.height = "0px";
  const tip = document.createElement("div");
  const ts = tip.style;
  ts.position = "fixed"; ts.zIndex = "2147483647"; ts.pointerEvents = "none";
  ts.background = "rgba(20,20,19,0.9)"; ts.color = "#faf9f5";
  ts.font = "12px/1.4 -apple-system, system-ui, sans-serif";
  ts.padding = "2px 8px"; ts.borderRadius = "6px"; ts.maxWidth = "70vw";
  ts.overflow = "hidden"; ts.textOverflow = "ellipsis"; ts.whiteSpace = "nowrap";
  document.documentElement.appendChild(overlay);
  document.documentElement.appendChild(tip);
  let current = null;
  const selectorOf = (el) => {
    try {
      if (el.id) return "#" + CSS.escape(el.id);
      const parts = [];
      let node = el;
      for (let depth = 0; node && node.nodeType === 1 && depth < 6; depth++) {
        let part = node.tagName.toLowerCase();
        if (node.classList && node.classList.length > 0) {
          part += "." + node.classList[0].replace(/[^a-zA-Z0-9_-]/g, "-");
        }
        const parent = node.parentElement;
        if (parent) {
          const sibs = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
          if (sibs.length > 1) part += ":nth-of-type(" + (sibs.indexOf(node) + 1) + ")";
        }
        parts.unshift(part);
        node = parent;
      }
      return parts.join(" > ");
    } catch (e) { return el.tagName ? el.tagName.toLowerCase() : "unknown"; }
  };
  const highlight = (el) => {
    const r = el.getBoundingClientRect();
    s.left = r.left + "px"; s.top = r.top + "px"; s.width = r.width + "px"; s.height = r.height + "px";
    ts.textContent = selectorOf(el);
    ts.style.left = Math.max(4, r.left) + "px";
    ts.style.top = (r.top > 28 ? r.top - 24 : r.bottom + 6) + "px";
  };
  const onMove = (ev) => {
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (!el || el === overlay || el === tip || el === current) return;
    current = el;
    highlight(el);
  };
  const cleanup = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKey, true);
    overlay.remove(); tip.remove();
    delete window.__cairnPickActive;
  };
  const onClick = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const el = current || ev.target;
    const payload = {
      ok: true,
      selector: selectorOf(el),
      snippet: String(el.outerHTML || "").slice(0, 280),
      url: location.href,
    };
    cleanup();
    resolve(payload);
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault(); ev.stopPropagation();
      cleanup();
      resolve({ ok: false, error: "已取消（Esc）" });
    }
  };
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKey, true);
}))()`;
