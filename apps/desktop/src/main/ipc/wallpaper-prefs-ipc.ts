import { app, BrowserWindow, dialog, safeStorage, screen } from "electron";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpManager } from "../../../../../src/agent/plugins/mcp";
import { validateUserMcpServer } from "../../../../../src/agent/plugins/user-mcp";
import { resolveRunModel } from "../../../../../src/main/agent-runner";
import type { SettingsMigrationSource } from "../../../../../src/main/ipc-protocol";
import { buildPreferencesExport, defaultPreferences, readPreferencesFile } from "../../../../../src/main/preferences";
import { getAppVersion, getSettings, handleLicenseImport, reloadSettings, setSettings, store } from "../../../../../src/main/settings-handlers";
import { SubagentSettings } from "../../../../../src/main/subagent-settings";
import { suggestNextMessage } from "../../../../../src/main/suggest-next";
import { UserIntegrationSettings } from "../../../../../src/main/user-integration-settings";
import type { ThemePreference } from "../boot-theme";
import { buildDiagnosticsBundle, readLogTail } from "../diagnostics-bundle";
import { resolveDisplays } from "../displays-view";
import { SettingsMigration } from "../settings-migration";
import { browseDirectory } from "../wallpaper-browse";
import { pickWallpaper } from "../wallpaper-pick";
import { resolveWeatherKind } from "../wallpaper-rotation";
import { validateWallpaperFile } from "../wallpaper";
import { fetchWeather } from "../weather-http";
import { readWeatherKey, saveWeatherKey } from "../weather-key";

interface WallpaperPrefsIpcDeps {
  userData: string;
  pluginDataRoot: string;
  applyNativeTheme: (theme: ThemePreference) => void;
}

