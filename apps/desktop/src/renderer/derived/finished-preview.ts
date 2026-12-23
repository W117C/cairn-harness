// 一轮结束后要不要自动预览：只有诊断为可预览时才打开成品。
// 空作品、还没做出入口页：不预览，也不把失败条弹出来。

export interface PreviewDiagnosis {
  verdict: "supported" | "needs-info" | "unsupported";
}

export type FinishedPreviewDecision = "preview" | "skip";

export function finishedPreviewDecision(diagnosis: PreviewDiagnosis | null): FinishedPreviewDecision {
  return diagnosis !== null && diagnosis.verdict === "supported" ? "preview" : "skip";
}

/** 没有网页可看时的完成说明。 */
export function noVisualSummary(fileCount: number, assistantTail: string): string {
  const said = assistantTail.trim();
  if (said !== "") return said.length > 180 ? `${said.slice(0, 180)}…` : said;
  if (fileCount > 0) return `这一轮改了 ${String(fileCount)} 个文件。可以继续修改，或把作品拿走。`;
  return "这一轮没有做出可预览的页面。可以继续说明你想要什么，或把当前作品拿走。";
}
