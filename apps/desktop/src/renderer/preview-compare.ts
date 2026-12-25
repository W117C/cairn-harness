// 「点哪里改哪里」预览流程的纯判据（无 React、无 DOM、无 IO）。
// 住渲染层根而不是 derived/：derived 只许吃白名单纯模块，这里只吃 URL 字符串。

/** 活动标签是不是当前预览服务的页面（同 origin —— 预览服务固定在本机回环的随机端口，
 *  不会与别的站混）。缺 URL / 非法 URL 一律 false（不猜）。 */
export function isPreviewTabUrl(previewUrl: string | undefined, tabUrl: string | undefined): boolean {
  if (previewUrl === undefined || previewUrl === "" || tabUrl === undefined || tabUrl === "") return false;
  try {
    return new URL(previewUrl).origin === new URL(tabUrl).origin;
  } catch {
    return false;
  }
}

/** 预览快照是否属于这个工作区：工作区目录本身，或工作区里的单个 HTML 文件（产物直开预览）。
 *  工作区未知（null）不拦（home 等场景维持旧行为）。前缀带分隔符，避免 /a/b 误认 /a/bc 的文件。 */
export function previewInWorkspace(projectPath: string, workspace: string | null): boolean {
  if (workspace === null) return true;
  return projectPath === workspace || projectPath.startsWith(workspace + "/");
}

/** 一轮 run 刚结束（在跑 → 收束）且活动标签正看着预览页 ⇒ 自动刷新预览，
 *  让「改完」立刻出现在对话旁。没在跑、不是预览页、没有预览 URL 都 false（不误刷用户其它网页）。 */
export function shouldReloadPreviewAfterRun(
  wasRunning: boolean,
  running: boolean,
  previewUrl: string | undefined,
  tabUrl: string | undefined,
): boolean {
  return wasRunning && !running && isPreviewTabUrl(previewUrl, tabUrl);
}