export function createWallpaperPrefsIpcHandlers({
  userData, pluginDataRoot, applyNativeTheme,
}: WallpaperPrefsIpcDeps) {
  const userIntegrations = new UserIntegrationSettings(pluginDataRoot);
  const subagentSettings = new SubagentSettings();
  const settingsMigration = new SettingsMigration({
    async pickFiles(source) {
      const claude = source === "claude-code";
      const result = await dialog.showOpenDialog({
        title: claude ? "选择 Claude Code 配置" : "选择 Codex 配置",
        defaultPath: join(homedir(), claude ? ".claude" : ".codex"),
        properties: ["openFile", "multiSelections", "showHiddenFiles"],
        filters: [{ name: "配置文件", extensions: claude ? ["md", "json"] : ["md", "toml", "json"] }],
      });
      return result.canceled ? null : result.filePaths;
    },
    getInstructions: async () => (await getSettings()).customInstructions,
    importInstructions: (content) => store().importCustomInstructions(content),
    listMcpNames: () => userIntegrations.listMcpNames(),
    importMcp: (servers) => userIntegrations.importMcp(servers),
  });

  /** setSettings / resetPreferences 共用：只同步主题；壁纸与 vibrancy 偏好不改变 P1 主壳。 */
  function applyNativeSettings(patch: Record<string, unknown>): void {
    const theme = patch.theme;
    if (theme === "light" || theme === "dark" || theme === "system") {
      applyNativeTheme(theme);
    }
  }

  return {
    // 桌面端壁纸（2026-11-14 · 设计规格 §3.3）：单选 + 扩展名过滤。
    // 路径只回给 renderer 一次、由它写进 settings.json；媒体本身经 cairn-wallpaper:// 取，
    // 渲染层拿不到任意读文件的能力。
    wallpaperPick: async () => {
      // 决策壳在 ../wallpaper-pick（取消语义、白名单、校验顺序都是纯逻辑，判卷不碰原生面板）。
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      return await pickWallpaper({
        openDialog: async (options) => {
          // readonly → 可变：Electron 的 Options 是可变数组类型（我们不能改它的 d.ts）。
          const electronOptions = {
            title: options.title,
            properties: ["openFile" as const],
            filters: options.filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })),
          };
          return win === null ? await dialog.showOpenDialog(electronOptions) : await dialog.showOpenDialog(win, electronOptions);
        },
        validate: validateWallpaperFile,
      });
    },
    // v79 联网天气源（默认关）：只在 source=http 时被调用；key 走钥匙串。
    wallpaperWeatherFetch: async () => {
      try {
        const s = await getSettings();
        const url = s.wallpaper.rotation.weather.httpUrl;
        if (url === null) return { ok: false, reason: "没填天气源 URL" };
        const key = readWeatherKey({ file: join(app.getPath("userData"), "weather-key.bin"), safeStorage });
        const r = await fetchWeather({ url, apiKey: key });
        return { ok: true, ...r };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    wallpaperWeatherSetKey: async (key: unknown) => {
      return saveWeatherKey(
        { file: join(app.getPath("userData"), "weather-key.bin"), safeStorage },
        typeof key === "string" ? key : null,
      );
    },
    // v78 天气来源：manual / file（外部 JSON）；读不到回落手动档并说明。
    wallpaperWeatherNow: async () => {
      try {
        const s = await getSettings();
        const r = resolveWeatherKind(s.wallpaper);
        return { ok: true, kind: r.kind, source: r.source, detail: r.detail };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v77 多显示器：每块屏解析（专属 > 回落 > 无）+ 孤儿键；设某屏专属。
    wallpaperDisplays: async () => {
      try {
        const s = await getSettings();
        const live = screen.getAllDisplays().map((d) => ({
          id: String(d.id), width: d.bounds.width, height: d.bounds.height, scaleFactor: d.scaleFactor,
        }));
        // 视图合成在 `displays-view`（两块屏的输入已有判据；这里只负责把真屏列表喂进去）。
        return { ok: true, ...resolveDisplays(s.wallpaper, live) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    wallpaperSetForDisplay: async (displayId: unknown) => {
      try {
        const id = String(displayId ?? "");
        if (!/^[0-9]{1,20}$/.test(id)) return { ok: false, error: "显示器 id 只收数字" };
        const s = await getSettings();
        if (s.wallpaper.kind === "none" || s.wallpaper.path === null) return { ok: false, error: "还没选壁纸" };
        await setSettings({
          wallpaper: {
            ...s.wallpaper,
            perDisplay: { ...s.wallpaper.perDisplay, [id]: { kind: s.wallpaper.kind, path: s.wallpaper.path } },
          },
        } as never);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v73 应用内选择器：列目录 / 按路径应用（同一条校验，渲染层拿不到没验过的路径）。
    wallpaperBrowse: async (dir: unknown) => {
      const target = typeof dir === "string" && dir.trim() !== "" ? dir : app.getPath("pictures");
      return await browseDirectory(target);
    },
    wallpaperApplyPath: async (path: unknown) => {
      if (typeof path !== "string" || path.trim() === "") return { ok: false, error: "没有路径" };
      return await validateWallpaperFile(path);
    },
    // 原生保存面板的取消是合法结果。
    exportPreferences: async () => {
      const settings = await getSettings();
      const payload = buildPreferencesExport(settings, getAppVersion(), new Date().toISOString());
      const name = `Cairn-preferences-${new Date().toISOString().slice(0, 10)}.json`;
      const opts = {
        title: "导出偏好备份",
        defaultPath: join(app.getPath("downloads"), name),
        filters: [{ name: "JSON", extensions: ["json"] }],
      };
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const r = win !== null ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || r.filePath === undefined || r.filePath === "") return { ok: false as const, canceled: true as const };
      try {
        writeFileSync(r.filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
        return { ok: true as const, path: r.filePath };
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
      }
    },
    importPreferences: async () => {
      const opts = {
        title: "导入偏好备份",
        properties: ["openFile" as const],
        filters: [{ name: "JSON", extensions: ["json"] }],
      };
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const picked = win !== null ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      const source = picked.filePaths[0];
      if (picked.canceled || source === undefined || source === "") return { ok: false as const, canceled: true as const };
      return await readPreferencesFile(source);
    },
    exportDiagnostics: async (reportMarkdown: unknown, suggestedName: unknown) => {
      const rawName = String(suggestedName ?? "").trim();
      const name = rawName === "" ? "cairn-diagnostics.md" : rawName;
      const logTail = await readLogTail(join(userData, "logs", "main.log"));
      const bundle = buildDiagnosticsBundle({
        reportText: String(reportMarkdown ?? "").slice(0, 200_000),
        generatedAt: new Date().toISOString(),
        logTail,
      });
      const opts = {
        title: "导出诊断包",
        defaultPath: join(app.getPath("downloads"), name),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      };
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const r = win !== null ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || r.filePath === undefined || r.filePath === "") return { ok: false as const, canceled: true as const };
      try {
        writeFileSync(r.filePath, bundle, "utf8");
        return { ok: true as const, path: r.filePath };
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
      }
    },
    importLicense: async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const opts = {
        title: "导入许可证",
        properties: ["openFile" as const],
        filters: [{ name: "许可证", extensions: ["json"] }],
      };
      const picked = win !== null ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      const source = picked.filePaths[0];
      if (picked.canceled || source === undefined || source === "") return { canceled: true as const };
      return await handleLicenseImport(source);
    },
    // v9：Tab 想下一条（业主裁 A②）：按「当前选中模型（会话覆盖 > 设置缺省）」单发一次上下文建议。
    // 不走会话归属/漂移——单发不进会话流、不落 JSONL；解析失败（模型未登记等）也分类返回，
    // renderer 原样上屏，不抛裸异常。
    suggestNext: async (input: unknown) => {
      const req = input as { model: string | null; excerpt: string };
      try {
        const settings = await getSettings();
        const selection = resolveRunModel({ provider: settings.provider, model: settings.model }, req.model ?? undefined);
        return await suggestNextMessage({ selection, excerpt: req.excerpt });
      } catch (error) {
        const brief = error instanceof Error ? error.message : String(error);
        return { ok: false as const, reason: "error" as const, message: brief, hint: `想建议失败（${brief.slice(0, 60)}）——去设置检查模型，或再按一次 Tab。` };
      }
    },
    setSettings: async (patch: unknown) => {
      const next = await setSettings(patch as never);
      applyNativeSettings(patch as Record<string, unknown>);
      return next;
    },
    resetPreferences: async () => {
      const patch = defaultPreferences() as Record<string, unknown>;
      const next = await setSettings(patch as never);
      applyNativeSettings(patch);
      return next;
    },
    reloadSettings: async () => {
      const r = await reloadSettings();
      if (r.ok) {
        // 与 setSettings 同式：主题/窗口材质换了，原生窗口 chrome 也得跟（不等下次启动）。
        const s = await getSettings();
        applyNativeTheme(s.theme);
      }
      return r;
    },
    subagentSettingsList: () => subagentSettings.list(),
    subagentSettingsRead: (file: unknown) => subagentSettings.read(file as string),
    subagentSettingsSave: (file: unknown, markdown: unknown, expectedRevision: unknown) => subagentSettings.save(file as string, markdown as string, expectedRevision as string | null),
    subagentSettingsRemove: (file: unknown, expectedRevision: unknown) => subagentSettings.remove(file as string, expectedRevision as string),
    settingsPreviewMigration: (source: unknown) => settingsMigration.preview(source as SettingsMigrationSource),
    settingsApplyMigration: (id: unknown, items: unknown) => settingsMigration.apply(id as string, items as string[]),
    mcpUserConfig: () => userIntegrations.mcpConfig(),
    mcpUserSave: (req: unknown) => userIntegrations.mcpSave(req as Parameters<UserIntegrationSettings["mcpSave"]>[0]),
    hooksUserConfig: () => userIntegrations.hooksConfig(),
    hooksUserSave: (req: unknown) => userIntegrations.hooksSave(req as Parameters<UserIntegrationSettings["hooksSave"]>[0]),
    mcpUserProbe: async (req: unknown) => {
      const r = req as { name: string; config: unknown };
      const name = String(r.name ?? "").trim();
      if (name === "") return { ok: false, error: "缺 server 名" };
      const v = validateUserMcpServer(r.config);
      if (!v.ok) return { ok: false, error: v.error };
      // 独立 McpManager（连接即关）：真握手 + tools/list，不碰会话运行时的连接态。
      const mcp = new McpManager();
      try {
        const res = await mcp.connect("probe", name, v.config);
        if (!res.ok) return { ok: false, error: res.error ?? "连接失败" };
        return { ok: true, tools: res.tools.map((t) => t.name), toolCount: res.tools.length };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        await mcp.disconnectAll().catch(() => {});
      }
    },
  };
}
