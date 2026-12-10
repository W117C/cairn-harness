// 壁纸视图投影判卷（2026-11-14 · 设计规格 §3.5）：
// 设置 → 视图是纯函数；kind=none ⇒ 无 URL；revision 进 URL 破缓存。
import { describe, expect, it } from "vitest";
import {
  markWallpaperUnavailable,
  setSystemPaused,
  setWallpaperView,
  setWindowActive,
  shouldPauseMedia,
  subscribeWallpaper,
  wallpaperFailed,
  wallpaperSystemPaused,
  wallpaperUrl,
  wallpaperViewOf,
  wallpaperWindowActive,
} from "../src/renderer/state/wallpaper";
import { DEFAULT_SETTINGS, type AppSettings } from "../../../src/main/settings";

function settingsWith(wallpaper: Partial<AppSettings["wallpaper"]>): AppSettings {
  return { ...DEFAULT_SETTINGS, wallpaper: { ...DEFAULT_SETTINGS.wallpaper, ...wallpaper } };
}

describe("壁纸视图投影", () => {
  it("无壁纸 ⇒ kind=none、无 URL", () => {
    const v = wallpaperViewOf(settingsWith({ kind: "none" }));
    expect(v.kind).toBe("none");
    expect(v.url).toBeNull();
  });

  it("图/视频 ⇒ URL 带 revision", () => {
    const v = wallpaperViewOf(settingsWith({ kind: "image", path: "/tmp/a.png", revision: 4 }));
    expect(v.kind).toBe("image");
    expect(v.url).toBe("cairn-wallpaper://media/current?v=4");
    expect(wallpaperUrl(0)).toBe("cairn-wallpaper://media/current?v=0");
  });

  it("kind 非 none 但没有 path ⇒ 视作无壁纸", () => {
    const v = wallpaperViewOf(settingsWith({ kind: "video", path: null }));
    expect(v.kind).toBe("none");
    expect(v.url).toBeNull();
  });

  it("降级链：媒体失败 ⇒ 撤层并记「文件不可用」；视图重设即清掉（自动重试）", () => {
    setWallpaperView(wallpaperViewOf(settingsWith({ kind: "image", path: "/tmp/a.png", revision: 2 })));
    expect(wallpaperFailed()).toBe(false);
    markWallpaperUnavailable();
    expect(wallpaperFailed()).toBe(true);
    // 重新选（revision 变）或重读设置 ⇒ 失败态清掉，重新再试
    setWallpaperView(wallpaperViewOf(settingsWith({ kind: "image", path: "/tmp/a.png", revision: 3 })));
    expect(wallpaperFailed()).toBe(false);
  });

  it("暂停判据：失焦 / 不可见 / 系统休眠（锁屏）即停", () => {
    expect(shouldPauseMedia(true, true)).toBe(false);
    expect(shouldPauseMedia(false, true)).toBe(true);
    expect(shouldPauseMedia(true, false)).toBe(true);
    expect(shouldPauseMedia(false, false)).toBe(true);
    // 锁屏：窗口既没失焦也没隐藏，只有系统级推送能抓到这一格
    expect(shouldPauseMedia(true, true, true)).toBe(true);
    expect(shouldPauseMedia(true, true, false)).toBe(false);
  });
});

describe("壁纸生命周期状态机（失焦/隐藏/锁屏即停的渲染侧）", () => {
  it("系统暂停与窗口活跃：状态可读、重复推送不重复通知、变化必通知、退订即停", () => {
    // 复位到已知态（模块级状态跨用例存活，每条先归位再断言）
    setSystemPaused(false);
    setWindowActive(true);
    expect(wallpaperSystemPaused()).toBe(false);
    expect(wallpaperWindowActive()).toBe(true);

    let notices = 0;
    const off = subscribeWallpaper(() => { notices += 1; });
    setSystemPaused(true);
    expect(wallpaperSystemPaused()).toBe(true);
    expect(notices).toBe(1);
    setSystemPaused(true); // 重复值不通知（去重闸）
    expect(notices).toBe(1);
    setWindowActive(false);
    expect(wallpaperWindowActive()).toBe(false);
    expect(notices).toBe(2);
    setWindowActive(false);
    expect(notices).toBe(2);
    // 三判据合流：系统暂停时即使窗口活跃+可见也停
    expect(shouldPauseMedia(wallpaperWindowActive(), true, wallpaperSystemPaused())).toBe(true);
    off();
    setSystemPaused(false);
    setWindowActive(true);
    expect(notices).toBe(2); // 退订后不再通知
  });
});
