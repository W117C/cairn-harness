import { shell, type BrowserWindow } from "electron";
import type { ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { resolveEntry } from "../../../../../src/main/workspace-fs";
import type { BrowserHost } from "../browser-host";
import { saveTempFile } from "../temp-file";
import type { TerminalHost } from "../terminal-host";

interface NativeIpcDeps {
  resolveWorkspace: () => string;
  terminalHost: TerminalHost;
  browserHost: BrowserHost;
  spawnSpeech: (text: string) => ChildProcess;
}

export function createNativeIpcHandlers({
  resolveWorkspace, terminalHost, browserHost, spawnSpeech,
}: NativeIpcDeps) {
  // ---- v7 朗读宿主（§2.2 消息操作条 read aloud）----
  // macOS 系统 say：无 npm 依赖、无网络、进程随应用退出清理；重复调用先停上一条（一次只念一条）。
  let speakProc: { kill: () => void } | null = null;
  function stopSpeakingNow(): void {
    if (speakProc !== null) {
      try { speakProc.kill(); } catch { /* 已退出 */ }
      speakProc = null;
    }
  }

  return {
    // v7 路径动作（§2.3 右键菜单）：解析段（存在性 + 越界拒绝）在 workspace-fs（纯 Node 判卷面），
    // shell 调用留在壳。openPath 空串 = 成功（Electron 口径）。
    workspacePathAction: async (relPath: unknown, action: unknown) => {
      const ws = resolveWorkspace();
      const resolved = await resolveEntry(ws, String(relPath ?? ""));
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const act = String(action);
      if (act === "abs") return { ok: true, path: resolved.abs };
      if (act === "reveal") {
        shell.showItemInFolder(resolved.abs);
        return { ok: true, path: resolved.abs };
      }
      if (act === "open") {
        const err = await shell.openPath(resolved.abs);
        return err === "" ? { ok: true, path: resolved.abs } : { ok: false, error: err };
      }
      return { ok: false, error: `未知路径动作：${act}` };
    },
    // v7 朗读（macOS say；非 darwin fail-visible 不装样子）。上限 8000 字符防超长正文卡进程。
    speakText: (text: unknown) => {
      const t = String(text ?? "").trim();
      if (t === "") return Promise.resolve({ ok: false, error: "没有可朗读的文本" });
      if (process.platform !== "darwin") return Promise.resolve({ ok: false, error: "朗读目前仅支持 macOS（系统 say）" });
      stopSpeakingNow();
      const proc = spawnSpeech(t);
      speakProc = proc;
      proc.on("exit", () => { if (speakProc === proc) speakProc = null; });
      proc.on("error", (err) => {
        if (speakProc === proc) speakProc = null;
        console.error("[speak] say 启动失败:", err.message);
      });
      return Promise.resolve({ ok: true });
    },
    stopSpeaking: () => {
      stopSpeakingNow();
      return Promise.resolve({ ok: true });
    },
    // v5 terminal 窗格（PTY 宿主见 terminal-host.ts）。
    // 与 diff/文件窗格/回滚同一条工作区解析：只使用当前调用窗口的上下文。
    terminalStart: (owner: unknown) => terminalHost.start(resolveWorkspace(), process.env, owner as BrowserWindow),
    terminalWrite: (id: unknown, data: unknown) => Promise.resolve(terminalHost.write(id as string, data as string)),
    terminalResize: (id: unknown, cols: unknown, rows: unknown) => Promise.resolve(terminalHost.resize(id as string, cols as number, rows as number)),
    terminalKill: (id: unknown) => { terminalHost.kill(id as string); return Promise.resolve(); },
    // v5 browser 窗格（WebContentsView 宿主见 browser-host.ts）。
    // owner 由入口从可信 IPC sender 解析。
    browserOpen: (id: unknown, url: unknown, owner: unknown) => Promise.resolve(browserHost.open(id as string, url as string, owner as BrowserWindow | null)),
    browserBounds: (id: unknown, rect: unknown, owner: unknown) => { browserHost.setBounds(id as string, rect as { x: number; y: number; width: number; height: number }, owner as BrowserWindow | null); return Promise.resolve(); },
    browserNav: (id: unknown, action: unknown, owner: unknown) => { browserHost.navigate(id as string, action as "back" | "forward" | "reload", owner as BrowserWindow | null); return Promise.resolve(); },
    browserClose: (id: unknown, owner: unknown) => { browserHost.close(id as string, owner as BrowserWindow | null); return Promise.resolve(); },
    // v7：清除浏览数据（keepCookies 语义对齐「Keep cookies」）+ 元素选择（§3.6 ⌘⇧S）。
    browserClearData: (id: unknown, opts: unknown, owner: unknown) => browserHost.clearData(String(id), (opts as { keepCookies?: boolean } | undefined)?.keepCookies === true, owner as BrowserWindow | null),
    browserSetAllowedHosts: (hosts: unknown) => {
      browserHost.setAllowedHosts(Array.isArray(hosts) ? (hosts as unknown[]).filter((h): h is string => typeof h === "string") : []);
      return Promise.resolve({ ok: true });
    },
    browserPickElement: (id: unknown, owner: unknown) => browserHost.pickElement(String(id), owner as BrowserWindow | null),
    // ⌘V 粘贴落临时文件（字节帽 20MB 在核心模块内判；校验先于 electron 动态导入）。
    saveTempFile: (req: unknown) => {
      const r = req as { name?: string; bytes?: unknown };
      return saveTempFile(String(r.name ?? ""), r.bytes);
    },
    // Finder 显示前核对绝对路径与文件是否存在。
    revealInFinder: async (path: unknown) => {
      const p = String(path ?? "");
      if (!isAbsolute(p)) return { ok: false, error: "不是绝对路径" };
      const st = await stat(p).catch(() => null);
      if (st === null) return { ok: false, error: "路径不存在" };
      shell.showItemInFolder(p);
      return { ok: true };
    },
    stopSpeakingNow,
  };
}
