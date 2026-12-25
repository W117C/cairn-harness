// 中段省略的标签工具（2026-12-22 参考版式）：`cairn...arness` / `worktre...kernel-opt`。
//
// 为什么不用 CSS 的 text-overflow: ellipsis：那条只有尾部省略，参照图要头尾都在
// （`cairn-harness` 去尾就认不出是哪个项目、`worktree-kernel-opt` 去尾就认不出是哪条分支）。
// 纯函数（I3）：只算字符串，不读时钟、不做 IO。

/** 中段省略：超过 max 就保头尾、中间换三个点，总长恰好 max（不足原样返回）。 */
export function middleTruncate(text: string, max = 20): string {
  if (max <= 3) return text.slice(0, Math.max(0, max));
  if (text.length <= max) return text;
  const budget = max - 3;
  const head = Math.ceil(budget * 0.54);
  const tail = budget - head;
  return `${text.slice(0, head)}...${tail > 0 ? text.slice(text.length - tail) : ""}`;
}

/** 工作区的父目录名（参照图项目行右侧的弱化元信息）：根目录 / 空路径 ⇒ 空串（不硬造）。 */
export function parentPathLabel(workspacePath: string | null | undefined, max = 24): string {
  if (workspacePath === null || workspacePath === undefined) return "";
  const trimmed = workspacePath.replace(/\/+$/, "");
  const at = trimmed.lastIndexOf("/");
  if (at <= 0) return "";
  const parent = trimmed.slice(0, at);
  const name = parent.slice(parent.lastIndexOf("/") + 1);
  return middleTruncate(name, max);
}
