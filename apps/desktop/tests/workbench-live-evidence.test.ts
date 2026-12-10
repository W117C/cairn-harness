import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evidenceMissingMessage, staleEvidenceReason, type SealedEvidence } from "./helpers/renderer-evidence";

interface ProbeEvidence extends SealedEvidence {
  checks: { name: string; ok: boolean; caseId?: string }[];
  samples?: { caseId: string }[];
}

function readEvidence(file: URL, path: string, probe: string): ProbeEvidence {
  expect(existsSync(file), evidenceMissingMessage(path, probe)).toBe(true);
  return JSON.parse(readFileSync(file, "utf8")) as ProbeEvidence;
}

describe("当前构建的 Electron 证据", () => {
  it("工作台跨尺寸、语言和主题完整采样，现役样式与骨架均通过", () => {
    const path = "outputs/workbench-contract/checks.json";
    const evidence = readEvidence(new URL("../outputs/workbench-contract/checks.json", import.meta.url), path, "pnpm --dir apps/desktop smoke:workbench-contract");
    const names = [
      "viewport", "locale and color scheme", "painted surfaces", "archived styles are absent from the live build",
      "desktop header", "single inspector and fixed tabs", "center width and no horizontal overflow",
      "command deck while awaiting approval", "no renderer errors",
    ];
    const cases = ["1440x900", "1100x700", "880x700"].flatMap((size) =>
      ["zh-CN", "en-US"].flatMap((locale) => ["light", "dark"].map((theme) => `${locale}/${theme}/${size}`)));
    expect(staleEvidenceReason(evidence)).toBeNull();
    expect(evidence.samples?.map(({ caseId }) => caseId)).toEqual(cases);
    expect(evidence.checks.filter(({ ok }) => !ok)).toEqual([]);
    for (const caseId of cases) {
      expect(evidence.checks.filter((entry) => entry.caseId === caseId).map(({ name }) => name), caseId).toEqual(names);
    }
    expect(evidence.checks.slice(-3).map(({ name }) => name)).toEqual([
      "source matches build generation", "source unchanged during capture", "all viewport, locale and theme combinations completed",
    ]);
  });

  it("壁纸协议、设置预览、系统事件、CSP 反证均由真机执行", () => {
    const path = "outputs/wallpaper-contract/checks.json";
    const evidence = readEvidence(new URL("../outputs/wallpaper-contract/checks.json", import.meta.url), path, "pnpm --dir apps/desktop smoke:wallpaper");
    expect(staleEvidenceReason(evidence)).toBeNull();
    expect(evidence.checks.filter(({ ok }) => !ok)).toEqual([]);
    expect(evidence.checks.map(({ name }) => name)).toEqual([
      "packaged CSP agrees with the production source",
      "wallpaper scheme is allowed only on the intended resource paths",
      "frame CSP allows only secure website wallpaper",
      "current media is served byte-for-byte",
      "Range reads the exact requested bytes",
      "unknown media and invalid ranges are rejected",
      "main workbench retains its opaque theme surface",
      "renderer keeps the preload API and no Node globals",
      "focus, sleep and lock events traverse Electron IPC",
      "settings preview decodes the actual wallpaper under the product CSP",
      "settings preview starts without renderer errors",
      "keyboard selection validates a real file and writes settings",
      "missing current media yields 404",
      "failed image preview is named in settings",
      "clear updates settings and removes the preview",
      "closing the window unregisters power listeners",
      "removing the image scheme produces a real CSP violation",
      "real native picker remains open and closing its window cancels",
      "current source matches the built renderer throughout capture",
    ]);
  });
});
