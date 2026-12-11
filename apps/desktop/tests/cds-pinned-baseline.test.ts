import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { legacyDesktopFile } from "./helpers/renderer-evidence";

const vendor = fileURLToPath(legacyDesktopFile("renderer/vendor/cds-official/"));
const upstream = JSON.parse(readFileSync(`${vendor}UPSTREAM.json`, "utf8")) as {
  extractedFrom: { shortVersion: string; asarSha256: string };
  files: Array<{ file: string; sha256: string; bytes: number }>;
};
// 6.28899.6 的封存记录保留为历史证据（P1 diff 分类都是对它做的）；本判卷按路径读盘核实其未被改动。
const sealedReference = JSON.parse(readFileSync(fileURLToPath(new URL("../outputs/claude-parity-reference-2026-11-24/reference-css.json", import.meta.url)), "utf8")) as {
  shortVersion: string;
  tokensSha256: string;
  componentsSha256: string;
};

// 沿革（2026-11-29 整合裁决，台账第 1342 页）：P1 计划原钉 sealed 6.28899.6 抽取缓存，
// 但该 cache（apps/desktop/.cache/claude-parity-css/，gitignored）与 /tmp 的抽取工作副本
// 均已不在盘上，6.28899.6 的 components.css/components.json 字节无法复现；本机 Claude.app
// 已自动更新到 7.37095.0。基线改钉**现源 7.37095.0**（可随时重抽复验，"跟随本机"口径），
// 官方令牌薄/组件账/UPSTREAM 台账与抽取脚本同代；下一次上游更新仍由上游漂移判卷如实报告。
// 原 6.28899.6 封存语义（reference-css.json / reference-manifest.json）保留为历史证据。
const EXPECTED = {
  shortVersion: "7.37095.0",
  tokens: { sha256: "05e6d8805a1ebd5a7624c47d52016178db0018b76ccc970c49f4feae38c4f993", bytes: 35657 },
  componentsJson: { sha256: "32700d558c4076858e9dd840956d4b865c521c7ee34d758e08bf71f9b533b833", bytes: 32851 },
  componentsCss: { sha256: "87ba196b0ce681f476bd58252b0a9fbbd839c6e6385e52c9aea1611ceecc89f9", bytes: 41843 },
};

describe("P1 pinned CDS baseline", () => {
  it("keeps the historical 6.28899.6 seal as a read-only record", () => {
    expect(sealedReference.shortVersion).toBe("6.28899.6");
    expect(sealedReference.tokensSha256).toBe("71894fde66a855514d8beeede76afa8e4f508ab42853bc64747c5748eaa561c6");
  });

  it("pins the installed-app 7.37095.0 extraction, not a mixed historical corpus", () => {
    expect(upstream.extractedFrom.shortVersion).toBe(EXPECTED.shortVersion);
    for (const [name, want] of [
      ["tokens.css", EXPECTED.tokens],
      ["components.json", EXPECTED.componentsJson],
      ["components.css", EXPECTED.componentsCss],
    ] as const) {
      const bytes = readFileSync(`${vendor}${name}`);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(want.sha256);
      expect(bytes.byteLength).toBe(want.bytes);
      const record = upstream.files.find((f) => f.file === name);
      expect(record?.sha256).toBe(want.sha256);
      expect(record?.bytes).toBe(want.bytes);
    }
  });

  it("keeps the component ledger closed against the pinned extraction", () => {
    const map = JSON.parse(readFileSync(`${vendor}component-map.json`, "utf8")) as { components: unknown[] };
    const manifest = JSON.parse(readFileSync(`${vendor}components.json`, "utf8")) as { components: unknown[] };
    expect(map.components).toHaveLength(manifest.components.length);
  });
});
