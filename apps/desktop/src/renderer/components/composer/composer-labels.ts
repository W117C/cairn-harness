// 第 1312 页：底行两处纯派生（环境行标签 / 思考档可用性）从 Composer 拆出。
// 都是纯函数：入参进、字符串/布尔出；不读时钟、不碰状态、不写 IO（Composer 只接线）。
import type { ProjectRecord, ProviderInfo } from "../../../../../../src/main/ipc-protocol";

/** 当前模型支持思考档吗（按 provider 模型清单的 capability 判）。 */
export function thinkingSupportedFor(
  providerInfo: ProviderInfo | null,
  pickerValue: string | null,
): boolean {
  const spec = providerInfo?.models.find((m) => m.id === pickerValue);
  return spec?.capability.thinking.supported === true;
}

/** 环境行标签：当前路径在项目清单里用项目名，否则取路径尾段；本机态走词表。 */
export function environmentLabel(
  activeEnvironmentPath: string | null | undefined,
  projects: readonly ProjectRecord[] | undefined,
  copy: { thisComputer: string; environmentLabel: string },
): string {
  if (activeEnvironmentPath == null) return copy.thisComputer;
  return projects?.find((project) => project.path === activeEnvironmentPath)?.name
    ?? (activeEnvironmentPath.split("/").filter(Boolean).pop() ?? copy.environmentLabel);
}

/** 斜杠命令异色（2026-11-05 业主裁）：输入以 /cmd 开头时拆出命令 token 与正文。
 *  镜像层把 token 上品牌色、正文保持常规色（同格同字距，选区/组字照常）。 */
export function slashCommandOf(text: string): { token: string; rest: string } | null {
  const match = text.match(/^\/([a-zA-Z][\w:-]*)/);
  if (match === null) return null;
  return { token: match[0], rest: text.slice(match[0].length) };
}
