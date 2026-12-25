/** Bot/Team 句柄：ASCII 旧规则保留，中文等字母数字名也能直接当 @句柄。 */
export const BOT_HANDLE_MAX = 160;

const BOT_HANDLE_RE = /^[\p{L}\p{N}][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*$/u;

export function isBotHandle(value: string): boolean {
  return value.length > 0 && value.length <= BOT_HANDLE_MAX && BOT_HANDLE_RE.test(value);
}

/** 从显示名生成句柄。英文名仍收成 `Lead-Coder`；中文名保留原文，不再掉成随机 id。 */
export function botHandleFromName(name: string, fallback: string): string {
  const trimmed = name.trim();
  const ascii = trimmed.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "");
  if (ascii.length > 0 && /^[A-Za-z0-9]/.test(ascii)) return ascii.slice(0, 40);
  const uni = trimmed.replace(/[^\p{L}\p{N}._-]+/gu, "").replace(/^[._-]+|[._-]+$/g, "");
  const clipped = uni.slice(0, 40);
  if (clipped.length > 0 && isBotHandle(clipped)) return clipped;
  return fallback;
}
