// CDS upstream drift judge for the owner-approved Claude Desktop 6.28899.6 corpus.
//
// The live installation is not the baseline: Claude auto-updated after P0 sealed the cache.
// A matching live version is compared through the repository extractor; a different version is
// reported by name as newer and intentionally unpinned while the vendored files must still match
// P0's historical hashes. Missing Claude.app leaves only the sealed-hash assertions, never a skip.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pinnedVersion = "6.28899.6";
const vendorDir = fileURLToPath(new URL("../src/renderer/vendor/cds-official/", import.meta.url));
const extractor = fileURLToPath(new URL("../scripts/extract-cds-tokens.py", import.meta.url));
const reference = JSON.parse(readFileSync(fileURLToPath(new URL("../outputs/claude-parity-reference-2026-11-24/reference-css.json", import.meta.url)), "utf8")) as {
  shortVersion: string;
  asarSha256: string;
  rendererCss: { member: string; sha256: string; bytes: number };
  tokensSha256: string;
  componentsSha256: string;
  componentCount: number;
};
const upstream = JSON.parse(readFileSync(`${vendorDir}UPSTREAM.json`, "utf8")) as {
  extractedFrom: { shortVersion: string; asarSha256: string; member: string };
  files: { file: string; sha256: string; bytes: number }[];
  evidence: { member: string; sha256: string; bytes: number }[];
  upstreamDrift: { check: string; judge: string; why: string };
};

const asarPath = "/Applications/Claude.app/Contents/Resources/app.asar";
const hasLocalApp = existsSync(asarPath);
const installedShortVersion = hasLocalApp
  ? execFileSync("/usr/bin/defaults", ["read", "/Applications/Claude.app/Contents/Info.plist", "CFBundleShortVersionString"], { encoding: "utf8" }).trim()
  : null;

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function expectSealedCorpus(): void {
  const tokens = readFileSync(`${vendorDir}tokens.css`);
  const components = readFileSync(`${vendorDir}components.json`);
  const manifest = JSON.parse(components.toString("utf8")) as {
    source: { sha256: string; bytes: number };
    totals: { components: number };
  };
  expect(reference.shortVersion).toBe(pinnedVersion);
  expect(createHash("sha256").update(tokens).digest("hex")).toBe(reference.tokensSha256);
  expect(tokens.byteLength).toBe(35639);
  expect(createHash("sha256").update(components).digest("hex")).toBe(reference.componentsSha256);
  expect(manifest.totals.components).toBe(reference.componentCount);
  expect(manifest.source.sha256).toBe(reference.rendererCss.sha256);
  expect(manifest.source.bytes).toBe(reference.rendererCss.bytes);
}

function runCheck(): {
  verdict: string;
  match: Record<string, boolean>;
  tokens: { member: string; sha256: string; bytes: number };
  rendererCss: { member: string; sha256: string; bytes: number };
} {
  const out = execFileSync("python3", [extractor, "--check"], { encoding: "utf8" });
  const start = out.indexOf("{");
  if (start < 0) throw new Error(`抽取脚本没有印出 JSON：${out.slice(0, 200)}`);
  return JSON.parse(out.slice(start)) as ReturnType<typeof runCheck>;
}

function probeDelimiterBehavior(): Record<string, string | null> {
  const script = [
    "import importlib.util, json, sys",
    'spec = importlib.util.spec_from_file_location("cds_extractor", sys.argv[1])',
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "anchor = ':root{--radius: calc(0.5rem * var(--cds-rem-scale, 1));'",
    "cases = {",
    '    "single": "\'" + anchor + "--x:`;" + "\'",',
    '    "double": \'"\' + anchor + "--x:`single\';" + \'"\',',
    '    "template": "`" + anchor + "--x:\\\\`escaped\\\\`;" + "`",',
    '    "unterminated": "\'" + anchor + "--x:1;",',
    "}",
    "out = {}",
    "for name, source in cases.items():",
    "    result = module.extract_js_string(source, anchor)",
    "    out[name] = None if result is None else result[0]",
    "print(json.dumps(out))",
  ].join("\n");
  return JSON.parse(execFileSync("python3", ["-c", script, extractor], { encoding: "utf8" })) as Record<string, string | null>;
}

