// read_doc（2026-11-06 业主「完善工具层」第二批）判卷面：
//  ① docx/xlsx：自建 zip 夹具（stored 成员，零依赖 zip 写入器 ~30 行）判真链路——
//     段落换行/制表/共享字符串/单元格值/行帽；
//  ② pdf：未压缩内容流夹具（Tj/TD/ET 操作符 + 转义 + 八进制），判文本层提取与行界；
//  ③ 阴性各说清：不是文档/zip 但非 Office/空文本层 pdf（扫描件）/加密 pdf/不存在/是目录。
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { gateToolSpecs } from "../src/agent/session-provider";
import { extractPdfText, read_doc } from "../src/tools/read_doc";
import { ToolError } from "../src/tools";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const ctx = (dir: string) => ({ workspace: dir });

interface ReadDocStatus {
  complete: boolean;
  documentComplete: boolean;
  kind: "docx" | "pdf" | "xlsx";
  offset: number;
  column: number;
  limit: number;
  deliveredLines: number;
  totalLines: number;
  next: null | { path: string; sheet?: string; offset: number; column?: number };
}

function readDocStatus(output: string): ReadDocStatus {
  const line = output.split("\n").find((entry) => entry.startsWith("[read_doc:status] "));
  expect(line, "每次读取都必须带可机器解析的状态行").toBeDefined();
  return JSON.parse(line!.slice("[read_doc:status] ".length)) as ReadDocStatus;
}

