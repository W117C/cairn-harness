import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "../agent/plugins/frontmatter";
import {
  classifyForeignPlugin,
  type ForeignCompatibility,
  type ForeignCompatibilityLabel,
  type ForeignPluginClassification,
} from "../agent/plugins/foreign";
import type { McpServerConfig } from "../agent/plugins/types";
import {
  deletePluginSecrets,
  pluginUserConfigDir,
  readPluginSecretKeys,
  readPluginUserConfig,
  writePluginUserConfig,
} from "../agent/plugins/secrets";
import {
  parsePluginManifest,
  userConfigValuesErrors,
  type ManifestParseResult,
} from "../agent/plugins/manifest";
import type { TrustStore } from "../agent/plugins/trust";
import { pluginFingerprintEx } from "../agent/plugins/trust";
import { pluginInstallPaths } from "./plugin-install-paths";
import { assertPluginRoot, preparePluginRoot } from "./plugin-path-safety";
import type {
  InstalledPluginRecord,
  PluginFeatureToggles,
  PluginInstallRegistryPort,
  PluginInstallScope,
} from "./plugin-install-registry";

interface OperationBase {
  readonly pluginDataRoot: string;
  readonly userPluginsDir?: string;
  readonly registry: PluginInstallRegistryPort;
  readonly entryId: string;
  readonly scope: PluginInstallScope;
  readonly workspace: string | null;
  readonly now?: () => number;
  readonly assertIdle?: () => Promise<void> | void;
}

export interface SetPluginEnabledInput extends OperationBase {
  readonly enabled: boolean;
}

export interface ConfigureInstalledPluginInput extends OperationBase {
  readonly values: Record<string, string>;
}

export interface UninstallPluginInput extends OperationBase {
  readonly trust: TrustStore;
  readonly deleteSecrets?: (plugin: string, keys: readonly string[]) => Promise<void>;
}

export interface SetPluginFeatureTogglesInput extends OperationBase {
  readonly toggles: PluginFeatureToggles;
}

export interface PluginInstallPreview {
  readonly version: string | null;
  readonly license: string | null;
  readonly readWriteScope: readonly string[];
  readonly addedPermissions: readonly string[];
  readonly compatibility: ForeignCompatibility;
  readonly compatibilityLabel: ForeignCompatibilityLabel;
  readonly compatibilityReasons: readonly string[];
  readonly missingEnvOrConfig: readonly string[];
  readonly unsupportedFeatures: readonly string[];
}

function timestamp(now: (() => number) | undefined): string {
  return new Date((now ?? Date.now)()).toISOString();
}

