import { AsyncLocalStorage } from "node:async_hooks";

interface Entry { workspace: string | null; tempWorkspace: string | null; version: number; alive: boolean }
interface Invocation<Owner> { owner: Owner; runOwner: Owner | null; entry: Entry; workspace: string | null }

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
    return this.invocation.run({ owner, runOwner: agentRun ? owner : null, entry, workspace: entry.workspace }, callback);
  }

  current(): string | null {
    const call = this.invocation.getStore();
    return call?.entry.alive ? call.workspace : null;
  }

  /** 窗口此刻的选择。调用快照在 await 期间不会跟着变，改名后要不要改选看这个。 */
  live(): string | null {
    const call = this.invocation.getStore();
    return call?.entry.alive ? call.entry.workspace : null;
  }

  /** 已为本窗口建过、但尚未写成显式选择的默认作品；只读，不新建。 */
  peekTemp(): string | null {
    const call = this.invocation.getStore();
    return call?.entry.alive ? call.entry.tempWorkspace : null;
  }

  /** 当前 IPC 所属窗口。占用默认作品时要记到这个窗口上。 */
  currentOwner(): Owner | null {
    return this.invocation.getStore()?.owner ?? null;
  }

  /** 改名后，指定窗口的默认作品缓存跟着走。弹出窗格不在调用栈里，也要改。 */
  replaceTempOf(owner: Owner, from: string, to: string): void {
    const entry = this.windows.get(owner);
    if (entry?.alive && entry.tempWorkspace === from) entry.tempWorkspace = to;
  }

  /** 空的默认作品改名后，窗口缓存跟着新路径走。 */
  replaceTemp(path: string): void {
    const call = this.invocation.getStore();
    if (call?.entry.alive) call.entry.tempWorkspace = path;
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
    const entry = this.invocation.getStore()?.entry;
    if (entry === undefined || !entry.alive) return { ok: false, error: "调用窗口已关闭" };
    const version = ++entry.version;
    if (path === "") { entry.workspace = null; return { ok: true }; }
    const canonical = await this.validate(path);
    if (!entry.alive || entry.version !== version) return { ok: false, error: "工作区选择已过期" };
    if (canonical === null) return { ok: false, error: `未注册的工作区，已拒绝：${path}` };
    entry.workspace = canonical;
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
