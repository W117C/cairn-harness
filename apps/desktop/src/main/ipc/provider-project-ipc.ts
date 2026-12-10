import { dialog } from "electron";
import type { AddProjectInput, ProviderSaveRequest } from "../../../../../src/main/ipc-protocol";
import type { PreviewRuntime } from "../../../../../src/main/project-preview";
import type { ProjectRegistry } from "../../../../../src/main/project-registry";
import { diagnoseProjectDirectory, templateCatalog } from "../../../../../src/main/project-templates";
import { checkProviderConnection } from "../../../../../src/main/provider-connection";
import { commitProviderSetup, discoverForProviderSetup, type PrepareCustomProviderResult } from "../../../../../src/main/provider-setup";
import type { DiscoveryProtocol } from "../../../../../src/providers/discovery";
import { canonicalWorkspacePath, type KernelHost } from "../kernel-host";
import { relocateRegisteredProject } from "../project-presence";

interface ProviderProjectIpcDeps {
  projectRegistry: ProjectRegistry;
  host: Pick<KernelHost, "addWorkspace" | "removeWorkspace">;
  previewRuntime: PreviewRuntime;
  workspace: string;
  pickedDirs: Set<string>;
}

export async function savePreparedProvider(
  prepared: PrepareCustomProviderResult,
  providerId: string,
  request: ProviderSaveRequest,
) {
  if (!prepared.ok) {
    return { ok: false, error: prepared.error, ...(prepared.problems !== undefined ? { problems: [...prepared.problems] } : {}) };
  }
  // 先注册 provider 才能通过密钥校验，随后落盘，失败由核心事务回滚。
  const saved = await commitProviderSetup(prepared, providerId, typeof request.keyValue === "string" ? request.keyValue : undefined);
  if (!saved.ok) return { ok: false, error: saved.error };
  return {
    ok: true,
    path: prepared.path,
    providers: [...prepared.file.providers.map((p) => p.id)],
    installed: prepared.derived.length,
    warnings: [...prepared.warnings],
  };
}

export function createProviderProjectIpcHandlers({
  projectRegistry, host, previewRuntime, workspace, pickedDirs,
}: ProviderProjectIpcDeps) {
  return {
    relocateProject: (id: unknown, path: unknown) => relocateRegisteredProject(String(id), String(path), projectRegistry, host, workspace),
    // v11：最近打开标（打开会话/切项目时 renderer 调用；未知 id 拒绝上抛）。
    touchProject: (id: unknown) => projectRegistry.touch(String(id)),
    projectTemplates: () => Promise.resolve(templateCatalog()),
    previewStop: (projectPath: unknown) => previewRuntime.stop(String(projectPath)),
    previewStatus: (projectPath: unknown) => Promise.resolve(previewRuntime.status(String(projectPath))),
    // v12 导入诊断（ADR 0004 §4）：只读判定，不写盘、不登记——诊断只提示不阻断。
    projectDiagnose: (projectPath: unknown) => diagnoseProjectDirectory(String(projectPath)),
    // v6 连接自检：GET 模型清单（不产生 token 费用）。
    providerCheck: (provider: unknown) => checkProviderConnection({ provider: String(provider) }),
    addProject: (input: unknown) =>
      projectRegistry.add(input as AddProjectInput).then((record) => {
        host.addWorkspace(record.path);
        return record;
      }),
    // M4-5 缩面对称（addWorkspace 的逆操作）：removeProject 成功后同步 host.removeWorkspace(record.path)
    // ——被移除工作区退出扫描面（listSessions 不再出现该组）、归属表/漂移基线同步清理；该组有在跑
    // 会话 ⇒ host.removeWorkspace fail-visible throw（IPC reject 上抛 renderer，不静默缩面）。
    removeProject: async (id: unknown) => {
      // 先摘工作区（有在跑会话会 throw）再软删注册表：旧顺序先删注册表，throw 时项目已消失
      // 但扫描面还在——用户看到「移除失败」，实际上项目列表里已经没了。
      const record = await projectRegistry.get(id as string);
      host.removeWorkspace(record.path);
      return await projectRegistry.remove(id as string);
    },
    // M4-5：dialog 选目录（M3 deferred 收口，侧栏添加表单「浏览…」的后端）：非模态 showOpenDialog
    // 只选目录（openDirectory）；取消/关窗 ⇒ filePaths 空 ⇒ null——renderer 据此保留手输兜底。
    pickDirectory: async () => {
      const picked = await dialog.showOpenDialog({ properties: ["openDirectory"] });
      const dir = picked.filePaths[0];
      if (dir === undefined) return null;
      // 记下"用户真的用系统对话框选过这个目录"，供主入口的 gitClone 校验落点。
      try { pickedDirs.add(canonicalWorkspacePath(dir)); } catch { /* 不可解析：不记（那条路本来就拒） */ }
      return dir;
    },
    providerDiscover: (req: unknown) => {
      // wired 表的形参在运行时是 unknown（IPC 边界），这里按协议面收窄一次；非法值由核心层报错。
      const r = req as { baseURL: string; protocol?: DiscoveryProtocol; keyEnv: string; keyValue?: string; allowLocal?: boolean };
      return discoverForProviderSetup({
        baseURL: String(r.baseURL),
        protocol: r.protocol ?? "openai",
        keyEnv: String(r.keyEnv),
        ...(typeof r.keyValue === "string" && r.keyValue !== "" ? { keyValue: r.keyValue } : {}),
        ...(r.allowLocal === true ? { allowLocalEndpoint: true } : {}),
      });
    },
    // 创建目录成功后保留真实路径，即使登记失败，用户也能用「添加已有文件夹」恢复。
    registerCreatedProject: async (made: { name: string; path: string }, kind: "文件夹" | "项目") => {
      try {
        const record = await projectRegistry.add({ name: made.name, path: made.path });
        host.addWorkspace(record.path);
        return { ok: true as const, name: made.name, path: record.path };
      } catch (err) {
        return {
          ok: false as const,
          reason: "register-failed",
          message: `${kind}已建好：${made.path}，但登记失败（${err instanceof Error ? err.message : String(err)}）——可以用「添加已有文件夹」把它加进来`,
        };
      }
    },
  };
}