async function requireDirectory(path: string, label: string): Promise<void> {
  const stat = await lstat(path).catch(() => null);
  if (stat === null) throw new Error(`${label} does not exist`);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory`);
  }
}

async function pathExists(path: string): Promise<boolean> {
  return await lstat(path).then(() => true, () => false);
}

async function prepareOperationRoots(
  input: OperationBase,
  paths: ReturnType<typeof pluginInstallPaths>,
): Promise<void> {
  if (input.scope === "project") {
    const workspace = input.workspace as string;
    await preparePluginRoot(workspace, paths.disabledRoot);
    await preparePluginRoot(workspace, paths.activeRoot);
    return;
  }
  await preparePluginRoot(dirname(paths.activeRoot), paths.activeRoot);
  await preparePluginRoot(input.pluginDataRoot, paths.disabledRoot);
}

async function assertOperationRoots(
  input: OperationBase,
  paths: ReturnType<typeof pluginInstallPaths>,
): Promise<void> {
  if (input.scope === "project") {
    const workspace = input.workspace as string;
    await assertPluginRoot(workspace, paths.disabledRoot);
    await assertPluginRoot(workspace, paths.activeRoot);
    return;
  }
  await assertPluginRoot(dirname(paths.activeRoot), paths.activeRoot);
  await assertPluginRoot(input.pluginDataRoot, paths.disabledRoot);
}

export async function setPluginEnabled(input: SetPluginEnabledInput): Promise<InstalledPluginRecord> {
  await input.assertIdle?.();
  const record = await input.registry.get(input.entryId, input.scope, input.workspace);
  if (record === null) throw new Error(`plugin is not installed: ${input.entryId}`);
  const paths = pluginInstallPaths({
    pluginDataRoot: input.pluginDataRoot,
    ...(input.userPluginsDir === undefined ? {} : { userPluginsDir: input.userPluginsDir }),
    scope: input.scope,
    workspace: input.workspace,
  });
  const source = join(record.enabled ? paths.activeRoot : paths.disabledRoot, input.entryId);
  const target = join(input.enabled ? paths.activeRoot : paths.disabledRoot, input.entryId);
  await requireDirectory(source, "installed plugin package");
  if (record.enabled === input.enabled) return record;
  if (input.enabled) {
    const fingerprint = await pluginFingerprintEx(source);
    if (fingerprint.bounded || fingerprint.fp !== record.fingerprint) {
      throw new Error("installed plugin content fingerprint no longer matches the registry");
    }
  }
  if (await pathExists(target)) throw new Error(`plugin target already exists: ${target}`);

  await prepareOperationRoots(input, paths);
  await rename(source, target);
  const next: InstalledPluginRecord = {
    ...record,
    enabled: input.enabled,
    updatedAt: timestamp(input.now),
  };
  try {
    await input.registry.upsert(next);
  } catch (err) {
    await rename(target, source).catch(() => undefined);
    throw err;
  }
  return next;
}

export async function configureInstalledPlugin(
  input: ConfigureInstalledPluginInput,
): Promise<InstalledPluginRecord> {
  await input.assertIdle?.();
  const record = await input.registry.get(input.entryId, input.scope, input.workspace);
  if (record === null) throw new Error(`plugin is not installed: ${input.entryId}`);
  const paths = pluginInstallPaths({
    pluginDataRoot: input.pluginDataRoot,
    ...(input.userPluginsDir === undefined ? {} : { userPluginsDir: input.userPluginsDir }),
    scope: input.scope,
    workspace: input.workspace,
  });
  const packageRoot = join(record.enabled ? paths.activeRoot : paths.disabledRoot, record.entryId);
  await requireDirectory(packageRoot, "installed plugin package");
  const manifest = await parsePluginManifest(packageRoot);
  const fields = manifest.userConfigFields;
  const allowed = new Set(fields.map((field) => field.key));
  const unknown = Object.keys(input.values).filter((key) => !allowed.has(key));
  if (unknown.length > 0) throw new Error(`unknown plugin config fields: ${unknown.join(", ")}`);

  const configDir = pluginUserConfigDir(input.pluginDataRoot, manifest.name);
  const existing = await readPluginUserConfig({
    dir: configDir,
    plugin: manifest.name,
    fields,
  });
  const merged: Record<string, string> = { ...existing.values, ...input.values };
  const invalidTypes = userConfigValuesErrors(fields, merged);
  if (invalidTypes.length > 0) throw new Error(invalidTypes.join("；"));
  const missingRequired = fields
    .filter((field) => field.required)
    .filter((field) => (merged[field.key] ?? "").trim() === "")
    .map((field) => field.key);
  if (missingRequired.length > 0) {
    throw new Error(`required plugin config is missing: ${missingRequired.join(", ")}`);
  }
  const written = await writePluginUserConfig({
    plugin: manifest.name,
    fields,
    values: merged,
    dir: configDir,
  });
  if (!written.ok) throw new Error(written.error ?? "plugin config write failed");
  return record;
}

export async function uninstallPlugin(input: UninstallPluginInput): Promise<{ ok: true }> {
  await input.assertIdle?.();
  const record = await input.registry.get(input.entryId, input.scope, input.workspace);
  if (record === null) throw new Error(`plugin is not installed in the registry: ${input.entryId}`);
  const paths = pluginInstallPaths({
    pluginDataRoot: input.pluginDataRoot,
    ...(input.userPluginsDir === undefined ? {} : { userPluginsDir: input.userPluginsDir }),
    scope: input.scope,
    workspace: input.workspace,
  });
  await assertOperationRoots(input, paths);
  const sourceRoot = record.enabled ? paths.activeRoot : paths.disabledRoot;
  const source = join(sourceRoot, input.entryId);
  const existed = await pathExists(source);
  const configDir = pluginUserConfigDir(input.pluginDataRoot, record.manifestName);
  const configExisted = await pathExists(configDir);
  if (configExisted) await requireDirectory(configDir, "installed plugin config");
  const secretKeys = configExisted
    ? await readPluginSecretKeys(configDir, record.manifestName)
    : [];
  const previousTrust = existed
    ? await input.trust.status(source, record.fingerprint)
    : "pending";
  let transactionRoot: string | null = null;
  let tombstone: string | null = null;
  let configTransactionRoot: string | null = null;
  let configTombstone: string | null = null;
  let registryRemoved = false;

  try {
    if (existed) {
      await requireDirectory(source, "installed plugin package");
      transactionRoot = join(dirname(sourceRoot), ".cairn-plugin-transactions", `uninstall-${randomUUID()}`);
      await preparePluginRoot(dirname(sourceRoot), transactionRoot);
      tombstone = join(transactionRoot, "package");
      await rename(source, tombstone);
    }
    if (configExisted) {
      configTransactionRoot = join(
        input.pluginDataRoot,
        ".cairn-plugin-config-transactions",
        `uninstall-${randomUUID()}`,
      );
      await mkdir(dirname(configTransactionRoot), { recursive: true, mode: 0o700 });
      await mkdir(configTransactionRoot, { recursive: false, mode: 0o700 });
      configTombstone = join(configTransactionRoot, "config");
      await rename(configDir, configTombstone);
    }
    if (existed) await input.trust.forget(source);
    await input.registry.remove(input.entryId, input.scope, input.workspace);
    registryRemoved = true;
    await (input.deleteSecrets ?? deletePluginSecrets)(record.manifestName, secretKeys);
  } catch (err) {
    if (registryRemoved) {
      await input.registry.upsert(record).catch(() => undefined);
    }
    if (configTombstone !== null) {
      await mkdir(dirname(configDir), { recursive: true, mode: 0o700 }).catch(() => undefined);
      await rename(configTombstone, configDir).catch(() => undefined);
    }
    if (tombstone !== null) {
      await rename(tombstone, source).catch(() => undefined);
      if (previousTrust !== "pending") {
        await input.trust.decide(source, previousTrust === "trusted", record.fingerprint)
          .catch(() => undefined);
      }
    }
    if (transactionRoot !== null) {
      await rm(transactionRoot, { recursive: true, force: true }).catch(() => undefined);
    }
    if (configTransactionRoot !== null) {
      await rm(configTransactionRoot, { recursive: true, force: true }).catch(() => undefined);
    }
    throw err;
  }
  if (transactionRoot !== null) {
    await rm(transactionRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  if (configTransactionRoot !== null) {
    await rm(configTransactionRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  return { ok: true };
}

function isRegularFileSync(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function isRealDirSync(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readJsonRecordSync(path: string): Record<string, unknown> | null {
  if (!isRegularFileSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function collectToolStrings(rawTools: unknown, out: Set<string>): void {
  if (typeof rawTools === "string") {
    for (const part of rawTools.split(",")) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed !== "") out.add(trimmed);
    }
    return;
  }
  if (Array.isArray(rawTools)) {
    for (const item of rawTools) {
      if (typeof item === "string" && item.trim() !== "") out.add(item.trim().toLowerCase());
    }
    return;
  }
  if (rawTools !== null && typeof rawTools === "object") {
    for (const [k, v] of Object.entries(rawTools as Record<string, unknown>)) {
      if (k !== "*" && v === true) out.add(k.trim().toLowerCase());
    }
  }
}

function collectDeclaredToolsFromMarkdownDir(dirPath: string, out: Set<string>, recursive: boolean): void {
  if (!isRealDirSync(dirPath)) return;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (recursive) collectDeclaredToolsFromMarkdownDir(full, out, true);
      else {
        const skillMd = join(full, "SKILL.md");
        if (isRegularFileSync(skillMd)) {
          try {
            const parsed = parseFrontmatter(readFileSync(skillMd, "utf8"));
            collectToolStrings(parsed.frontmatter.tools, out);
            collectToolStrings(parsed.frontmatter["allowed-tools"], out);
          } catch { /* ignore */ }
        }
      }
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md") && isRegularFileSync(full)) {
      try {
        const parsed = parseFrontmatter(readFileSync(full, "utf8"));
        collectToolStrings(parsed.frontmatter.tools, out);
        collectToolStrings(parsed.frontmatter["allowed-tools"], out);
      } catch { /* ignore */ }
    }
  }
}

function collectCommandNames(dirPath: string, out: string[], prefix = ""): void {
  if (!isRealDirSync(dirPath)) return;
  for (const entry of readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectCommandNames(full, out, prefix === "" ? entry.name : `${prefix}:${entry.name}`);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md") && isRegularFileSync(full)) {
      const base = entry.name.slice(0, -3);
      out.push(prefix === "" ? base : `${prefix}:${base}`);
    }
  }
}

export function buildPluginInstallPreview(
  root: string,
  manifest?: ManifestParseResult | Record<string, unknown> | null,
  foreignClassification?: ForeignPluginClassification,
): PluginInstallPreview {
  const rawPluginJson = readJsonRecordSync(join(root, ".claude-plugin", "plugin.json"));
  const manifestObj = manifest !== undefined && manifest !== null
    ? (manifest as unknown as Record<string, unknown>)
    : null;

  const version = typeof manifestObj?.version === "string" && manifestObj.version.trim() !== ""
    ? manifestObj.version.trim()
    : typeof rawPluginJson?.version === "string" && rawPluginJson.version.trim() !== ""
      ? rawPluginJson.version.trim()
      : null;

  const license = typeof manifestObj?.license === "string" && manifestObj.license.trim() !== ""
    ? manifestObj.license.trim()
    : typeof rawPluginJson?.license === "string" && rawPluginJson.license.trim() !== ""
      ? rawPluginJson.license.trim()
      : null;

  const classification = foreignClassification ?? classifyForeignPlugin(root);

  const readWriteScope = new Set<string>();
  const addedPermissions = new Set<string>();

  if (Array.isArray(rawPluginJson?.readWriteScope)) {
    for (const item of rawPluginJson.readWriteScope) {
      if (typeof item === "string" && item.trim() !== "") readWriteScope.add(item.trim());
    }
  }
  if (Array.isArray(rawPluginJson?.permissions)) {
    for (const item of rawPluginJson.permissions) {
      if (typeof item === "string" && item.trim() !== "") addedPermissions.add(item.trim());
    }
  }
  if (Array.isArray(manifestObj?.permissions)) {
    for (const item of manifestObj.permissions) {
      if (typeof item === "string" && item.trim() !== "") addedPermissions.add(item.trim());
    }
  }

  const skillsDir = typeof manifestObj?.skillsDir === "string" ? manifestObj.skillsDir : "skills";
  const commandsDir = typeof manifestObj?.commandsDir === "string" ? manifestObj.commandsDir : "commands";
  const agentsDir = typeof manifestObj?.agentsDir === "string" ? manifestObj.agentsDir : "agents";

  for (const dir of [skillsDir, commandsDir, agentsDir]) {
    if (isRealDirSync(join(root, dir))) {
      readWriteScope.add(`${dir.replace(/\/+$/u, "")}/`);
    }
  }

  const declaredTools = new Set<string>();
  collectDeclaredToolsFromMarkdownDir(join(root, skillsDir), declaredTools, false);
  collectDeclaredToolsFromMarkdownDir(join(root, agentsDir), declaredTools, false);
  collectDeclaredToolsFromMarkdownDir(join(root, commandsDir), declaredTools, true);
  if (declaredTools.has("read") || declaredTools.has("read_file") || declaredTools.has("grep") || declaredTools.has("glob")) {
    readWriteScope.add("workspace:read");
  }
  if (declaredTools.has("write") || declaredTools.has("write_file") || declaredTools.has("edit") || declaredTools.has("edit_file") || declaredTools.has("multiedit")) {
    readWriteScope.add("workspace:write");
  }
  if (declaredTools.has("bash") || declaredTools.has("run_shell")) {
    addedPermissions.add("shell:run_shell");
  }
  if (declaredTools.has("webfetch") || declaredTools.has("web_fetch")) {
    addedPermissions.add("network:web_fetch");
  }
  if (declaredTools.has("websearch") || declaredTools.has("web_search")) {
    addedPermissions.add("network:web_search");
  }

  const commands: string[] = [];
  collectCommandNames(join(root, commandsDir), commands);
  for (const cmd of commands) {
    addedPermissions.add(`command:${cmd}`);
  }

  const mcpServers: { serverName: string; config: McpServerConfig }[] = [];
  if (Array.isArray(manifestObj?.mcp)) {
    for (const item of manifestObj.mcp) {
      if (item && typeof item === "object" && typeof (item as { serverName?: unknown }).serverName === "string") {
        mcpServers.push(item as { serverName: string; config: McpServerConfig });
      }
    }
  } else {
    const rawServers = (rawPluginJson?.mcpServers && typeof rawPluginJson.mcpServers === "object" && !Array.isArray(rawPluginJson.mcpServers)
      ? rawPluginJson.mcpServers
      : readJsonRecordSync(join(root, ".mcp.json"))?.mcpServers) as Record<string, unknown> | undefined;
    if (rawServers && typeof rawServers === "object" && !Array.isArray(rawServers)) {
      for (const [serverName, cfg] of Object.entries(rawServers)) {
        if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
          mcpServers.push({ serverName, config: cfg as McpServerConfig });
        }
      }
    }
  }
  for (const { serverName, config } of mcpServers) {
    if (config.disabled === true) continue;
    addedPermissions.add(`mcp:${serverName}`);
    if (config.type === "http" || config.type === "sse" || (config.url !== undefined && config.command === undefined)) {
      addedPermissions.add("network:mcp");
    } else {
      addedPermissions.add("process:stdio");
      readWriteScope.add("workspace:read");
    }
  }

  let hooksObj: Record<string, unknown> | null = null;
  const hooksRef = manifestObj?.hooksRef as ManifestParseResult["hooksRef"] | undefined;
  if (hooksRef?.kind === "inline") {
    hooksObj = hooksRef.file as unknown as Record<string, unknown>;
  } else if (hooksRef?.kind === "path") {
    hooksObj = readJsonRecordSync(hooksRef.path);
  } else if (typeof rawPluginJson?.hooks === "string" && rawPluginJson.hooks.trim() !== "") {
    hooksObj = readJsonRecordSync(join(root, rawPluginJson.hooks));
  } else if (rawPluginJson?.hooks && typeof rawPluginJson.hooks === "object") {
    hooksObj = rawPluginJson.hooks as Record<string, unknown>;
  } else {
    hooksObj = readJsonRecordSync(join(root, "hooks", "hooks.json"));
  }
  if (hooksObj !== null) {
    const eventsMap = hooksObj.hooks && typeof hooksObj.hooks === "object" && !Array.isArray(hooksObj.hooks)
      ? (hooksObj.hooks as Record<string, unknown>)
      : hooksObj;
    const hookEvents = Object.entries(eventsMap);
    if (hookEvents.length > 0) readWriteScope.add("hooks/");
    for (const [event, matchers] of hookEvents) {
      if (!Array.isArray(matchers) || matchers.length === 0) continue;
      addedPermissions.add(`hook:${event}`);
      for (const matcher of matchers) {
        if (!matcher || typeof matcher !== "object") continue;
        const handlers = (matcher as { hooks?: unknown }).hooks;
        if (!Array.isArray(handlers)) continue;
        for (const handler of handlers) {
          if (!handler || typeof handler !== "object") continue;
          const type = (handler as { type?: unknown }).type;
          if (type === "command") addedPermissions.add("shell:hook");
          else if (type === "http") addedPermissions.add("network:hook");
        }
      }
    }
  }

  const userConfigFields = manifestObj?.userConfigFields;
  if (
    (Array.isArray(userConfigFields) && userConfigFields.length > 0)
    || (rawPluginJson?.userConfig && typeof rawPluginJson.userConfig === "object" && Object.keys(rawPluginJson.userConfig as object).length > 0)
  ) {
    readWriteScope.add("config:user");
  }

  if (readWriteScope.size === 0 && existsSync(root)) {
    readWriteScope.add("plugin:read-only");
  }

  return {
    version,
    license,
    readWriteScope: [...readWriteScope],
    addedPermissions: [...addedPermissions],
    compatibility: classification.classification,
    compatibilityLabel: classification.label,
    compatibilityReasons: [...classification.reasons],
    missingEnvOrConfig: [...classification.missingEnvOrConfig],
    unsupportedFeatures: [...classification.unsupportedFeatures],
  };
}

export async function setPluginFeatureToggles(
  input: SetPluginFeatureTogglesInput,
): Promise<InstalledPluginRecord> {
  await input.assertIdle?.();
  const record = await input.registry.get(input.entryId, input.scope, input.workspace);
  if (record === null) throw new Error(`plugin is not installed: ${input.entryId}`);
  const paths = pluginInstallPaths({
    pluginDataRoot: input.pluginDataRoot,
    ...(input.userPluginsDir === undefined ? {} : { userPluginsDir: input.userPluginsDir }),
    scope: input.scope,
    workspace: input.workspace,
  });
  const packageRoot = join(record.enabled ? paths.activeRoot : paths.disabledRoot, input.entryId);
  await requireDirectory(packageRoot, "installed plugin package");

  const nextMcpEnabled = input.toggles.mcpEnabled !== undefined ? input.toggles.mcpEnabled : record.mcpEnabled;
  const nextHooksEnabled = input.toggles.hooksEnabled !== undefined ? input.toggles.hooksEnabled : record.hooksEnabled;
  const nextRevokedPermissions = input.toggles.revokedPermissions !== undefined
    ? [...new Set(input.toggles.revokedPermissions.map((item) => item.trim()).filter((item) => item !== ""))]
    : record.revokedPermissions;

  const next: InstalledPluginRecord = {
    ...record,
    ...(nextMcpEnabled === undefined ? {} : { mcpEnabled: nextMcpEnabled }),
    ...(nextHooksEnabled === undefined ? {} : { hooksEnabled: nextHooksEnabled }),
    ...(nextRevokedPermissions === undefined ? {} : { revokedPermissions: nextRevokedPermissions }),
    updatedAt: timestamp(input.now),
  };
  await input.registry.upsert(next);
  return next;
}
