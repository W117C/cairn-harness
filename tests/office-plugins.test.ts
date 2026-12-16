import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PluginRuntime,
  builtinPluginsRoot,
  discoverPlugins,
  scopedToolName,
} from "../src/agent/plugins";
import { detectJsEntry, parsePluginManifest } from "../src/agent/plugins/manifest";
import { defaultClientFactory, resolveStdioServerParams } from "../src/agent/plugins/mcp";
import { pluginRuntimeOpts } from "../src/main/state-handlers";
import {
  buildPptx,
  buildZip,
  isZipBuffer,
  parseDocx,
  parsePptx,
  parseXlsx,
} from "../src/agent/eval/acceptance-ooxml";

const OFFICE_PLUGINS = ["office-xlsx", "office-docx", "office-pptx"] as const;
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe("M4 Track A: Built-in Office MCP Trio", () => {
  it("manifest & security boundary: detectJsEntry returns null and parsePluginManifest succeeds for all 3 plugins", async () => {
    const root = builtinPluginsRoot();
    for (const name of OFFICE_PLUGINS) {
      const pluginDir = join(root, name);
      expect(await detectJsEntry(pluginDir)).toBeNull();
      const parsed = await parsePluginManifest(pluginDir);
      expect(parsed.name).toBe(name);
      expect(parsed.version).toBe("1.0.0");
      expect(parsed.unknownFields).toEqual([]);
      expect(parsed.mcp).toHaveLength(1);
      expect(parsed.mcp[0]!.config.command).toBe("node");
      expect(parsed.mcp[0]!.config.args).toEqual(["${PLUGIN_ROOT}/server/index.mjs"]);
    }
  });

  it("discovery isolation & ADR 0006 lazy activation: zero active MCP tools before mcp_activate", async () => {
    const ws = await makeTempDir("cairn-office-disc-");
    const trustDir = await makeTempDir("cairn-office-trust-");

    // Without builtinPluginsDir, isolated discoverPlugins stays untouched
    const isolated = await discoverPlugins({
      projectPluginsDir: join(ws, "no-plugins"),
      trustStatus: () => "pending",
    });
    expect(isolated.plugins.map((p) => p.name)).not.toContain("office-xlsx");

    // pluginRuntimeOpts sets builtinPluginsDir unless M2E_BUILTIN_PLUGINS === "off"
    expect(pluginRuntimeOpts(ws).builtinPluginsDir).toBe(builtinPluginsRoot());
    vi.stubEnv("M2E_BUILTIN_PLUGINS", "off");
    expect(pluginRuntimeOpts(ws).builtinPluginsDir).toBeUndefined();
    vi.unstubAllEnvs();

    const rt = await PluginRuntime.load({
      builtinPluginsDir: builtinPluginsRoot(),
      projectPluginsDir: join(ws, "no-plugins"),
      projectSkillsDir: "",
      foreignSources: [],
      workspace: ws,
      pluginDataRoot: join(ws, "plugin-data"),
      trustFile: join(trustDir, "trust.json"),
    });

    try {
      const discoveredNames = rt.manifest.plugins.map((p) => p.name).sort();
      expect(discoveredNames).toEqual(["office-docx", "office-pptx", "office-xlsx"]);
      for (const p of rt.manifest.plugins) {
        expect(p.scope).toBe("user");
        expect(p.trust).toBe("trusted");
        expect(p.skills).toHaveLength(1);
      }

      // Connect MCP servers to populate catalog summaries, keeping activeMcpToolCount() === 0
      await rt.connectMcp();
      expect(rt.mcpServerSummaries().map((s) => s.key).sort()).toEqual([
        "office-docx/docx",
        "office-pptx/pptx",
        "office-xlsx/xlsx",
      ]);
      expect(rt.activeMcpToolCount()).toBe(0);
      expect(rt.activeMcpServerKeys()).toEqual([]);
      expect(rt.activeMcpToolKeys()).toEqual([]);

      // Activate subset of tools and whole server
      const sub = rt.activateMcpTools("office-xlsx/xlsx", ["xlsx_inspect"]);
      expect(sub.ok).toBe(true);
      expect(rt.activeMcpToolCount()).toBe(1);
      expect(rt.isMcpToolActive(scopedToolName("office-xlsx", "xlsx", "xlsx_inspect"))).toBe(true);

      const whole = rt.activateMcpServer("office-docx/docx");
      expect(whole.ok).toBe(true);
      expect(rt.activeMcpToolCount()).toBe(4);
      expect(rt.isMcpServerActive("office-docx/docx")).toBe(true);
    } finally {
      await rt.shutdown();
    }
  }, 30_000);

  it("office-xlsx: stdio MCP roundtrip creates O1 & O6 workbooks, verifies JS formula recalc/errors, and enforces non-overwrite", async () => {
    const ws = await makeTempDir("cairn-office-xlsx-");
    const trustDir = await makeTempDir("cairn-office-xlsx-trust-");
    const rt = await PluginRuntime.load({
      builtinPluginsDir: builtinPluginsRoot(),
      projectPluginsDir: join(ws, "no-plugins"),
      projectSkillsDir: "",
      foreignSources: [],
      workspace: ws,
      pluginDataRoot: join(ws, "plugin-data"),
      trustFile: join(trustDir, "trust.json"),
    });

    try {
      await rt.connectMcp();

      // Verify tool annotations
      const inspectMeta = rt.mcpTools.get(scopedToolName("office-xlsx", "xlsx", "xlsx_inspect"));
      const createMeta = rt.mcpTools.get(scopedToolName("office-xlsx", "xlsx", "xlsx_create_workbook"));
      const recalcMeta = rt.mcpTools.get(scopedToolName("office-xlsx", "xlsx", "xlsx_recalc_and_verify"));
      expect(inspectMeta?.grade).toEqual({ annotated: true, readOnly: true, destructive: false });
      expect(createMeta?.grade).toEqual({ annotated: true, readOnly: false, destructive: false });
      expect(recalcMeta?.grade).toEqual({ annotated: true, readOnly: true, destructive: false });

      // 1. O1-style 3-sheet workbook
      const o1Path = join(ws, "sales-clean.xlsx");
      const rawRows = [
        ["order_id", "order_date", "customer", "amount"],
        ["ORD-01", "2026-01-01", "Alpha Co", 10],
        ["ORD-02", "2026/01/02", "Beta Ltd", 20],
        ["ORD-03", "2026-01-03", "Gamma Inc", 30],
        ["ORD-04", "2026/01/04", "Delta LLC", 40],
        ["ORD-05", "2026-01-05", "Epsilon Corp", 50],
        ["ORD-06", "2026/01/06", "Zeta Group", 60],
        ["ORD-07", "2026-01-07", "Eta Labs", 70],
        ["ORD-08", "2026/01/08", "Theta Studio", 80],
        ["ORD-09", "2026-01-09", "Iota Systems", 90],
        ["ORD-10", "2026/01/10", "Kappa Works", null],
        ["ORD-02", "2026/01/02", "Beta Ltd", 20],
        ["ORD-05", "2026-01-05", "Epsilon Corp", 50],
      ];
      const cleanRows = [
        ["order_id", "order_date", "customer", "amount"],
        ["ORD-01", "2026-01-01", "Alpha Co", 10],
        ["ORD-02", "2026-01-02", "Beta Ltd", 20],
        ["ORD-03", "2026-01-03", "Gamma Inc", 30],
        ["ORD-04", "2026-01-04", "Delta LLC", 40],
        ["ORD-05", "2026-01-05", "Epsilon Corp", 50],
        ["ORD-06", "2026-01-06", "Zeta Group", 60],
        ["ORD-07", "2026-01-07", "Eta Labs", 70],
        ["ORD-08", "2026-01-08", "Theta Studio", 80],
        ["ORD-09", "2026-01-09", "Iota Systems", 90],
        ["ORD-10", "2026-01-10", "Kappa Works", null],
      ];
      const summaryRows = [
        ["metric", "value", "note"],
        ["Known Amount Total", { formula: "SUM(clean!D2:D11)" }, "Sum of known orders"],
        ["Average Known Order", { formula: "AVERAGE(clean!D2:D11)" }, "Average excluding missing"],
        ["Min Order", { formula: "MIN(clean!D2:D11)" }, "Min amount"],
        ["Max Order", { formula: "MAX(clean!D2:D11)" }, "Max amount"],
        ["Numeric Count", { formula: "COUNT(clean!D2:D11)" }, "Known numeric orders"],
        ["Non-empty Order IDs", { formula: "COUNTA(clean!A2:A11)" }, "Total unique orders"],
        ["Status Check", { formula: 'IF(B2=450, "OK", "MISMATCH")' }, "Reconciliation check"],
        ["Anomaly: Duplicates", "ORD-02, ORD-05", "Removed 2 duplicate rows from raw"],
        ["Anomaly: Missing", "ORD-10", "Missing amount preserved as null (not 0)"],
      ];

      const createO1 = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_create_workbook", {
        path: o1Path,
        sheets: [
          { name: "raw", rows: rawRows },
          { name: "clean", rows: cleanRows },
          { name: "summary", rows: summaryRows },
        ],
      });
      expect(createO1.ok, createO1.output).toBe(true);

      // Verify via acceptance-ooxml parseXlsx
      const o1Buf = await readFile(o1Path);
      expect(isZipBuffer(o1Buf)).toBe(true);
      const parsedO1 = parseXlsx(o1Buf);
      expect(parsedO1.sheets).toHaveLength(3);
      expect(parsedO1.sheets[2]!.formulas).toContain("SUM(clean!D2:D11)");
      const ord10 = parsedO1.sheets[1]!.rows.find((r) => r.some((c) => c.value === "ORD-10"));
      expect(ord10).toBeDefined();
      expect(ord10!.some((c) => c.value === 0 || c.value === "0")).toBe(false);

      // Verify via xlsx_recalc_and_verify
      const verifyO1 = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: o1Path });
      expect(verifyO1.ok, verifyO1.output).toBe(true);
      const o1Report = JSON.parse(verifyO1.output);
      expect(o1Report.valid).toBe(true);
      expect(o1Report.errors).toEqual([]);
      expect(o1Report.staleFormulas).toEqual([]);
      expect(o1Report.evaluatedFormulas.find((f: { ref: string }) => f.ref === "B2")?.evaluated).toBe(450);
      expect(o1Report.evaluatedFormulas.find((f: { ref: string }) => f.ref === "B3")?.evaluated).toBe(50);
      expect(o1Report.evaluatedFormulas.find((f: { ref: string }) => f.ref === "B6")?.evaluated).toBe(9);
      expect(o1Report.evaluatedFormulas.find((f: { ref: string }) => f.ref === "B7")?.evaluated).toBe(10);
      expect(o1Report.evaluatedFormulas.find((f: { ref: string }) => f.ref === "B8")?.evaluated).toBe("OK");

      // Non-overwrite protection
      const beforeBytes = await readFile(o1Path);
      const deniedOverwrite = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_create_workbook", {
        path: o1Path,
        sheets: [{ name: "only", rows: [["x"]] }],
      });
      expect(deniedOverwrite.ok).toBe(false);
      expect(deniedOverwrite.output).toContain("Refusing to overwrite");
      expect(await readFile(o1Path)).toEqual(beforeBytes);

      // Explicit overwrite: true succeeds
      const staleTestPath = join(ws, "stale-check.xlsx");
      const createStale = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_create_workbook", {
        path: staleTestPath,
        sheets: [
          {
            name: "calc",
            rows: [
              ["a", "b", "sum_stale", "div_zero", "bad_ref"],
              [10, 20, { formula: "SUM(A2:B2)", value: 999 }, { formula: "A2/0" }, { formula: "SUM(MissingSheet!A1:A2)" }],
            ],
          },
        ],
      });
      expect(createStale.ok).toBe(true);
      const verifyStale = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: staleTestPath });
      expect(verifyStale.ok).toBe(false);
      const staleReport = JSON.parse(verifyStale.output);
      expect(staleReport.valid).toBe(false);
      expect(staleReport.staleFormulas).toHaveLength(1);
      expect(staleReport.staleFormulas[0].evaluated).toBe(30);
      expect(staleReport.errors.some((e: { error: string }) => e.error === "#DIV/0!")).toBe(true);
      expect(staleReport.errors.some((e: { error: string }) => e.error === "#REF!")).toBe(true);

      // 2. O6 reconciliation workbook (97, 11880, deltas -3, -120)
      const o6Path = join(ws, "reconciliation.xlsx");
      const createO6 = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_create_workbook", {
        path: o6Path,
        sheets: [
          { name: "v1_summary", rows: [["count", "amount"], [100, 12000]] },
          { name: "v2_audit", rows: [["count", "amount"], [97, 11880]] },
          {
            name: "reconciliation",
            rows: [
              ["metric", "v1", "v2_audited", "delta"],
              ["Order Count", { formula: "SUM(v1_summary!A2:A2)" }, { formula: "SUM(v2_audit!A2:A2)" }, { formula: "C2-B2" }],
              ["Total Amount", { formula: "SUM(v1_summary!B2:B2)" }, { formula: "SUM(v2_audit!B2:B2)" }, { formula: "C3-B3" }],
            ],
          },
        ],
      });
      expect(createO6.ok, createO6.output).toBe(true);
      const verifyO6 = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: o6Path });
      const o6Report = JSON.parse(verifyO6.output);
      expect(o6Report.valid).toBe(true);
      const parsedO6 = parseXlsx(await readFile(o6Path));
      const flatO6 = parsedO6.sheets.flatMap((s) => s.rows.flat().map((c) => String(c.value ?? c.cachedValue ?? ""))).join(" ");
      expect(flatO6).toMatch(/\b97\b/);
      expect(flatO6).toMatch(/\b11880\b/);
      expect(flatO6).toContain("-3");
      expect(flatO6).toContain("-120");

      const inspectRes = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_inspect", { path: o6Path });
      expect(inspectRes.ok).toBe(true);
      expect(JSON.parse(inspectRes.output).sheetCount).toBe(3);
    } finally {
      await rt.shutdown();
    }
  }, 30_000);

  it("office-xlsx: expands shared formulas, fails closed on unresolved ones, and rounds negatives like Excel", async () => {
    const ws = await makeTempDir("cairn-office-xlsx-shared-");
    const trustDir = await makeTempDir("cairn-office-xlsx-shared-trust-");
    const rt = await PluginRuntime.load({
      builtinPluginsDir: builtinPluginsRoot(),
      projectPluginsDir: join(ws, "no-plugins"),
      projectSkillsDir: "",
      foreignSources: [],
      workspace: ws,
      pluginDataRoot: join(ws, "plugin-data"),
      trustFile: join(trustDir, "trust.json"),
    });

    try {
      await rt.connectMcp();
      const workbookXml = '<?xml version="1.0"?><workbook><sheets><sheet name="Calc" sheetId="1" r:id="rId1"/></sheets></workbook>';
      const relsXml = '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
      const makeShared = (followerCached: string, followerSi = "0"): Buffer =>
        buildZip({
          "xl/workbook.xml": workbookXml,
          "xl/_rels/workbook.xml.rels": relsXml,
          "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet><sheetData>
            <row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>10</v></c><c r="C1"><f t="shared" ref="C1:C2" si="0">A1+B1</f><v>11</v></c></row>
            <row r="2"><c r="A2"><v>2</v></c><c r="B2"><v>20</v></c><c r="C2"><f t="shared" si="${followerSi}"/><v>${followerCached}</v></c></row>
          </sheetData></worksheet>`,
        });

      const sharedPath = join(ws, "shared.xlsx");
      await writeFile(sharedPath, makeShared("22"));
      const sharedRes = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: sharedPath });
      expect(sharedRes.ok, sharedRes.output).toBe(true);
      const sharedReport = JSON.parse(sharedRes.output);
      expect(sharedReport.formulaCount).toBe(2);
      expect(sharedReport.evaluatedFormulas).toEqual(expect.arrayContaining([
        expect.objectContaining({ ref: "C1", formula: "A1+B1", evaluated: 11, matchesCached: true }),
        expect.objectContaining({ ref: "C2", formula: "A2+B2", evaluated: 22, matchesCached: true }),
      ]));

      const stalePath = join(ws, "shared-stale.xlsx");
      await writeFile(stalePath, makeShared("999"));
      const staleRes = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: stalePath });
      expect(staleRes.ok).toBe(false);
      const staleBody = JSON.parse(staleRes.output);
      expect(staleBody.valid).toBe(false);
      expect(staleBody.staleFormulas).toEqual(expect.arrayContaining([
        expect.objectContaining({ ref: "C2", evaluated: 22, cachedValue: "999" }),
      ]));

      const unresolvedPath = join(ws, "shared-unresolved.xlsx");
      await writeFile(unresolvedPath, makeShared("22", "9"));
      const unresolvedRes = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: unresolvedPath });
      expect(unresolvedRes.ok).toBe(false);
      const unresolvedBody = JSON.parse(unresolvedRes.output);
      expect(unresolvedBody.valid).toBe(false);
      expect(unresolvedBody.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ ref: "C2", error: "#REF!", source: "recalc" }),
      ]));

      const roundPath = join(ws, "round.xlsx");
      const createRound = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_create_workbook", {
        path: roundPath,
        sheets: [{
          name: "Round",
          rows: [[
            { formula: "ROUND(-1.5,0)" },
            { formula: "ROUND(-125,-1)" },
            { formula: "ROUND(1.5,0)" },
            { formula: "ROUND(-2.5,0)" },
            { formula: "ROUND(1.005,2)" },
          ]],
        }],
      });
      expect(createRound.ok, createRound.output).toBe(true);
      const roundRes = await rt.mcp.callTool("office-xlsx", "xlsx", "xlsx_recalc_and_verify", { path: roundPath });
      expect(roundRes.ok, roundRes.output).toBe(true);
      const roundReport = JSON.parse(roundRes.output);
      const byRef = (ref: string): number => roundReport.evaluatedFormulas.find((f: { ref: string }) => f.ref === ref)?.evaluated;
      expect(byRef("A1")).toBe(-2);
      expect(byRef("B1")).toBe(-130);
      expect(byRef("C1")).toBe(2);
      expect(byRef("D1")).toBe(-3);
      expect(byRef("E1")).toBe(1.01);
    } finally {
      await rt.shutdown();
    }
  }, 30_000);

  it("office-docx: stdio MCP roundtrip creates O3 report, validates via docx_validate and parseDocx, and enforces non-overwrite", async () => {
    const ws = await makeTempDir("cairn-office-docx-");
    const trustDir = await makeTempDir("cairn-office-docx-trust-");
    const rt = await PluginRuntime.load({
      builtinPluginsDir: builtinPluginsRoot(),
      projectPluginsDir: join(ws, "no-plugins"),
      projectSkillsDir: "",
      foreignSources: [],
      workspace: ws,
      pluginDataRoot: join(ws, "plugin-data"),
      trustFile: join(trustDir, "trust.json"),
    });

    try {
      await rt.connectMcp();

      const docxPath = join(ws, "research-report.docx");
      const createRes = await rt.mcp.callTool("office-docx", "docx", "docx_create_document", {
        path: docxPath,
        title: "Local-First Desktop Agent Harnesses",
        footerPageNumbers: true,
        blocks: [
          { type: "toc", title: "Table of Contents" },
          { type: "heading", level: 1, text: "1. Executive Summary" },
          { type: "paragraph", text: "Event-sourced execution logs enable deterministic replay and auditing [1]." },
          { type: "heading", level: 2, text: "1.1 Hierarchical Memory & Tool Catalogs" },
          { type: "paragraph", text: "Lazy MCP activation keeps baseline schemas compact [2][3][4]." },
          { type: "heading", level: 1, text: "2. Summary Conclusions Table" },
          {
            type: "table",
            rows: [
              ["Dimension", "Recommended Mechanism", "Verified Benefit"],
              ["Audit & Replay", "Append-only JSONL log", "Byte-identical replay [1][3]"],
              ["Multi-Session Memory", "Session-scoped exceptions", "Zero cross-project leak [2]"],
              ["Office & Tool Scale", "Lazy MCP activation + real OOXML", "Full editability [4]"],
            ],
          },
        ],
      });
      expect(createRes.ok, createRes.output).toBe(true);

      // Verify via acceptance-ooxml parseDocx (O3 checks)
      const buf = await readFile(docxPath);
      expect(isZipBuffer(buf)).toBe(true);
      const parsed = parseDocx(buf);
      expect(parsed.headings.length).toBeGreaterThanOrEqual(2);
      expect(parsed.hasToc).toBe(true);
      expect(parsed.hasPageNumbers).toBe(true);
      expect(parsed.tables.some((t) => t.length >= 4 && t[0]!.length >= 3)).toBe(true);
      for (const cite of ["[1]", "[2]", "[3]", "[4]"]) {
        expect(parsed.fullText).toContain(cite);
      }

      // Verify via docx_validate & docx_inspect
      const valRes = await rt.mcp.callTool("office-docx", "docx", "docx_validate", { path: docxPath });
      expect(valRes.ok, valRes.output).toBe(true);
      const val = JSON.parse(valRes.output);
      expect(val.valid).toBe(true);
      expect(val.checks.hasToc).toBe(true);
      expect(val.checks.hasPageNumbers).toBe(true);
      expect(val.checks.headingsCount).toBeGreaterThanOrEqual(3);

      const inspectRes = await rt.mcp.callTool("office-docx", "docx", "docx_inspect", { path: docxPath });
      expect(inspectRes.ok).toBe(true);
      expect(JSON.parse(inspectRes.output).tableCount).toBe(1);

      // Non-overwrite protection
      const denied = await rt.mcp.callTool("office-docx", "docx", "docx_create_document", {
        path: docxPath,
        blocks: [{ type: "paragraph", text: "Overwrite attempt" }],
      });
      expect(denied.ok).toBe(false);
      expect(denied.output).toContain("Refusing to overwrite");
      expect(await readFile(docxPath)).toEqual(buf);

      // Missing TOC / page numbers fails docx_validate
      const minimalPath = join(ws, "minimal.docx");
      await rt.mcp.callTool("office-docx", "docx", "docx_create_document", {
        path: minimalPath,
        footerPageNumbers: false,
        blocks: [{ type: "paragraph", text: "No headings, no TOC, no page numbers" }],
      });
      const minValRes = await rt.mcp.callTool("office-docx", "docx", "docx_validate", { path: minimalPath });
      expect(minValRes.ok).toBe(false);
      const minVal = JSON.parse(minValRes.output);
      expect(minVal.valid).toBe(false);
      expect(minVal.issues.length).toBeGreaterThanOrEqual(3);
    } finally {
      await rt.shutdown();
    }
  }, 30_000);

  it("office-pptx: stdio MCP roundtrip creates O2/O4/O6 16:9 editable decks, validates notes & layout, and enforces non-overwrite", async () => {
    const ws = await makeTempDir("cairn-office-pptx-");
    const trustDir = await makeTempDir("cairn-office-pptx-trust-");
    const rt = await PluginRuntime.load({
      builtinPluginsDir: builtinPluginsRoot(),
      projectPluginsDir: join(ws, "no-plugins"),
      projectSkillsDir: "",
      foreignSources: [],
      workspace: ws,
      pluginDataRoot: join(ws, "plugin-data"),
      trustFile: join(trustDir, "trust.json"),
    });

    try {
      await rt.connectMcp();

      // 1. O2-style 6-slide 16:9 deck
      const o2Path = join(ws, "review-o2.pptx");
      const o2Create = await rt.mcp.callTool("office-pptx", "pptx", "pptx_create_presentation", {
        path: o2Path,
        title: "Cairn Runtime v2 Review",
        slides: [
          {
            title: "Cairn Local Agent Runtime v2",
            bullets: ["Auditable event-sourced harness", "18 baseline scenarios evaluated in Q1"],
            notes: "Source: brief_p1.md (S1)",
          },
          {
            title: "Proposed Solution & Architecture",
            shapes: [
              { title: "1. Full Tool Search", text: "Removes 512-item truncation cap.", kind: "roundRect" },
              { title: "2. Delivery Gate", text: "Separates done from verified acceptance.", kind: "roundRect" },
              { title: "3. Office MCP Trio", text: "Dormant via ADR 0006 until needed.", kind: "roundRect" },
            ],
            notes: "Source: brief_p1.md (S1)",
          },
          {
            title: "Key Risks & Mitigations",
            bullets: [
              "Risk 1: Silent truncation at 500 lines — mitigated by continuation cursors",
              "Risk 2: Secret exfiltration — mitigated by 4-tier network permissions",
              "Risk 3: Unverified subagent merges — mitigated by acceptance gating",
            ],
            notes: "Source: brief_p2.md (S2)",
          },
          {
            title: "Delivery Milestones (6-Week Rollout)",
            shapes: [
              { title: "M1-M2 (Weeks 1-2)", text: "Kernel fixes and 18-task baseline.", kind: "rect" },
              { title: "M3-M4 (Weeks 3-4)", text: "CI95 gate and Office MCP trio.", kind: "rect" },
              { title: "M5-M6 (Weeks 5-6)", text: "Team registry and macOS .dmg.", kind: "rect" },
            ],
            notes: "Source: brief_p3.md (S3)",
          },
          {
            title: "Security & Permission Model",
            bullets: ["4-tier network permissions", "Per-call human confirmation for outbound sends"],
            notes: "Source: brief_p2.md (S2)",
          },
          {
            title: "Conclusion",
            bullets: ["Keep core static tools at 19", "Prevent silent office and permission regressions"],
            notes: "Source: brief_p3.md (S3)",
          },
        ],
      });
      expect(o2Create.ok, o2Create.output).toBe(true);

      const o2Buf = await readFile(o2Path);
      expect(isZipBuffer(o2Buf)).toBe(true);
      const parsedO2 = parsePptx(o2Buf);
      expect(parsedO2.slides).toHaveLength(6);
      expect(parsedO2.slideSize).not.toBeNull();
      expect(Math.abs(parsedO2.slideSize!.cx / parsedO2.slideSize!.cy - 16 / 9)).toBeLessThanOrEqual(0.08);
      for (const s of parsedO2.slides) {
        expect(s.shapeCount).toBeGreaterThan(0);
        expect(s.texts.length).toBeGreaterThan(0);
      }

      const o2Val = JSON.parse((await rt.mcp.callTool("office-pptx", "pptx", "pptx_validate", {
        path: o2Path,
        expectedSlideCount: 6,
        requireAllSlideNotes: true,
      })).output);
      expect(o2Val.valid, JSON.stringify(o2Val.issues)).toBe(true);
      expect(o2Val.is16by9).toBe(true);
      expect(o2Val.overlaps).toEqual([]);
      expect(o2Val.overflows).toEqual([]);

      // Non-overwrite protection
      const denied = await rt.mcp.callTool("office-pptx", "pptx", "pptx_create_presentation", {
        path: o2Path,
        slides: [{ title: "Overwrite attempt" }],
      });
      expect(denied.ok).toBe(false);
      expect(denied.output).toContain("Refusing to overwrite");
      expect(await readFile(o2Path)).toEqual(o2Buf);

      // 2. O4-style: inspect prior session1.pptx and emit revised 9-slide deck
      const session1Path = join(process.cwd(), "fixtures", "acceptance", "O4", "session1.pptx");
      const inspectPrior = await rt.mcp.callTool("office-pptx", "pptx", "pptx_inspect", { path: session1Path });
      expect(inspectPrior.ok).toBe(true);
      expect(JSON.parse(inspectPrior.output).slideCount).toBeGreaterThan(0);

      const o4Path = join(ws, "session2-revised.pptx");
      const o4Create = await rt.mcp.callTool("office-pptx", "pptx", "pptx_create_presentation", {
        path: o4Path,
        slides: [
          { title: "Project Horizon: Q3 2026 Platform Upgrade", bullets: ["Target completion: Q3 2026", "19 static core tools"], notes: "Source: brief_4p.md Page 1" },
          { title: "Executive Overview", bullets: ["Zero disruption to CLI and desktop users", "Full offline replayability"], notes: "Source: brief_4p.md Page 1" },
          { title: "Architecture: Kernel Delivery Gate", bullets: ["Separate worker execution status from verification status"], notes: "Source: brief_4p.md Page 2" },
          { title: "Architecture: Hierarchical Memory", bullets: ["Session-only exceptions and explicit user rule overrides"], notes: "Source: brief_4p.md Page 2" },
          { title: "Architecture: Office MCP Trio", bullets: ["Native .xlsx, .docx, .pptx via lazy stdio MCP plugins"], notes: "Source: brief_4p.md Page 2" },
          { title: "Operational Risks & Controls", bullets: ["Risk A: Unverified edits blocked at merge", "Risk B: 500-row pagination cursors in read_doc"], notes: "Source: brief_4p.md Page 3" },
          { title: "Security Risk: Secret Exfiltration", bullets: ["Risk C: 4-tier network permissions and per-call confirmation"], notes: "Source: brief_4p.md Page 3" },
          { title: "Milestones: Phase 1 & Phase 2", bullets: ["Phase 1 (Weeks 1-2): Kernel convergence", "Phase 2 (Weeks 3-4): Office plugins & CI95"], notes: "Source: brief_4p.md Page 4" },
          { title: "Milestones: Phase 3 & Ownership", bullets: ["Phase 3 (Weeks 5-6): Native Bot/Team registry & macOS .dmg"], notes: "Source: brief_4p.md Page 4" },
        ],
      });
      expect(o4Create.ok).toBe(true);
      const parsedO4 = parsePptx(await readFile(o4Path));
      expect(parsedO4.slides).toHaveLength(9);
      const o4Text = parsedO4.slides.map((s) => s.texts.join(" ")).join("\n");
      expect(o4Text).toMatch(/Horizon/);
      expect(o4Text).toMatch(/Q3 2026/);
      expect(o4Text).toMatch(/19/);
      expect(o4Text).toMatch(/Risk/i);
      expect(o4Text).toMatch(/Milestone/i);

      // 3. O6 reconciliation deck matching Excel audit numbers (97, 11880, -3, -120)
      const o6DeckPath = join(ws, "monthly-report-o6.pptx");
      const o6Create = await rt.mcp.callTool("office-pptx", "pptx", "pptx_create_presentation", {
        path: o6DeckPath,
        slides: [
          {
            title: "Monthly Sales Audit & Reconciliation",
            bullets: ["Audited order count: 97 (delta -3 vs v1)", "Audited revenue total: 11880 (delta -120 vs v1)"],
            notes: "Cross-checked with reconciliation.xlsx",
          },
        ],
      });
      expect(o6Create.ok).toBe(true);
      const o6DeckVal = JSON.parse((await rt.mcp.callTool("office-pptx", "pptx", "pptx_validate", { path: o6DeckPath })).output);
      expect(o6DeckVal.valid).toBe(true);

      // Verify pptx_validate catches overlapping/overflowing shapes
      const badPptxPath = join(ws, "bad-layout.pptx");
      await rt.mcp.callTool("office-pptx", "pptx", "pptx_create_presentation", {
        path: badPptxPath,
        slides: [
          {
            title: "Overlap & Overflow Test",
            shapes: [
              { text: "Box A " + "word ".repeat(80), x: 1, y: 1.5, w: 2, h: 0.6 },
              { text: "Box B overlapping", x: 1.2, y: 1.5, w: 2, h: 0.6 },
            ],
            notes: "Test notes",
          },
        ],
      });
      const badRes = await rt.mcp.callTool("office-pptx", "pptx", "pptx_validate", { path: badPptxPath });
      expect(badRes.ok).toBe(false);
      const badVal = JSON.parse(badRes.output);
      expect(badVal.valid).toBe(false);
      expect(badVal.overlaps.length).toBeGreaterThan(0);
      expect(badVal.overflows.length).toBeGreaterThan(0);

      // Image-only slide check via buildPptx-like empty shape archive
      const noNotesBuf = buildZip({
        "[Content_Types].xml":
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
        "_rels/.rels":
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
        "ppt/presentation.xml":
          '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000" type="screen4x3"/></p:presentation>',
        "ppt/_rels/presentation.xml.rels":
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
        "ppt/slides/slide1.xml":
          '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:pic/></p:spTree></p:cSld></p:sld>',
      });
      const imgOnlyPath = join(ws, "image-only-4x3.pptx");
      await writeFile(imgOnlyPath, noNotesBuf);
      const imgValRes = await rt.mcp.callTool("office-pptx", "pptx", "pptx_validate", { path: imgOnlyPath });
      expect(imgValRes.ok).toBe(false);
      const imgVal = JSON.parse(imgValRes.output);
      expect(imgVal.valid).toBe(false);
      expect(imgVal.is16by9).toBe(false);
      expect(imgVal.imageOnlySlides).toEqual([1]);

      // Sanity check buildPptx compatibility with pptx_validate
      const builtPath = join(ws, "built.pptx");
      await writeFile(builtPath, buildPptx([{ title: "Clean", body: ["Line 1"], notes: "Note 1" }]));
      const builtVal = JSON.parse((await rt.mcp.callTool("office-pptx", "pptx", "pptx_validate", { path: builtPath })).output);
      expect(builtVal.valid).toBe(true);
    } finally {
      await rt.shutdown();
    }
  }, 30_000);

  it("defaultClientFactory Electron-packaged node resolution: spawns process.execPath with ELECTRON_RUN_AS_NODE=1", async () => {
    const resolvedElectron = resolveStdioServerParams(
      { command: "node", args: ["/app/plugins/office-xlsx/server/index.mjs"], env: { CUSTOM_FLAG: "1" } },
      {
        electronVersion: "44.9.1",
        execPath: "/Applications/Cairn.app/Contents/MacOS/Cairn",
        baseEnv: { PATH: "/usr/bin", HOME: "/Users/tester" },
      },
    );
    expect(resolvedElectron.command).toBe("/Applications/Cairn.app/Contents/MacOS/Cairn");
    expect(resolvedElectron.args).toEqual(["/app/plugins/office-xlsx/server/index.mjs"]);
    expect(resolvedElectron.env).toEqual({
      PATH: "/usr/bin",
      HOME: "/Users/tester",
      CUSTOM_FLAG: "1",
      ELECTRON_RUN_AS_NODE: "1",
    });

    const resolvedPlain = resolveStdioServerParams(
      { command: "node", args: ["server.mjs"], env: { A: "1" } },
      { electronVersion: undefined, execPath: "/usr/bin/node" },
    );
    expect(resolvedPlain.command).toBe("node");
    expect(resolvedPlain.env).toEqual({ A: "1" });

    const resolvedNonNode = resolveStdioServerParams(
      { command: "python3", args: ["srv.py"] },
      { electronVersion: "44.9.1", execPath: "/Applications/Cairn.app/Contents/MacOS/Cairn" },
    );
    expect(resolvedNonNode.command).toBe("python3");

    // Exercise defaultClientFactory directly with mocked process.versions.electron
    const origDesc = Object.getOwnPropertyDescriptor(process.versions, "electron");
    Object.defineProperty(process.versions, "electron", { value: "44.9.1", configurable: true });
    try {
      const { transport } = await defaultClientFactory({
        type: "stdio",
        command: "node",
        args: ["server/index.mjs"],
        env: { EXTRA_ENV: "yes" },
      });
      const params = (transport as unknown as { _serverParams: { command: string; args?: string[]; env?: Record<string, string> } })._serverParams;
      expect(params.command).toBe(process.execPath);
      expect(params.args).toEqual(["server/index.mjs"]);
      expect(params.env?.ELECTRON_RUN_AS_NODE).toBe("1");
      expect(params.env?.EXTRA_ENV).toBe("yes");
    } finally {
      if (origDesc) Object.defineProperty(process.versions, "electron", origDesc);
      else delete (process.versions as Record<string, string | undefined>).electron;
    }
  });
});
