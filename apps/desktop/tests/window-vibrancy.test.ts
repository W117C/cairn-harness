// P1 主壳退休判卷：壁纸与 vibrancy 设置可继续持久化（P3 复用），
// 但主窗/弹窗启动与运行期材料只能由主题决定，preload 不再发布材质标记。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { windowVibrancyOptions } from "../src/main/window-vibrancy";
import { forbiddenWallpaperModuleReferences, forbiddenWallpaperModuleReferencesInSurface, readAppSurfaceExcept, readRendererFile } from "./helpers/app-surface";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", ...parts), "utf8");
const main = read("src", "main", "index.ts");
const preload = read("src", "preload", "index.ts");
const css = read("src", "renderer", "styles.css");

describe("P1 primary shell：壁纸与 vibrancy 惰性", () => {
  it("纯 helper 仍可为 P3 复用，但主窗创建不再调用", () => {
    expect(windowVibrancyOptions("darwin", { CAIRN_WINDOW_VIBRANCY: "sidebar" })).toEqual({
      vibrancy: "sidebar",
      visualEffectState: "active",
      backgroundColor: "#00000000",
      transparent: true,
    });
    expect(main).not.toContain("windowVibrancyOptions(");
    expect(main).not.toContain("readWindowVibrancyPreference");
    expect(main).not.toContain("setVibrancy");
    expect(main).not.toContain("#00000000");
    expect(main).not.toContain("--cairn-vibrancy");
  });

  it("主窗与弹窗 backgroundColor 都只读主题，壁纸/nativeImage 不参与 boot", () => {
    expect(main).toContain("const bootBackground = (): string => bootBackgroundFor(resolveBootTheme(");
    expect(main.match(/backgroundColor:\s*bootBackground\(\)/g)?.length).toBe(2);
    expect(main).not.toContain("parseBootWallpaper");
    expect(main).not.toContain("bootBackgroundForWallpaper");
    expect(main).not.toContain("createTintMemo");
    expect(main).not.toContain("nativeImage");
    expect(main).toContain('titleBarStyle: "hiddenInset"');
    expect(main).toContain("minWidth: 880");
  });

  it("preload 与 translucent CSS 不再发布/消费材质标记", () => {
    expect(preload).not.toContain("CAIRN_WINDOW_VIBRANCY");
    expect(preload).not.toContain("cairn-vibrancy");
    expect(preload).not.toContain("dataset.vibrancy");
    expect(css).not.toContain('data-vibrancy="sidebar"');
    const skin = readRendererFile("dsh-claude-style.css");
    expect(skin).not.toContain('data-vibrancy="sidebar"');
    expect(skin).not.toContain('data-cairn-wallpaper');
    expect(readRendererFile("components/session-header.css")).not.toContain("blur(");
    expect(readRendererFile("cds-components.css")).not.toContain('.session-header[data-cds="Toolbar"]::before');
  });

  it("设置保存不刷新主壳壁纸，P3 状态模块保留但主路径不接线", () => {
    const wallpaper = readRendererFile("state/wallpaper.ts");
    expect(wallpaper).toContain("export function wallpaperViewOf");
    expect(wallpaper).toContain("export function useWallpaperFailed");
    const app = readAppSurfaceExcept(["state/wallpaper.ts"]);
    expect(forbiddenWallpaperModuleReferencesInSurface(["state/wallpaper.ts"])).toEqual([]);
    expect(app).not.toContain("<WallpaperLayer");
  });

  it("壁纸引用扫描器不接受别名或任何替代模块语法", () => {
    expect(forbiddenWallpaperModuleReferences('import { useWallpaperFailed } from "../state/wallpaper";')).toEqual([]);
    expect(forbiddenWallpaperModuleReferences('import { wallpaperUrl } from "../state/wallpaper";')).toEqual([]);
    expect(forbiddenWallpaperModuleReferences('const sonner = import("sonner");')).toEqual([]);
    expect(forbiddenWallpaperModuleReferences('const fs = require("fs");')).toEqual([]);
    expect(forbiddenWallpaperModuleReferences('import "../state/wallpaper-other";')).toEqual([]);
    for (const source of [
      'import { useWallpaperFailed as failed } from "../state/wallpaper";',
      'import * as wallpaper from "../state/wallpaper";',
      'import wallpaper from "../state/wallpaper";',
      'import "../state/wallpaper";',
      'const wallpaper = import("../state/wallpaper");',
      'const wallpaper = require("../state/wallpaper");',
      'const wallpaper = import(/* lazy */ "../state/wallpaper");',
      'const wallpaper = import(// lazy\n  "../state/wallpaper");',
      'const wallpaper = import /* webpackChunkName: wallpaper */ ("../state/wallpaper");',
      'const wallpaper = require(/* lazy */ "../state/wallpaper");',
      'const wallpaper = require(// lazy\n  "../state/wallpaper");',
      'const wallpaper = import(// lazy\r  "../state/wallpaper");',
      'const wallpaper = require(// lazy\u2028  "../state/wallpaper");',
      'import { useWallpaperFailed } from /* module */ "../state/wallpaper";',
      'import { useWallpaperFailed } from "../state/wallpaper?primary";',
      'const wallpaper = import("../state/wallpaper?primary");',
      'const wallpaper = import("../state/wallpaper/index");',
      'const wallpaper = import(`../state/wallpaper`);',
      'const wallpaper = require(`../state/wallpaper`);',
      'const wallpaper = import("../state/wall\\u0070aper");',
      'const wallpaper = import("../state/wall\\\npaper");',
      'const wallpaper = require("../state/wall\\u0070aper");',
      'const wallpaper = import(`../state/wall${"paper"}`);',
      'const wallpaper = require(`../state/wall${"paper"}`);',
      'export { useWallpaperFailed } from "../state/wallpaper";',
      'import wallpaper = require("../state/wallpaper");',
      '(require)("../state/wallpaper");',
      'require!("../state/wallpaper");',
      '(require as any)("../state/wallpaper");',
      '(require)(target);',
      '(require as any)(target);',
    ]) {
      expect(forbiddenWallpaperModuleReferences(source), source).not.toEqual([]);
    }
    for (const source of [
      '(<any>require)("../state/wallpaper");',
      '(<any>require)(target);',
    ]) {
      expect(forbiddenWallpaperModuleReferences(source, "app-surface.ts"), source).not.toEqual([]);
    }
    expect(() => forbiddenWallpaperModuleReferences("const =", "app-surface.ts")).toThrow("无法解析");
  });
});
