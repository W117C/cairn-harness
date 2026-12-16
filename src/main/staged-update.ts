// 分阶段更新：先验 SHA-256 再进暂存区；迁移前把插件注册表与偏好/设置做原子快照。
// 任何一步失败（哈希不符、解包失败、迁移抛错）都自动回滚到快照，绝不留半迁移状态。
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";

const SHA256_HEX = /^[a-f0-9]{64}$/i;
const SNAPSHOT_SCHEMA_VERSION = 1 as const;

export type StagedUpdateErrorCode =
  | "sha256-invalid"
  | "archive-missing"
  | "sha256-mismatch"
  | "migration-failed"
  | "rollback-failed"
  | "snapshot-invalid";

export class StagedUpdateError extends Error {
  readonly code: StagedUpdateErrorCode;
  readonly rolledBack: boolean;

  constructor(
    code: StagedUpdateErrorCode,
    message: string,
    opts: { cause?: unknown; rolledBack?: boolean } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "StagedUpdateError";
    this.code = code;
    this.rolledBack = opts.rolledBack ?? false;
  }
}

export interface StateSnapshotFile {
  /** 原始状态文件的绝对路径。 */
  source: string;
  /** 快照目录内相对路径（备份文件）。 */
  backup: string;
  /** 快照时文件是否存在；不存在 ⇒ 回滚时删除迁移新建的文件。 */
  existed: boolean;
}

export interface StateSnapshotManifest {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  createdAt: string;
  files: StateSnapshotFile[];
}

export interface StageUpdateInput {
  archivePath: string;
  expectedSha256: string;
  stagingDir: string;
  snapshotDir: string;
  /** 迁移会触碰的状态文件（插件注册表 installed.json + 设置/偏好 JSON 等）。 */
  stateFiles: readonly string[];
  extract: (archivePath: string, stagingDir: string) => Promise<void> | void;
  migrate: (context: { stagingDir: string; snapshotDir: string }) => Promise<void> | void;
  now?: () => string;
}

export interface StageUpdateResult {
  status: "staged";
  stagingDir: string;
  snapshotDir: string;
  sha256: string;
  snapshot: StateSnapshotManifest;
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

/** 迁移前原子快照：先在临时目录写全量副本与清单，再一次性 rename 成目标目录。 */
export async function createStateSnapshot(input: {
  snapshotDir: string;
  stateFiles: readonly string[];
  now?: () => string;
}): Promise<StateSnapshotManifest> {
  const snapshotDir = input.snapshotDir;
  if (existsSync(snapshotDir)) {
    throw new StagedUpdateError("snapshot-invalid", `快照目录已存在：${snapshotDir}`);
  }
  const parent = dirname(snapshotDir);
  await mkdir(parent, { recursive: true });
  const temp = await mkdtemp(join(parent, ".cairn-update-snapshot-"));
  try {
    const filesDir = join(temp, "files");
    await mkdir(filesDir, { recursive: true });
    const seen = new Set<string>();
    const files: StateSnapshotFile[] = [];
    for (const source of input.stateFiles) {
      const resolved = source;
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      const existed = existsSync(resolved);
      const backup = `files/${String(files.length)}`;
      if (existed) await copyFile(resolved, join(temp, backup));
      files.push({ source: resolved, backup, existed });
    }
    const manifest: StateSnapshotManifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      createdAt: (input.now ?? (() => new Date().toISOString()))(),
      files,
    };
    await writeFile(join(temp, "snapshot.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
    await rename(temp, snapshotDir);
    return manifest;
  } catch (err) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

function parseSnapshotManifest(raw: unknown): StateSnapshotManifest {
  if (!isRecord(raw) || raw.schemaVersion !== SNAPSHOT_SCHEMA_VERSION || !Array.isArray(raw.files)) {
    throw new StagedUpdateError("snapshot-invalid", "迁移快照清单损坏");
  }
  const files: StateSnapshotFile[] = [];
  for (const item of raw.files) {
    if (!isRecord(item)
      || typeof item.source !== "string" || item.source === ""
      || typeof item.backup !== "string" || item.backup === ""
      || item.backup.includes("..")
      || typeof item.existed !== "boolean") {
      throw new StagedUpdateError("snapshot-invalid", "迁移快照条目损坏");
    }
    files.push({ source: item.source, backup: item.backup, existed: item.existed });
  }
  return { schemaVersion: SNAPSHOT_SCHEMA_VERSION, createdAt: String(raw.createdAt ?? ""), files };
}

export async function readStateSnapshot(snapshotDir: string): Promise<StateSnapshotManifest> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(snapshotDir, "snapshot.json"), "utf8")) as unknown;
  } catch {
    throw new StagedUpdateError("snapshot-invalid", `迁移快照不可读：${snapshotDir}`);
  }
  return parseSnapshotManifest(raw);
}

/** 把状态文件恢复到快照内容；快照时不存在的路径会被移除（含迁移新建的半成品）。 */
export async function rollbackStateSnapshot(snapshotDir: string): Promise<StateSnapshotManifest> {
  const manifest = await readStateSnapshot(snapshotDir);
  for (const file of manifest.files) {
    if (file.existed) {
      const bytes = await readFile(join(snapshotDir, file.backup));
      await writeFileAtomic(file.source, bytes);
    } else {
      await rm(file.source, { force: true });
    }
  }
  return manifest;
}

/** 校验哈希后在暂存区解包并迁移；任何失败都回滚状态快照并清理暂存目录。 */
export async function stageUpdate(input: StageUpdateInput): Promise<StageUpdateResult> {
  const expected = input.expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX.test(expected)) {
    throw new StagedUpdateError("sha256-invalid", "更新包 SHA-256 必须是 64 位十六进制");
  }
  if (!existsSync(input.archivePath)) {
    throw new StagedUpdateError("archive-missing", `更新包不存在：${input.archivePath}`);
  }
  const snapshot = await createStateSnapshot({
    snapshotDir: input.snapshotDir,
    stateFiles: input.stateFiles,
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  try {
    const actual = await sha256File(input.archivePath);
    if (actual !== expected) {
      throw new StagedUpdateError("sha256-mismatch", `更新包 SHA-256 不符：期望 ${expected}，实际 ${actual}`);
    }
    if (existsSync(input.stagingDir)) await rm(input.stagingDir, { recursive: true, force: true });
    await mkdir(input.stagingDir, { recursive: true });
    await input.extract(input.archivePath, input.stagingDir);
    await input.migrate({ stagingDir: input.stagingDir, snapshotDir: input.snapshotDir });
    return { status: "staged", stagingDir: input.stagingDir, snapshotDir: input.snapshotDir, sha256: expected, snapshot };
  } catch (err) {
    let rolledBack = false;
    let rollbackError: unknown;
    try {
      await rm(input.stagingDir, { recursive: true, force: true });
      await rollbackStateSnapshot(input.snapshotDir);
      rolledBack = true;
    } catch (rollbackErr) {
      rollbackError = rollbackErr;
    }
    const code = err instanceof StagedUpdateError ? err.code : "migration-failed";
    const message = err instanceof StagedUpdateError
      ? err.message
      : `更新迁移失败：${err instanceof Error ? err.message : String(err)}`;
    if (rollbackError !== undefined) {
      throw new StagedUpdateError(
        "rollback-failed",
        `${message}；回滚失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        { cause: rollbackError, rolledBack: false },
      );
    }
    throw new StagedUpdateError(code, `${message}（已自动回滚）`, { cause: err, rolledBack });
  }
}

