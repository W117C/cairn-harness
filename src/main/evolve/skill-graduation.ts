import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectMemoryDir, readTopicBody } from "../../agent/memory/store";
import { fmString, parseFrontmatter } from "../../agent/plugins/frontmatter";
import type { LooseSkill } from "../../agent/plugins/types";
import { writeFileAtomic } from "../../atomic-write";
import { isRecord } from "../../is-record";
import {
  graduationCandidates,
  WORKFLOW_GRADUATE_MIN_HITS,
  type WorkflowGraduation,
} from "../evolution/workflow-graduate";
import { loadPlaybook } from "./playbook-store";
import { seedSkillCandidates, type SeedSkillResult } from "./skill-synthesis";

const INDEX_VERSION = 1 as const;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[A-Za-z0-9.-]+)?$/;
const SAFE_SKILL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type SkillGraduationSource = "skill-synthesis" | "workflow-graduate" | "manual";

export interface GraduatedSkillVersion {
  version: string;
  skillMdPath: string;
  graduatedAt: string;
  source: SkillGraduationSource;
  evidenceIds: string[];
  digest: string;
}

export interface GraduatedSkillRecord {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  activeVersion: string | null;
  previousVersion: string | null;
  versions: Record<string, GraduatedSkillVersion>;
  latestVersion: string;
  createdAt: string;
  updatedAt: string;
}

interface SkillGraduationIndex {
  version: typeof INDEX_VERSION;
  skills: Record<string, GraduatedSkillRecord>;
}

export class SkillGraduationCorruptError extends Error {
  constructor(filePath: string, reason: string) {
    super(`Skill graduation 索引损坏，已拒绝覆盖: ${filePath} (${reason})`);
    this.name = "SkillGraduationCorruptError";
  }
}

export interface GraduatedSkillsLoadResult {
  skills: LooseSkill[];
  warnings: string[];
}

/**
 * 把已启用且 activeVersion 已指向某个版本的用户毕业技能物化为受信散装技能。
 * 只读 index.json 的 enabled + activeVersion；disabled 与未激活版本永远不可见。
 * 索引损坏直接抛错（由调用方隔离为警告）；单个路径缺失/越界/软链只跳过自身并记警告。
 */
