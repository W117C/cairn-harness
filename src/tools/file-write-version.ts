import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { assertContainedPathIdentity, assertRealContainment, assertWritablePath,
  captureContainedPath, openContainedFile, ToolError, type ToolContext } from "./base";
import { withFileWriteLocks } from "./file-write-lock";
import { snapshotBeforeOverwrite } from "./snapshot";

type WriteContext = Pick<ToolContext, "workspace" | "signal">;

export interface FileWriteVersion {
  dev: number;
  ino: number;
  mode: number;
  mtimeMs: number;
  digest: string;
}

export function fileWriteVersion(stat: Stats, data: string | Buffer): FileWriteVersion {
  return versionOf(stat, createHash("sha256").update(data).digest("hex"));
}

function versionOf(stat: Stats, digest: string): FileWriteVersion {
  return { dev: stat.dev, ino: stat.ino, mode: stat.mode, mtimeMs: stat.mtimeMs, digest };
}

export class FileWriteConflict extends ToolError {
  constructor(path: string) {
    super(`文件在编辑期间已变化，请重新读取后再试：${path}`);
  }
}

export async function readFileWriteBaseline(
  ctx: WriteContext, path: string, label: string, retainBytes: number,
): Promise<{ version: FileWriteVersion | null; bytes: Buffer | null }> {
  ctx.signal?.throwIfAborted();
  let opened;
  try {
    opened = await openContainedFile(ctx.workspace, path, label);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: null, bytes: null };
    throw error;
  }
  const { fh, stat } = opened;
  try {
    if (!stat.isFile()) throw new ToolError(`${label}: 目标不是普通文件：${path}`);
    const hash = createHash("sha256");
    let bytes: Buffer | null = null;
    if (stat.size <= retainBytes) {
      bytes = await fh.readFile();
      hash.update(bytes);
    } else {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, stat.size));
      for (let offset = 0; offset < stat.size;) {
        ctx.signal?.throwIfAborted();
        const { bytesRead } = await fh.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
        if (bytesRead === 0) throw new FileWriteConflict(path);
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
    }
    const after = await fh.stat();
    if (after.size !== stat.size || after.ctimeMs !== stat.ctimeMs || after.mtimeMs !== stat.mtimeMs || after.mode !== stat.mode) {
      throw new FileWriteConflict(path);
    }
    ctx.signal?.throwIfAborted();
    return { version: versionOf(stat, hash.digest("hex")), bytes };
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** The caller holds the file lock. Also detect saves by tools outside Cairn. */
export async function assertFileWriteVersion(
  ctx: WriteContext, requested: string, target: string, label: string, expected: FileWriteVersion | null,
): Promise<void> {
  const currentTarget = await assertRealContainment(ctx.workspace, requested, label);
  if (currentTarget !== target) throw new FileWriteConflict(requested);
  const { version: actual } = await readFileWriteBaseline(ctx, target, label, 0);
  const same = expected === null ? actual === null :
    actual !== null && actual.dev === expected.dev && actual.ino === expected.ino &&
    actual.mode === expected.mode && actual.mtimeMs === expected.mtimeMs && actual.digest === expected.digest;
  if (!same) throw new FileWriteConflict(requested);
}

export async function writeFileWithBaseline(
  ctx: ToolContext,
  path: { requested: string; target: string; rel: string },
  content: string,
  baseline: FileWriteVersion | null,
  label: string,
): Promise<string | null> {
  const { requested, target, rel } = path;
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const identity = await captureContainedPath(ctx.workspace, parent, label);
  const guard = async (): Promise<void> => {
    await assertContainedPathIdentity(ctx.workspace, parent, label, identity);
    await assertWritablePath(ctx.workspace, target, label);
  };
  const beforePublish = () => assertFileWriteVersion(ctx, requested, target, label, baseline);
  return withFileWriteLocks([target], ctx.signal, async () => {
    await guard();
    await beforePublish();
    const snapshot = baseline === null || ctx.snapshot === false ? null
      : await snapshotBeforeOverwrite(ctx.workspace, target, rel, ctx.callId);
    try {
      await writeFileAtomic(target, content, {
        ...(baseline === null ? { createOnly: true } : { mode: baseline.mode & 0o777 }),
        guard, beforePublish, parentExists: true,
      });
    } catch (error) {
      if (baseline === null && (error as NodeJS.ErrnoException).code === "EEXIST") throw new FileWriteConflict(rel);
      throw error;
    }
    return snapshot;
  });
}