function expectAdvancingNext(status: ReadDocStatus): void {
  if (status.complete) return;
  expect(status.next, "未读完时必须给出下一跳").not.toBeNull();
  const next = status.next!;
  expect(
    next.offset > status.offset || (next.offset === status.offset && (next.column ?? 1) > status.column),
    "下一跳必须严格前进，否则续读会原地死循环",
  ).toBe(true);
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** 零依赖 zip 写入器：local header + 数据 + central directory + EOCD。 */
function makeZip(files: Record<string, string>, deflate = false, methodOverride?: number): Buffer {
  const nameOf = (s: string): Buffer => Buffer.from(s, "utf8");
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const plain = Buffer.from(content, "utf8");
    const data = deflate ? deflateRawSync(plain) : plain;
    const method = methodOverride ?? (deflate ? 8 : 0);
    const n = nameOf(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(n.length, 26);
    localParts.push(local, n, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, n);
    offset += local.length + n.length + data.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

function columnName(index: number): string {
  let value = index;
  let name = "";
  while (value > 0) {
    value -= 1;
    name = String.fromCharCode(65 + value % 26) + name;
    value = Math.floor(value / 26);
  }
  return name;
}

describe("read_doc 模型面", () => {
  it("向模型暴露分页与续读参数，同时保留 path-only 旧调用", () => {
    const spec = gateToolSpecs("default").find((entry) => entry.function.name === "read_doc");
    expect(spec).toBeDefined();
    expect(spec!.function.description).toContain("[read_doc:status]");
    expect(spec!.function.description).toContain("next");
    const parameters = spec!.function.parameters as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    expect(parameters.required).toEqual(["path"]);
    expect(Object.keys(parameters.properties ?? {}).sort()).toEqual(["column", "limit", "offset", "path", "sheet"]);
    expect(parameters.properties?.sheet).toMatchObject({
      oneOf: [{ type: "string" }, { type: "integer", minimum: 1 }],
    });
    expect(parameters.properties?.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 500 });
  });
});

describe("read_doc docx/xlsx", () => {
  it("docx：段落换行 + 制表 + 实体解码", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const xml =
      "<?xml version=\"1.0\"?><w:document xmlns:w=\"x\"><w:body>" +
      "<w:p><w:r><w:t>第一段：A&amp;B</w:t><w:tab/><w:t>列二</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>第二段</w:t></w:r></w:p>" +
      "</w:body></w:document>";
    await writeFile(join(dir, "sample.docx"), makeZip({ "word/document.xml": xml }));
    const r = await read_doc.run({ path: "sample.docx" }, ctx(dir));
    expect(r.ok).toBe(true);
    expect(r.output).toContain("第一段：A&B\t列二");
    expect(r.output).toContain("第二段");
    expect(r.output).toContain("[read_doc] docx");
  });

  it("xlsx：共享字符串 + 数字单元格 + 首表 TSV", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const shared = "<?xml version=\"1.0\"?><sst><si><t>名称</t></si><si><t>价格</t></si></sst>";
    const sheet =
      "<?xml version=\"1.0\"?><worksheet><sheetData>" +
      "<row><c t=\"s\"><v>0</v></c><c t=\"s\"><v>1</v></c></row>" +
      "<row><c t=\"s\"><v>0</v></c><c><v>42</v></c></row>" +
      "</sheetData></worksheet>";
    const workbook = "<?xml version=\"1.0\"?><workbook><sheets><sheet name=\"Sheet1\"/></sheets></workbook>";
    await writeFile(join(dir, "sample.xlsx"), makeZip({
      "xl/workbook.xml": workbook,
      "xl/worksheets/sheet1.xml": sheet,
      "xl/sharedStrings.xml": shared,
    }));
    const r = await read_doc.run({ path: "sample.xlsx" }, ctx(dir));
    expect(r.ok).toBe(true);
    expect(r.output).toContain("名称\t价格");
    expect(r.output).toContain("名称\t42");
    expect(r.output).toContain("[read_doc] xlsx");
  });

  it("xlsx：不静默丢第 51 列或第 301 字符，并按稀疏列位置补空单元格", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const fiftyOne = Array.from({ length: 51 }, (_, i) =>
      `<c r="${columnName(i + 1)}1" t="inlineStr"><is><t>col-${String(i + 1)}</t></is></c>`).join("");
    const long = "x".repeat(350) + "-tail-301";
    const sheet =
      `<worksheet><sheetData><row r="1">${fiftyOne}</row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>${long}</t></is></c>` +
      `<c r="C2" t="inlineStr"><is><t>sparse-c</t></is></c></row></sheetData></worksheet>`;
    await writeFile(join(dir, "wide.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": sheet,
    }));

    const result = await read_doc.run({ path: "wide.xlsx" }, ctx(dir));
    expect(result.output).toContain("col-51");
    expect(result.output).toContain("-tail-301");
    expect(result.output).toContain("sparse-c");
    const secondRow = result.output.split("\n").find((line) => line.includes("-tail-301")) ?? "";
    expect(secondRow, "A2 与 C2 之间必须留出空的 B2 列").toContain("\t\tsparse-c");
    expect(readDocStatus(result.output).documentComplete).toBe(true);
  });

  it("xlsx：单行展开有安全上限，但 20K 以上的正常长单元格仍可列续读", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const long = "z".repeat(25_000);
    await writeFile(join(dir, "long-cell.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml":
        `<worksheet><sheetData><row><c t="inlineStr"><is><t>${long}</t></is></c></row></sheetData></worksheet>`,
    }));
    const longResult = await read_doc.run({ path: "long-cell.xlsx" }, ctx(dir));
    const longStatus = readDocStatus(longResult.output);
    expect(longResult.output.length).toBeLessThanOrEqual(20_000);
    expect(longStatus).toMatchObject({ complete: false, offset: 1, column: 1, totalLines: 1 });
    expect(longStatus.next?.column).toBeGreaterThan(1);
    expectAdvancingNext(longStatus);

    const repeated = "q".repeat(1024);
    const references = Array.from({ length: 201 }, () => '<c t="s"><v>0</v></c>').join("");
    await writeFile(join(dir, "expanded-row.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row>${references}</row></sheetData></worksheet>`,
      "xl/sharedStrings.xml": `<sst><si><t>${repeated}</t></si></sst>`,
    }));
    await expect(read_doc.run({ path: "expanded-row.xlsx" }, ctx(dir)))
      .rejects.toThrow("单行展开超过 200000 字符安全上限");
  });

  it("xlsx：很大 r 值按行记录顺序分页，不展开成数十万空行", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    await writeFile(join(dir, "large-row-id.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1048576"><c r="A1048576"><v>last-excel-row</v></c></row></sheetData></worksheet>',
    }));
    const result = await read_doc.run({ path: "large-row-id.xlsx" }, ctx(dir));
    expect(result.output).toContain("last-excel-row");
    expect(readDocStatus(result.output)).toMatchObject({
      complete: true,
      documentComplete: true,
      deliveredLines: 1,
      totalLines: 1,
      next: null,
    });
  });

  it("xlsx：行记录数不靠 Math.max 展开，超多行仍按 500 行游标续读", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const rows = "<row/>".repeat(20_000) + "<row><c><v>tail-20001</v></c></row>";
    await writeFile(join(dir, "many-empty-rows.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    }));
    const result = await read_doc.run({ path: "many-empty-rows.xlsx" }, ctx(dir));
    expect(readDocStatus(result.output)).toMatchObject({
      complete: false,
      deliveredLines: 500,
      totalLines: 20_001,
      next: { path: "many-empty-rows.xlsx", offset: 501 },
    });
  });

  it("zip 成员使用了不支持的压缩方式时点名", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    await writeFile(join(dir, "bad.zip"), makeZip({ "word/document.xml": "<x/>" }, false, 9));
    await expect(read_doc.run({ path: "bad.zip" }, ctx(dir))).rejects.toThrow(/不支持的压缩方式/);
  });

  it("按工作簿顺序读取首个标签，路径取其关系目标", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const sheet = (value: string) => `<worksheet><sheetData><row><c t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`;
    await writeFile(join(dir, "reordered.xlsx"), makeZip({
      "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name='First' r:id='rId2'/><sheet name='Second' r:id='rId1'/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>`,
      "xl/worksheets/sheet1.xml": sheet("second-tab-value"),
      "xl/worksheets/sheet2.xml": sheet("first-tab-value"),
    }));
    const result = await read_doc.run({ path: "reordered.xlsx" }, ctx(dir));
    expect(result.output).toContain("first-tab-value");
    expect(result.output).not.toContain("second-tab-value");
  });

  it("限制正文解压大小，同时跳过无关的压缩媒体", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const large = "x".repeat(9 * 1024 * 1024);
    await writeFile(join(dir, "expanded.docx"), makeZip({ "word/document.xml": `<w:p>${large}</w:p>` }, true));
    await expect(read_doc.run({ path: "expanded.docx" }, ctx(dir))).rejects.toThrow(/解压.*上限/);
    await writeFile(join(dir, "media.docx"), makeZip({
      "word/document.xml": "<w:p>正文</w:p>",
      "word/media/image.bin": large,
    }, true));
    await expect(read_doc.run({ path: "media.docx" }, ctx(dir))).resolves.toMatchObject({
      ok: true, output: expect.stringContaining("正文"),
    });
  });

  it("500 行显式读完，501 行显式未读完且下一跳读到末行", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const makeRows = (count: number) => Array.from({ length: count }, (_, i) =>
      `<row r="${String(i + 1)}"><c><v>${String(i + 1)}</v></c></row>`).join("");
    const workbook = "<workbook/>";
    await writeFile(join(dir, "exact.xlsx"), makeZip({
      "xl/workbook.xml": workbook,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${makeRows(500)}</sheetData></worksheet>`,
    }));
    const exact = await read_doc.run({ path: "exact.xlsx" }, ctx(dir));
    const exactStatus = readDocStatus(exact.output);
    expect(exactStatus).toMatchObject({
      complete: true,
      documentComplete: true,
      deliveredLines: 500,
      totalLines: 500,
      next: null,
    });

    await writeFile(join(dir, "big.xlsx"), makeZip({
      "xl/workbook.xml": workbook,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${makeRows(501)}</sheetData></worksheet>`,
    }));
    const first = await read_doc.run({ path: "big.xlsx" }, ctx(dir));
    const firstStatus = readDocStatus(first.output);
    expect(first.output).toContain("行数超 500");
    expect(firstStatus).toMatchObject({
      complete: false,
      documentComplete: false,
      deliveredLines: 500,
      totalLines: 501,
      next: { path: "big.xlsx", offset: 501 },
    });
    expect(first.output).toContain('"offset":501');

    const last = await read_doc.run(firstStatus.next!, ctx(dir));
    const lastStatus = readDocStatus(last.output);
    expect(last.output).toContain("501");
    expect(lastStatus).toMatchObject({
      complete: true,
      documentComplete: false,
      offset: 501,
      deliveredLines: 1,
      totalLines: 501,
      next: null,
    });
    expect(last.output).toContain("没有从第 1 行开始");
  });

  it("多 sheet：旧 path-only 调用仍读首表，同时显式给出表名和下一表入口", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const sheet = (value: string) => `<worksheet><sheetData><row><c t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`;
    await writeFile(join(dir, "multi.xlsx"), makeZip({
      "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" r:id="rId1"/><sheet name="Second" r:id="rId2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/><Relationship Id="rId2" Target="worksheets/sheet2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>`,
      "xl/worksheets/sheet1.xml": sheet("first-tab-value"),
      "xl/worksheets/sheet2.xml": sheet("second-tab-value"),
    }));

    const first = await read_doc.run({ path: "multi.xlsx" }, ctx(dir));
    const firstStatus = readDocStatus(first.output) as ReadDocStatus & {
      sheet: string;
      sheetCount: number;
      sheets: string[];
    };
    expect(first.output).toContain("first-tab-value");
    expect(first.output).not.toContain("second-tab-value");
    expect(firstStatus).toMatchObject({
      complete: true,
      documentComplete: false,
      sheet: "First",
      sheetCount: 2,
      sheets: ["First", "Second"],
      next: { path: "multi.xlsx", sheet: "Second", offset: 1 },
    });

    const second = await read_doc.run(firstStatus.next!, ctx(dir));
    const secondStatus = readDocStatus(second.output) as ReadDocStatus & { sheet: string };
    expect(second.output).toContain("second-tab-value");
    expect(secondStatus).toMatchObject({
      complete: true,
      documentComplete: false,
      sheet: "Second",
      next: null,
    });
    expect(second.output).toContain("不能据此认定整本已读完");
  });

  it("多 sheet：空首表自动跳过，后续有数据工作表仍可读", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    await writeFile(join(dir, "empty-first.xlsx"), makeZip({
      "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Empty" r:id="rId1"/><sheet name="Data" r:id="rId2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/><Relationship Id="rId2" Target="worksheets/sheet2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>`,
      "xl/worksheets/sheet1.xml": "<worksheet><sheetData/></worksheet>",
      "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row><c t="inlineStr"><is><t>after-empty</t></is></c></row></sheetData></worksheet>',
    }));
    const result = await read_doc.run({ path: "empty-first.xlsx" }, ctx(dir));
    expect(result.output).toContain("after-empty");
    expect(readDocStatus(result.output)).toMatchObject({
      complete: true,
      documentComplete: false,
      sheet: "Data",
      sheetIndex: 2,
      skippedEmptySheets: ["Empty"],
      next: null,
    });
  });

  it("xlsx：offset>1 的末页只说明本段到末行，不声称整份完整", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    await writeFile(join(dir, "offset-tail.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row><c><v>one</v></c></row><row><c><v>two</v></c></row></sheetData></worksheet>",
    }));
    const result = await read_doc.run({ path: "offset-tail.xlsx", offset: 2 }, ctx(dir));
    expect(result.output).toContain("two");
    expect(result.output).toContain("没有从第 1 行开始");
    expect(readDocStatus(result.output)).toMatchObject({
      complete: true,
      documentComplete: false,
      offset: 2,
      next: null,
    });
  });

  it("空行计入分页，501 行末行即使为空也能被显式续读到", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const rows = Array.from({ length: 500 }, (_, i) =>
      `<row r="${String(i + 1)}"><c><v>${String(i + 1)}</v></c></row>`).join("")
      + '<row r="501"/>';
    await writeFile(join(dir, "blank-tail.xlsx"), makeZip({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    }));
    const first = await read_doc.run({ path: "blank-tail.xlsx" }, ctx(dir));
    const firstStatus = readDocStatus(first.output);
    expect(firstStatus).toMatchObject({
      complete: false,
      deliveredLines: 500,
      totalLines: 501,
      next: { path: "blank-tail.xlsx", offset: 501 },
    });
    const last = await read_doc.run(firstStatus.next!, ctx(dir));
    expect(readDocStatus(last.output)).toMatchObject({
      complete: true,
      offset: 501,
      deliveredLines: 1,
      totalLines: 501,
      next: null,
    });
  });

  it("超长行按列续读，不让单行撑爆总预算或把后续行误报成已读", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const long = "x".repeat(25_000);
    await writeFile(join(dir, "long.docx"), makeZip({
      "word/document.xml": `<w:document><w:body><w:p><w:t>${long}</w:t></w:p><w:p><w:t>tail-marker</w:t></w:p></w:body></w:document>`,
    }));

    let result = await read_doc.run({ path: "long.docx" }, ctx(dir));
    let status = readDocStatus(result.output);
    expect(result.output.length).toBeLessThanOrEqual(20_000);
    expect(status).toMatchObject({
      complete: false,
      offset: 1,
      totalLines: 2,
    });
    expect(status.column).toBe(1);
    expect(status.next).toMatchObject({ path: "long.docx", offset: 1 });
    expect(status.next?.column).toBeGreaterThan(1);
    expect(result.output).toContain("字符总输出预算交付到");
    expectAdvancingNext(status);

    let sawTail = result.output.includes("tail-marker");
    for (let page = 0; page < 4 && !status.complete; page++) {
      result = await read_doc.run(status.next!, ctx(dir));
      status = readDocStatus(result.output);
      expect(result.output.length).toBeLessThanOrEqual(20_000);
      expectAdvancingNext(status);
      sawTail ||= result.output.includes("tail-marker");
    }
    expect(status.complete, "按 next 连续读取必须在有限页内到达末行").toBe(true);
    expect(status.documentComplete, "从长行中段续读到达末行，不等于整份从第 1 行读全").toBe(false);
    expect(result.output).toContain("不能据此认定整份已读完");
    expect(sawTail).toBe(true);
  });

  it("超长 emoji 行跨页时不切开代理对，且每一跳都严格前进", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const emojiLine = "😀".repeat(12_000);
    await writeFile(join(dir, "emoji.docx"), makeZip({
      "word/document.xml": `<w:document><w:body><w:p><w:t>${emojiLine}</w:t></w:p><w:p><w:t>emoji-tail</w:t></w:p></w:body></w:document>`,
    }));

    let result = await read_doc.run({ path: "emoji.docx" }, ctx(dir));
    let status = readDocStatus(result.output);
    let sawTail = result.output.includes("emoji-tail");
    for (let page = 0; page < 4; page++) {
      expect(hasUnpairedSurrogate(result.output), "分页输出不得切开 emoji 的 UTF-16 代理对").toBe(false);
      if (!status.complete) {
        expect((status.next?.column ?? 0) % 2, "emoji 行续读必须落在完整代理对的起点").toBe(1);
      }
      expectAdvancingNext(status);
      if (status.complete) break;
      result = await read_doc.run(status.next!, ctx(dir));
      status = readDocStatus(result.output);
      sawTail ||= result.output.includes("emoji-tail");
    }
    expect(status.complete, "emoji 长行必须在有限页内读完").toBe(true);
    expect(sawTail).toBe(true);
  });
});