describe("pinned upstream record and sealed corpus", () => {
  it("records the approved 6.28899.6 version, asar, token member, and renderer evidence", () => {
    expect(reference.shortVersion).toBe(pinnedVersion);
    expect(upstream.extractedFrom.shortVersion).toBe(pinnedVersion);
    expect(upstream.extractedFrom.asarSha256).toBe(reference.asarSha256);
    expect(upstream.extractedFrom.member).toBe(".vite/build/index.chunk-DEHSujJ2.js");
    expect(upstream.evidence[0]).toMatchObject(reference.rendererCss);
  });

  it("keeps vendored tokens and components byte-identical to P0's sealed hashes", () => {
    expectSealedCorpus();
    for (const name of ["tokens.css", "components.css", "components.json", "component-map.json"]) {
      const record = upstream.files.find((file) => file.file === name);
      expect(record, name).toBeDefined();
      expect(record?.sha256, name).toBe(sha256(`${vendorDir}${name}`));
      expect(record?.bytes, name).toBe(readFileSync(`${vendorDir}${name}`).byteLength);
    }
  });

  it("keeps the whole minified token sheet structurally intact", () => {
    const sheet = readFileSync(`${vendorDir}tokens.css`, "utf8");
    expect(sheet).toMatch(/^:root\{--radius: calc\(0\.5rem \* var\(--cds-rem-scale, 1\)\);/);
    expect(sheet).toContain("[data-mode=system]:not(:root)");
    expect(sheet.trimEnd().endsWith("}")).toBe(true);
    const open = (sheet.match(/\{/g) ?? []).length;
    const close = (sheet.match(/\}/g) ?? []).length;
    expect(open, `薄的花括号不配平（{=${open} }=${close}）`).toBe(close);
  });

  it("states a non-vacuous drift command, judge, and no-silent-rebaseline policy", () => {
    expect(upstream.upstreamDrift.check).toContain("extract-cds-tokens.py");
    expect(upstream.upstreamDrift.judge).toContain("cds-upstream-drift.test.ts");
    expect(upstream.upstreamDrift.why).toContain("never silently rebaseline");
    expect(existsSync(extractor)).toBe(true);
  });

  it("extracts single, double, and template literals by their own delimiters", () => {
    const anchor = ':root{--radius: calc(0.5rem * var(--cds-rem-scale, 1));';
    expect(probeDelimiterBehavior()).toEqual({
      single: `${anchor}--x:\`;`,
      double: `${anchor}--x:\`single';`,
      template: `${anchor}--x:\`escaped\`;`,
      unterminated: null,
    });
  });
});

const upstreamCase = installedShortVersion === null
  ? "absent (sealed hashes only)"
  : installedShortVersion === pinnedVersion
    ? `${installedShortVersion} (live comparison)`
    : `${installedShortVersion} (newer, intentionally unpinned)`;

describe(`installed upstream ${upstreamCase}`, () => {
  it("compares live only at the pinned version and otherwise preserves the historical seal", () => {
    expectSealedCorpus();
    if (installedShortVersion === null) {
      expect(hasLocalApp).toBe(false);
      return;
    }
    if (installedShortVersion === pinnedVersion) {
      const result = runCheck();
      expect(result.match["tokens.css"], `令牌薄与上游不一致：${JSON.stringify(result.tokens)}`).toBe(true);
      expect(result.match.rendererCss, `渲染层 CSS 与上游不一致：${JSON.stringify(result.rendererCss)}`).toBe(true);
      expect(result.verdict).toBe("PASS");
      expect(result.tokens.member.replace(/^\//, "")).toBe(upstream.extractedFrom.member);
      expect(result.rendererCss.member.replace(/^\//, "")).toBe(reference.rendererCss.member);
      return;
    }
    expect(installedShortVersion).not.toBe(pinnedVersion);
    expect(upstream.upstreamDrift.why).toContain("intentionally unpinned");
  });
});
