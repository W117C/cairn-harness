/**
 * 有界读取一份 UTF-8 文本：尺寸判定与内容都来自**同一次 open 的 FileHandle**。
 *
 * `stat(path)` 后再 `readFile(path)` 的中间是一个换文件窗口：路径可以被换成更大的文件，
 * 于是「按 stat 大小放行」与「实际读到的字节」分属两个对象。这里只按路径打开一次；
 * 之后的 `fstat`、读、关闭全部走句柄，路径即使被替换也读不到新 inode。
 *
 * `tail: true` 时只取打开瞬间的末尾 `maxBytes` 字节（诊断日志那一支）；
 * 其余调用方要求整份文件，超过上限直接返回 `too-large`，不分配大缓冲。
 */
import { open, type FileHandle } from "node:fs/promises";
import { utf8PrefixEnd } from "../tools/output-ring.js";

export interface BoundedTextReadOptions {
  /** 只读文件末尾（用于追加写的日志）；整份读取时缺省为 false。 */
  tail?: boolean;
}

export type BoundedTextRead =
  | { ok: true; text: string; truncated: boolean }
  | { ok: false; reason: "missing" | "not-file" | "too-large" | "read-failed"; message: string };

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** 尾部字节窗可能从多字节字符的延续字节开始；丢掉它们，别把 U+FFFD 当正文。 */
function utf8TailStart(bytes: Buffer): number {
  let start = 0;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return start;
}

/** 解码后的文本若因坏字节膨胀超过帽，只保留末尾完整码位（日志尾部那一支的语义）。 */
function tailWithinBytes(text: string, maxBytes: number): string {
  const chars = Array.from(text);
  let used = 0;
  let start = chars.length;
  while (start > 0) {
    const size = Buffer.byteLength(chars[start - 1]!, "utf8");
    if (used + size > maxBytes) break;
    used += size;
    start -= 1;
  }
  return chars.slice(start).join("");
}

async function readFromHandle(
  handle: FileHandle,
  maxBytes: number,
  opts: BoundedTextReadOptions,
): Promise<BoundedTextRead> {
  const info = await handle.stat();
  if (!info.isFile()) return { ok: false, reason: "not-file", message: "选择的不是文件" };
  if (!opts.tail && info.size > maxBytes) {
    return { ok: false, reason: "too-large", message: `文件超过 ${String(maxBytes)} 字节上限（fstat=${String(info.size)}）` };
  }
  let truncated = opts.tail === true && info.size > maxBytes;
  const length = Math.min(info.size, maxBytes);
  const position = truncated ? info.size - maxBytes : 0;
  // 分配量只由 fstat 与上限决定；读取循环最多填满这块缓冲，同 inode 的后续追加也进不来。
  const buffer = Buffer.alloc(length);
  let used = 0;
  while (used < length) {
    const { bytesRead } = await handle.read(buffer, used, length - used, position + used);
    if (bytesRead === 0) break; // 文件在 fstat 之后缩短了：交出实际读到的前缀，不补零。
    used += bytesRead;
  }
  if (used < length) truncated = true;
  const raw = buffer.subarray(0, used);
  const start = truncated ? utf8TailStart(raw) : 0;
  if (start > 0) truncated = true;
  const window = raw.subarray(start);
  const complete = utf8PrefixEnd(window);
  if (complete < window.length) truncated = true;
  let text = window.subarray(0, complete).toString("utf8");
  // 坏字节解码成 U+FFFD 时会由 1 字节膨胀到 3 字节，所以帽还要在**交付的字符串**上成立。
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    if (!opts.tail) return { ok: false, reason: "read-failed", message: "解码后的文本超过字节上限" };
    text = tailWithinBytes(text, maxBytes);
    truncated = true;
  }
  return { ok: true, text, truncated };
}

/** 按路径只打开一次；之后的 fstat / read / close 都在同一个句柄上。 */
export async function readBoundedUtf8(
  file: string,
  maxBytes: number,
  opts: BoundedTextReadOptions = {},
): Promise<BoundedTextRead> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError(`maxBytes 必须是非负安全整数：${String(maxBytes)}`);
  }
  let handle: FileHandle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: false, reason: "missing", message: `文件不存在：${errorText(error)}` };
    }
    return { ok: false, reason: "read-failed", message: `读取失败：${errorText(error)}` };
  }
  try {
    return await readFromHandle(handle, maxBytes, opts);
  } catch (error) {
    return { ok: false, reason: "read-failed", message: `读取失败：${errorText(error)}` };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
