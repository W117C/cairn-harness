import type { BrowserWindow, PowerMonitor } from "electron";

export function watchWallpaperActivity(
  window: Pick<BrowserWindow, "on" | "once">,
  power: Pick<PowerMonitor, "on" | "removeListener">,
  notifyActive: (active: boolean) => void,
  notifyPaused: (paused: boolean) => void,
): void {
  window.on("focus", () => { notifyActive(true); });
  window.on("blur", () => { notifyActive(false); });
  const suspend = (): void => { notifyPaused(true); };
  const resume = (): void => { notifyPaused(false); };
  power.on("suspend", suspend);
  power.on("resume", resume);
  power.on("lock-screen", suspend);
  power.on("unlock-screen", resume);
  window.once("closed", () => {
    power.removeListener("suspend", suspend);
    power.removeListener("resume", resume);
    power.removeListener("lock-screen", suspend);
    power.removeListener("unlock-screen", resume);
  });
}
