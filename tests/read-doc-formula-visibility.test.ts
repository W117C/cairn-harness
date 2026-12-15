import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { read_doc } from "../src/tools/read_doc";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function makeZip(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const plain = Buffer.from(content, "utf8");
    const data = deflateRawSync(plain);
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, directory, end]);
}

async function readWorksheet(
  worksheet: string,
  extras: Record<string, string> = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "read-doc-formula-"));
  dirs.push(dir);
  await writeFile(join(dir, "formula.xlsx"), makeZip({
    "xl/workbook.xml": "<workbook/>",
    "xl/worksheets/sheet1.xml": worksheet,
    ...extras,
  }));
  const result = await read_doc.run({ path: "formula.xlsx" }, { workspace: dir });
  return result.output;
}

describe("read_doc xlsx 公式可见性", () => {
  it("空缓存公式显示原文，并明确标注未计算", async () => {
    const output = await readWorksheet(
      `<worksheet><sheetData>
        <row r="4"><c r="B4"><f>B1-B2</f><v></v></c></row>
        <row r="7"><c r="B7"><f>B4-B5</f><v></v></c></row>
      </sheetData></worksheet>`,
    );
    const row7 = output.split("\n").find((line) => line.trim() === "=B4-B5 [公式未计算；无缓存]");
    expect(row7?.trim()).toBe("=B4-B5 [公式未计算；无缓存]");
  });

  it("有缓存时同时显示公式和缓存状态，错误缓存不冒充结果", async () => {
    const output = await readWorksheet(
      `<worksheet><sheetData><row r="1">
        <c r="A1" t="e"><f>1/0</f><v>#DIV/0!</v></c>
        <c r="B1"><f>SUM(C1:C2)</f><v>3</v></c>
        <c r="C1" t="str"><f>IF(1=1,&quot;ok&quot;,&quot;no&quot;)</f><v>ok</v></c>
      </row></sheetData></worksheet>`,
    );
    expect(output).toContain("=1/0 [公式未计算；缓存错误=#DIV/0!，未核验]");
    expect(output).toContain("=SUM(C1:C2) [公式未计算；缓存值=3，未核验]");
    expect(output).toContain('=IF(1=1,"ok","no") [公式未计算；缓存值=ok，未核验]');
  });

  it("支持转义、self-closing/shared 公式和空公式", async () => {
    const output = await readWorksheet(
      `<worksheet><sheetData>
        <row r="1">
          <c r="A1"><f t="shared" ref="A1:A2" si="0">IF(B1&lt;2,&quot;x&quot;,&quot;y&quot;)</f><v></v></c>
          <c r="B1"><f/></c>
        </row>
        <row r="2"><c r="A2"><f t="shared" si="0"/><v>7</v></c></row>
      </sheetData></worksheet>`,
    );
    expect(output).toContain('=IF(B1<2,"x","y") [公式未计算；无缓存]');
    const sharedRow = output.split("\n").find((line) => line.startsWith("共享公式"));
    expect(sharedRow).toBe("共享公式 si=0，未展开 [公式未计算；缓存值=7，未核验]");
    expect(sharedRow).not.toContain("IF(");
    expect(output).toContain("[空公式] [公式未计算；无缓存]");
  });

  it("公式和缓存中的换行字符规范为空格", async () => {
    const output = await readWorksheet(
      `<worksheet><sheetData><row r="1">
        <c r="A1"><f>SUM(\rA1:A2)</f><v>3\r4</v></c>
      </row></sheetData></worksheet>`,
    );
    expect(output).toContain("=SUM( A1:A2) [公式未计算；缓存值=3 4，未核验]");
    expect(output).not.toContain("\r");
  });

  it("非公式单元格保持原输出", async () => {
    const output = await readWorksheet(
      `<worksheet><sheetData><row r="1">
        <c r="A1" t="inlineStr"><is><t>普通</t></is></c>
        <c r="B1"><v>42</v></c>
        <c r="C1" t="s"><v>0</v></c>
      </row></sheetData></worksheet>`,
      {
        "xl/sharedStrings.xml": "<sst><si><t>共享</t></si></sst>",
      },
    );
    expect(output.split("\n").find((line) => line.startsWith("普通\t42\t共享"))).toBeDefined();
  });

  it("超长公式仍受单行安全上限约束", async () => {
    const formula = "A".repeat(200_001);
    await expect(readWorksheet(
      `<worksheet><sheetData><row r="1"><c r="A1"><f>${formula}</f><v></v></c></row></sheetData></worksheet>`,
    )).rejects.toThrow(/xlsx 单行展开超过 200000 字符安全上限/);
  });
});
