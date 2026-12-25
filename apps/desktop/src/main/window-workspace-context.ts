import { AsyncLocalStorage } from "node:async_hooks";

interface Entry { workspace: string | null; tempWorkspace: string | null; version: number; alive: boolean }
interface Invocation<Owner> { runOwner: Owner | null; entry: Entry; workspace: string | null }

/** Trusted IPC sender owns the selection; each invocation reads a stable snapshot. */
export class WindowWorkspaceContext<Owner extends object = object> {
  private readonly windows = new WeakMap<Owner, Entry>();
  private readonly invocation = new AsyncLocalStorage<Invocation<Owner>>();

  constructor(private readonly validate: (path: string) => Promise<string | null>) {}

  run<T>(owner: Owner, callback: () => T, agentRun = false): T {
    let entry = this.windows.get(owner);
    if (entry === undefined) {
      entry = { workspace: null, tempWorkspace: null, version: 0, alive: true };
      this.windows.set(owner, entry);
    }
    return this.invocation.run({ runOwner: agentRun ? owner : null, entry, workspace: entry.workspace }, callback);
  }

  current(): string | null {
    const call = this.invocation.getStore();
    return call?.entry.alive ? call.workspace : null;
  }

  /** Explicit workspace, or a temp workspace already allocated for this window. Never creates one. */
  peek(): string | null {
    const explicit = this.current();
    if (explicit !== null) return explicit;
    const call = this.invocation.getStore();
    if (call !== undefined && call.entry.alive) return call.entry.tempWorkspace;
    return null;
  }

  /** Only a direct agent run grants a browser owner. Other IPC and timer jobs carry none. */
  currentRunOwner(): Owner | null {
    const call = this.invocation.getStore();
    return call?.entry.alive ? call.runOwner : null;
  }

  require(): string {
    const workspace = this.current();
    if (workspace === null) throw new Error("工作区未知——先在当前窗口打开一个项目");
    return workspace;
  }

  /** Resolve the window's explicit workspace, or lazily allocate & cache an isolated temp workspace. */
  resolveOrTemp(createTemp: () => string): string {
    const explicit = this.current();
    if (explicit !== null) return explicit;
    const call = this.invocation.getStore();
    if (call !== undefined && call.entry.alive) {
      if (call.entry.tempWorkspace === null) {
        call.entry.tempWorkspace = createTemp();
      }
      return call.entry.tempWorkspace;
    }
    return createTemp();
  }

  async select(path: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const call = this.invocation.getStore();
    if (call === undefined || !call.entry.alive) return { ok: false, error: "调用窗口已关闭" };
    const entry = call.entry;
    const version = ++entry.version;
    if (path === "") {
      call.workspace = null;
      entry.workspace = null;
      entry.tempWorkspace = null;
      return { ok: true };
    }
    const canonical = await this.validate(path);
    if (!entry.alive || entry.version !== version) return { ok: false, error: "工作区选择已过期" };
    if (canonical === null) return { ok: false, error: `未注册的工作区，已拒绝：${path}` };
    entry.workspace = canonical;
    call.workspace = canonical;
    return { ok: true };
  }

  inherit(owner: Owner): void {
    const call = this.invocation.getStore();
    this.windows.set(owner, {
      workspace: this.current(),
      tempWorkspace: call?.entry.alive ? call.entry.tempWorkspace : null,
      version: 0,
      alive: true,
    });
  }

  forget(owner: Owner): void {
    const entry = this.windows.get(owner);
    if (entry !== undefined) {
      entry.alive = false;
      entry.tempWorkspace = null;
      entry.version++;
    }
    this.windows.delete(owner);
  }
}