describe("read_doc pdf", () => {
  it("限制累计解压大小，超限时给出明确错误", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const content = deflateSync("BT (hello) Tj ET" + " ".repeat(6 * 1024 * 1024));
    const stream = Buffer.concat([
      Buffer.from(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`),
      content,
      Buffer.from("\nendstream\n"),
    ]);
    await writeFile(join(dir, "expanded.pdf"), Buffer.concat([Buffer.from("%PDF-1.4\n"), stream, stream, stream]));
    await expect(read_doc.run({ path: "expanded.pdf" }, ctx(dir))).rejects.toThrow(/解压.*上限/);
  });

  it("未压缩内容流：Tj 文本 + TD 行界 + 转义与八进制", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    // 内容流：两行文本；第一行含 \( \) 转义，第二行含八进制 \101（=A）。
    const content = "BT (first \\(paren\\) line) Tj TD (octal \\101 tail) Tj ET";
    const pdf = "%PDF-1.4\n1 0 obj\n<< /Length " + String(content.length) + " >>\nstream\n" + content + "\nendstream\nendobj\n%%EOF";
    await writeFile(join(dir, "sample.pdf"), pdf, "latin1");
    const r = await read_doc.run({ path: "sample.pdf" }, ctx(dir));
    expect(r.ok).toBe(true);
    expect(r.output).toContain("first (paren) line");
    expect(r.output).toContain("octal A tail");
  });

  it("扫描件（无文本层）明说；加密 pdf 拒；不是文档拒", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    const imageOnly = "%PDF-1.4\n1 0 obj\n<< /Length 8 >>\nstream\nrawbytes\nendstream\nendobj\n%%EOF";
    await writeFile(join(dir, "scan.pdf"), imageOnly, "latin1");
    const scan = await read_doc.run({ path: "scan.pdf" }, ctx(dir));
    expect(scan.ok).toBe(false);
    expect(scan.output).toContain("没有可提取的文本层");
    await writeFile(join(dir, "locked.pdf"), "%PDF-1.4\n/Encrypt\n%%EOF", "latin1");
    await expect(read_doc.run({ path: "locked.pdf" }, ctx(dir))).rejects.toThrow(/加密 PDF/);
    // 证人钉到函数本体：「先解除加密再读」这句可行动出口住在 extractPdfText 的入口闸
    // （2026-11-07 承诺清单账，台账第 1040 页）。
    expect(() => extractPdfText(Buffer.from("%PDF-1.4\n/Encrypt\n%%EOF", "latin1"))).toThrow(/先解除加密再读/);
    await writeFile(join(dir, "notes.txt"), "plain");
    await expect(read_doc.run({ path: "notes.txt" }, ctx(dir))).rejects.toBeInstanceOf(ToolError);
  });
});

describe("read_doc 边界", () => {
  it("缺 path/文件不存在/是目录，各有可行动文案", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-doc-"));
    dirs.push(dir);
    await expect(read_doc.run({}, ctx(dir))).rejects.toThrow(/path 参数必须是非空字符串/);
    await expect(read_doc.run({ path: "nope.pdf" }, ctx(dir))).rejects.toThrow(/文件不存在/);
    await mkdir(join(dir, "sub"));
    await expect(read_doc.run({ path: "sub" }, ctx(dir))).rejects.toThrow(/是目录不是文件/);
    // zip 但非 Office：明说支持面
    await writeFile(join(dir, "archive.zip"), makeZip({ "readme.txt": "hello" }));
    await expect(read_doc.run({ path: "archive.zip" }, ctx(dir))).rejects.toThrow(/不是 docx\/xlsx/);
  });
});