export async function loadEnabledGraduatedSkills(skillsRoot: string): Promise<GraduatedSkillsLoadResult> {
  const store = new SkillGraduationStore(skillsRoot);
  const records = await store.listEnabledSkills();
  const skills: LooseSkill[] = [];
  const warnings: string[] = [];
  let realRoot: string | null = null;
  for (const record of records) {
    const activeVersion = record.activeVersion;
    if (activeVersion === null) continue;
    const versionEntry = record.versions[activeVersion];
    if (versionEntry === undefined) {
      warnings.push(`毕业技能 ${record.id} 的 activeVersion ${activeVersion} 不在 versions 内`);
      continue;
    }
    let canonical: string;
    try {
      canonical = store.skillMdPathFor(record.id, activeVersion);
    } catch (error) {
      warnings.push(`毕业技能 ${record.id} 路径非法：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (resolve(versionEntry.skillMdPath) !== resolve(canonical)) {
      warnings.push(`毕业技能 ${record.id} 的 skillMdPath 与 activeVersion 路径不一致，已跳过`);
      continue;
    }
    if (realRoot === null) realRoot = await realpath(skillsRoot);
    let realPath: string;
    try {
      realPath = await realpath(canonical);
    } catch {
      warnings.push(`毕业技能 ${record.id} 的活动版本文件不存在或不可读：${canonical}`);
      continue;
    }
    const expectedReal = join(realRoot, relative(resolve(skillsRoot), resolve(canonical)));
    if (realPath !== expectedReal) {
      warnings.push(`毕业技能 ${record.id} 的活动版本路径指向根目录之外或经软链跳转，已跳过`);
      continue;
    }
    let text: string;
    try {
      text = await readFile(canonical, "utf8");
    } catch (error) {
      warnings.push(`毕业技能 ${record.id} 的活动版本文件读取失败：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const parsed = parseFrontmatter(text);
    skills.push({
      name: record.id,
      root: dirname(canonical),
      entry: {
        plugin: null,
        name: record.id,
        description: record.description || fmString(parsed.frontmatter, "description") || "",
        path: canonical,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
      },
      trust: "trusted",
      scope: "user",
    });
  }
  return { skills, warnings };
}

export interface GraduateSkillInput {
  id: string;
  name?: string;
  description?: string;
  version?: string;
  body: string;
  source?: SkillGraduationSource;
  evidenceIds?: readonly string[];
  allowedTools?: readonly string[];
}

export interface GraduateFromWorkspaceOptions {
  minEpisodes?: number;
  maxSteps?: number;
  minHits?: number;
  now?: number;
  seedPlaybook?: boolean;
}

export interface GraduateFromWorkspaceResult {
  graduated: GraduatedSkillRecord[];
  skipped: string[];
  seeded: SeedSkillResult | null;
  workflows: WorkflowGraduation[];
}

export function defaultGraduatedSkillsRoot(appDataDir?: string): string {
  const base = appDataDir ?? process.env.DSH_APPDATA ?? join(homedir(), ".config", "cairn");
  return join(resolve(base), "skills");
}

function normalizeSemver(raw: string): string {
  const trimmed = raw.trim().replace(/^[vV]/, "");
  if (!SEMVER_RE.test(trimmed)) {
    throw new Error(`Skill 版本必须是 semver (如 1.0.0 或 v1.0.0)，收到: ${JSON.stringify(raw)}`);
  }
  return trimmed;
}

function bumpMinorSemver(current: string): string {
  const match = current.match(SEMVER_RE);
  if (!match) return "1.0.0";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return `${String(major)}.${String(minor + 1)}.0`;
}

function assertSkillId(id: string): string {
  if (typeof id !== "string" || !SAFE_SKILL_ID_RE.test(id) || id.includes("..")) {
    throw new Error(`Skill id 非法: ${JSON.stringify(id)}`);
  }
  return id;
}

function sanitizeHeaderScalar(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function contentDigest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
}

function renderSkillMarkdown(input: {
  name: string;
  description: string;
  version: string;
  source: SkillGraduationSource;
  evidenceIds: readonly string[];
  allowedTools?: readonly string[];
  body: string;
}): string {
  const lines = [
    "---",
    `name: ${sanitizeHeaderScalar(input.name)}`,
    `description: ${sanitizeHeaderScalar(input.description)}`,
    `version: ${input.version}`,
    `source: ${input.source}`,
  ];
  if (input.allowedTools && input.allowedTools.length > 0) {
    lines.push(`allowed-tools: ${input.allowedTools.map(sanitizeHeaderScalar).join(", ")}`);
  }
  if (input.evidenceIds.length > 0) {
    lines.push(`evidence: [${input.evidenceIds.map(sanitizeHeaderScalar).join(", ")}]`);
  }
  lines.push("---", input.body.trimEnd(), "");
  return lines.join("\n");
}

function cloneSkillRecord(record: GraduatedSkillRecord): GraduatedSkillRecord {
  const versions: Record<string, GraduatedSkillVersion> = {};
  for (const [k, v] of Object.entries(record.versions)) {
    versions[k] = { ...v, evidenceIds: [...v.evidenceIds] };
  }
  return {
    ...record,
    versions,
  };
}

function validateVersionEntry(raw: unknown, key: string): GraduatedSkillVersion {
  if (!isRecord(raw)) throw new Error(`version ${key} 不是对象`);
  if (typeof raw.version !== "string" || raw.version !== key) {
    throw new Error(`version ${key}.version 不一致`);
  }
  if (typeof raw.skillMdPath !== "string" || raw.skillMdPath.length === 0) {
    throw new Error(`version ${key}.skillMdPath 非法`);
  }
  if (typeof raw.graduatedAt !== "string" || raw.graduatedAt.length === 0) {
    throw new Error(`version ${key}.graduatedAt 非法`);
  }
  if (raw.source !== "skill-synthesis" && raw.source !== "workflow-graduate" && raw.source !== "manual") {
    throw new Error(`version ${key}.source 非法`);
  }
  if (!Array.isArray(raw.evidenceIds) || !raw.evidenceIds.every((x) => typeof x === "string")) {
    throw new Error(`version ${key}.evidenceIds 非法`);
  }
  if (typeof raw.digest !== "string" || raw.digest.length === 0) {
    throw new Error(`version ${key}.digest 非法`);
  }
  return {
    version: raw.version,
    skillMdPath: raw.skillMdPath,
    graduatedAt: raw.graduatedAt,
    source: raw.source,
    evidenceIds: [...raw.evidenceIds],
    digest: raw.digest,
  };
}

function validateIndex(raw: unknown): SkillGraduationIndex {
  if (!isRecord(raw) || raw.version !== INDEX_VERSION || !isRecord(raw.skills)) {
    throw new Error("根对象/version/skills 结构非法");
  }
  const skills: Record<string, GraduatedSkillRecord> = {};
  for (const [id, value] of Object.entries(raw.skills)) {
    assertSkillId(id);
    if (!isRecord(value) || value.id !== id) throw new Error(`skills.${id}.id 不一致`);
    if (typeof value.name !== "string" || typeof value.description !== "string") {
      throw new Error(`skills.${id} name/description 非法`);
    }
    if (typeof value.enabled !== "boolean") throw new Error(`skills.${id}.enabled 非法`);
    if (value.activeVersion !== null && typeof value.activeVersion !== "string") {
      throw new Error(`skills.${id}.activeVersion 非法`);
    }
    if (value.previousVersion !== null && typeof value.previousVersion !== "string") {
      throw new Error(`skills.${id}.previousVersion 非法`);
    }
    if (!isRecord(value.versions)) throw new Error(`skills.${id}.versions 非法`);
    const versions: Record<string, GraduatedSkillVersion> = {};
    for (const [ver, entry] of Object.entries(value.versions)) {
      versions[ver] = validateVersionEntry(entry, ver);
    }
    if (typeof value.latestVersion !== "string" || !Object.prototype.hasOwnProperty.call(versions, value.latestVersion)) {
      throw new Error(`skills.${id}.latestVersion 不在 versions 内`);
    }
    if (value.activeVersion !== null && !Object.prototype.hasOwnProperty.call(versions, value.activeVersion)) {
      throw new Error(`skills.${id}.activeVersion 不在 versions 内`);
    }
    if (value.previousVersion !== null && !Object.prototype.hasOwnProperty.call(versions, value.previousVersion)) {
      throw new Error(`skills.${id}.previousVersion 不在 versions 内`);
    }
    if (typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") {
      throw new Error(`skills.${id} 时间戳非法`);
    }
    skills[id] = {
      id: value.id,
      name: value.name,
      description: value.description,
      enabled: value.enabled,
      activeVersion: value.activeVersion,
      previousVersion: value.previousVersion,
      versions,
      latestVersion: value.latestVersion,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    };
  }
  return { version: INDEX_VERSION, skills };
}

/**
 * Versioned user-space skill graduation store:
 * - Writes `<skillsRoot>/<skillId>/v<semver>/SKILL.md` + `<skillsRoot>/index.json`.
 * - Skills are disabled by default (`enabled: false`, `activeVersion: null`) until `setEnabled(id, true, version?)`.
 * - Supports atomic 1-step `rollback(id)` back to `previousVersion` (or disables if no prior version).
 */
export class SkillGraduationStore {
  private writes: Promise<unknown> = Promise.resolve();
  readonly indexPath: string;

  constructor(readonly skillsRoot: string) {
    if (typeof skillsRoot !== "string" || skillsRoot.trim() === "") {
      throw new Error("skillsRoot 必须是非空路径");
    }
    this.indexPath = join(skillsRoot, "index.json");
  }

  skillMdPathFor(skillId: string, version: string): string {
    const safeId = assertSkillId(skillId);
    const semver = normalizeSemver(version);
    const path = join(this.skillsRoot, safeId, `v${semver}`, "SKILL.md");
    const rel = relative(this.skillsRoot, path);
    if (rel === "" || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
      throw new Error(`skillMdPath 越出 skillsRoot: ${path}`);
    }
    return path;
  }

  async listSkills(): Promise<GraduatedSkillRecord[]> {
    const index = await this.loadIndex();
    return Object.values(index.skills)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(cloneSkillRecord);
  }

  async listEnabledSkills(): Promise<GraduatedSkillRecord[]> {
    const skills = await this.listSkills();
    return skills.filter((s) => s.enabled && s.activeVersion !== null);
  }

  async getSkill(id: string): Promise<GraduatedSkillRecord | null> {
    if (typeof id !== "string" || !SAFE_SKILL_ID_RE.test(id)) return null;
    const index = await this.loadIndex();
    const record = Object.prototype.hasOwnProperty.call(index.skills, id) ? index.skills[id] : undefined;
    return record ? cloneSkillRecord(record) : null;
  }

  async readActiveSkillContent(id: string): Promise<string | null> {
    const record = await this.getSkill(id);
    if (!record || !record.enabled || record.activeVersion === null) return null;
    const ver = record.versions[record.activeVersion];
    if (!ver) return null;
    try {
      return await readFile(ver.skillMdPath, "utf8");
    } catch {
      return null;
    }
  }

  async graduateSkill(input: GraduateSkillInput): Promise<GraduatedSkillRecord> {
    return await this.enqueue(async () => {
      const id = assertSkillId(input.id);
      if (typeof input.body !== "string" || input.body.trim() === "") {
        throw new Error(`Skill ${id} 正文不能为空`);
      }
      const index = await this.loadIndex();
      const existing = Object.prototype.hasOwnProperty.call(index.skills, id) ? index.skills[id] : undefined;

      const version = input.version
        ? normalizeSemver(input.version)
        : existing
          ? bumpMinorSemver(existing.latestVersion)
          : "1.0.0";

      if (existing && Object.prototype.hasOwnProperty.call(existing.versions, version)) {
        throw new Error(`Skill ${id} 版本 v${version} 已存在`);
      }

      const name = input.name?.trim() || existing?.name || id;
      const description = input.description?.trim() || existing?.description || `Graduated skill ${name}`;
      const source: SkillGraduationSource = input.source ?? "manual";
      const evidenceIds = [...new Set((input.evidenceIds ?? []).filter((e) => typeof e === "string" && e.trim() !== ""))];
      const digest = contentDigest(input.body);
      const skillMdPath = this.skillMdPathFor(id, version);
      const rendered = renderSkillMarkdown({
        name,
        description,
        version,
        source,
        evidenceIds,
        ...(input.allowedTools ? { allowedTools: input.allowedTools } : {}),
        body: input.body,
      });

      await writeFileAtomic(skillMdPath, rendered);

      const now = new Date().toISOString();
      const versionEntry: GraduatedSkillVersion = {
        version,
        skillMdPath,
        graduatedAt: now,
        source,
        evidenceIds,
        digest,
      };

      const record: GraduatedSkillRecord = existing
        ? {
            ...cloneSkillRecord(existing),
            name,
            description,
            versions: {
              ...cloneSkillRecord(existing).versions,
              [version]: versionEntry,
            },
            latestVersion: version,
            updatedAt: now,
          }
        : {
            id,
            name,
            description,
            // Disabled by default until explicit user enablement.
            enabled: false,
            activeVersion: null,
            previousVersion: null,
            versions: { [version]: versionEntry },
            latestVersion: version,
            createdAt: now,
            updatedAt: now,
          };

      index.skills[id] = record;
      await this.persistIndex(index);
      return cloneSkillRecord(record);
    });
  }

  /**
   * Coordinate with `seedSkillCandidates` (`skill-synthesis.ts`) and
   * `graduationCandidates` (`workflow-graduate.ts`), graduating verified
   * repeatable experiences/workflows as disabled user-space skills.
   */
  async graduateFromWorkspace(
    workspace: string,
    opts: GraduateFromWorkspaceOptions = {},
  ): Promise<GraduateFromWorkspaceResult> {
    const seeded =
      opts.seedPlaybook === false
        ? null
        : await seedSkillCandidates(workspace, {
            ...(opts.minEpisodes === undefined ? {} : { minEpisodes: opts.minEpisodes }),
            ...(opts.maxSteps === undefined ? {} : { maxSteps: opts.maxSteps }),
            ...(opts.now === undefined ? {} : { now: opts.now }),
          });

    const graduated: GraduatedSkillRecord[] = [];
    const skipped: string[] = [];

    const playbook = await loadPlaybook(workspace);
    const minEpisodes = Math.max(2, opts.minEpisodes ?? 2);
    for (const entry of playbook.entries) {
      if (entry.provenance.pipeline !== "skill-synthesis-v1" && entry.kind !== "strategy") continue;
      if (entry.evidence.episodes.length < minEpisodes) continue;
      const bodyDigest = contentDigest(entry.body);
      const existing = await this.getSkill(entry.id);
      if (existing && Object.values(existing.versions).some((v) => v.digest === bodyDigest)) {
        skipped.push(entry.id);
        continue;
      }
      const record = await this.graduateSkill({
        id: entry.id,
        name: entry.id,
        description: `Synthesized ${entry.kind} (${entry.scope.taskClass ?? "general"})`,
        body: entry.body,
        source: "skill-synthesis",
        evidenceIds: entry.evidence.episodes,
      });
      graduated.push(record);
    }

    const workflows = await graduationCandidates(
      workspace,
      opts.minHits ?? WORKFLOW_GRADUATE_MIN_HITS,
    );
    const memDir = projectMemoryDir(workspace);
    for (const wf of workflows) {
      const body = await readTopicBody(memDir, wf.topic);
      if (body === null || body.trim().length === 0) {
        skipped.push(wf.topic);
        continue;
      }
      const bodyDigest = contentDigest(body);
      const existing = await this.getSkill(wf.topic);
      if (existing && Object.values(existing.versions).some((v) => v.digest === bodyDigest)) {
        skipped.push(wf.topic);
        continue;
      }
      const record = await this.graduateSkill({
        id: wf.topic,
        name: wf.topic,
        description: `Graduated workflow (hits=${String(wf.hits)})`,
        body,
        source: "workflow-graduate",
        evidenceIds: [`hits:${String(wf.hits)}`],
      });
      graduated.push(record);
    }

    return { graduated, skipped, seeded, workflows };
  }

  async setEnabled(id: string, enabled: boolean, version?: string): Promise<GraduatedSkillRecord> {
    return await this.enqueue(async () => {
      assertSkillId(id);
      const index = await this.loadIndex();
      const existing = Object.prototype.hasOwnProperty.call(index.skills, id) ? index.skills[id] : undefined;
      if (!existing) throw new Error(`Skill 不存在: ${id}`);

      const next = cloneSkillRecord(existing);
      const now = new Date().toISOString();

      if (!enabled) {
        next.enabled = false;
        next.activeVersion = null;
        next.previousVersion = null;
        next.updatedAt = now;
        index.skills[id] = next;
        await this.persistIndex(index);
        return cloneSkillRecord(next);
      }

      const targetVersion = version
        ? normalizeSemver(version)
        : (next.activeVersion ?? next.latestVersion);
      if (!Object.prototype.hasOwnProperty.call(next.versions, targetVersion)) {
        throw new Error(`Skill ${id} 不存在版本 v${targetVersion}`);
      }

      if (next.activeVersion !== null && next.activeVersion !== targetVersion) {
        next.previousVersion = next.activeVersion;
      }
      next.enabled = true;
      next.activeVersion = targetVersion;
      next.updatedAt = now;

      index.skills[id] = next;
      await this.persistIndex(index);
      return cloneSkillRecord(next);
    });
  }

  /**
   * 1-step atomic rollback: restores `activeVersion` to `previousVersion`, or
   * disables the skill if only 1 version was ever enabled (`previousVersion === null`).
   */
  async rollback(id: string): Promise<GraduatedSkillRecord> {
    return await this.enqueue(async () => {
      assertSkillId(id);
      const index = await this.loadIndex();
      const existing = Object.prototype.hasOwnProperty.call(index.skills, id) ? index.skills[id] : undefined;
      if (!existing) throw new Error(`Skill 不存在: ${id}`);

      const next = cloneSkillRecord(existing);
      const now = new Date().toISOString();

      if (!next.enabled || next.activeVersion === null) {
        return cloneSkillRecord(next);
      }

      if (next.previousVersion !== null && Object.prototype.hasOwnProperty.call(next.versions, next.previousVersion)) {
        next.activeVersion = next.previousVersion;
        next.previousVersion = null;
        next.enabled = true;
      } else {
        next.enabled = false;
        next.activeVersion = null;
        next.previousVersion = null;
      }
      next.updatedAt = now;

      index.skills[id] = next;
      await this.persistIndex(index);
      return cloneSkillRecord(next);
    });
  }

  private async loadIndex(): Promise<SkillGraduationIndex> {
    let raw: string;
    try {
      raw = await readFile(this.indexPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: INDEX_VERSION, skills: {} };
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new SkillGraduationCorruptError(this.indexPath, "JSON.parse 失败");
    }
    try {
      return validateIndex(parsed);
    } catch (error) {
      throw new SkillGraduationCorruptError(
        this.indexPath,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async persistIndex(index: SkillGraduationIndex): Promise<void> {
    await writeFileAtomic(this.indexPath, JSON.stringify(index, null, 2) + "\n");
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation);
    this.writes = next.catch(() => undefined);
    return next;
  }
}
