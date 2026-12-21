import { isAbsolute, join, resolve } from "node:path";
import type { PluginInstallScope } from "./plugin-install-registry";

export interface PluginInstallPaths {
  readonly activeRoot: string;
  readonly disabledRoot: string;
}

export function normalizedWorkspace(scope: PluginInstallScope, workspace: string | null): string | null {
  if (scope === "user") return null;
  if (workspace === null || workspace.trim() === "" || !isAbsolute(workspace)) {
    throw new Error("project plugin installation requires an absolute workspace");
  }
  return resolve(workspace);
}

export function pluginInstallPaths(input: {
  pluginDataRoot: string;
  userPluginsDir?: string;
  scope: PluginInstallScope;
  workspace: string | null;
}): PluginInstallPaths {
  if (input.scope === "user") {
    return {
      activeRoot: input.userPluginsDir ?? join(input.pluginDataRoot, "plugins"),
      disabledRoot: join(input.pluginDataRoot, "marketplace", "disabled", "user"),
    };
  }
  const workspace = normalizedWorkspace("project", input.workspace);
  return {
    activeRoot: join(workspace as string, ".agent", "plugins"),
    disabledRoot: join(workspace as string, ".agent", "plugin-disabled"),
  };
}
