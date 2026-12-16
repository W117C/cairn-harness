import { deflateRawSync, inflateRawSync } from "node:zlib";

// ---- CRC-32 (zero external dependencies) ----
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 22 && buf[0] === 0x50 && buf[1] === 0x4b;
}

// ---- ZIP Builder & Parser (stored + deflate, compatible with src/tools/read_doc.ts & standard Office) ----
export interface ZipBuildOptions {
  compress?: boolean;
}

export function buildZip(
  entries: Record<string, string | Buffer> | ReadonlyArray<{ name: string; content: string | Buffer }>,
  options: ZipBuildOptions = {},
): Buffer {
  const compress = options.compress ?? true;
  const list = Array.isArray(entries)
    ? entries
    : Object.entries(entries).map(([name, content]) => ({ name, content }));

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const item of list) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const plain = typeof item.content === "string" ? Buffer.from(item.content, "utf8") : item.content;
    const sum = crc32(plain);
    const deflated = compress ? deflateRawSync(plain) : plain;
    const useDeflate = compress && deflated.length < plain.length;
    const data = useDeflate ? deflated : plain;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x5421, 12); // mod date
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(list.length, 8);
  eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cd, eocd]);
}

export function parseZip(buf: Buffer): Map<string, Buffer> {
  if (!isZipBuffer(buf)) {
    throw new Error("Invalid ZIP archive: missing PK signature");
  }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66 * 1024); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error("Invalid ZIP archive: EOCD not found");
  }
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) {
    throw new Error("Invalid ZIP archive: central directory out of bounds");
  }

  const out = new Map<string, Buffer>();
  let p = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdEnd || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error("Invalid ZIP archive: bad central directory entry");
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const expandedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cdEnd) {
      throw new Error("Invalid ZIP archive: entry metadata out of bounds");
    }
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: bad local header for ${name}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > cdOffset) {
      throw new Error(`Invalid ZIP archive: member payload out of bounds (${name})`);
    }
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(1, expandedSize + 1024, 16 * 1024 * 1024) });
    } else {
      throw new Error(`Unsupported ZIP compression method ${String(method)} for ${name}`);
    }
    out.set(name, data);
    p = next;
  }
  return out;
}

// ---- XML Helpers ----
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(tag: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of tag.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    map.set(m[1]!, decodeEntities(m[2] ?? m[3] ?? ""));
  }
  return map;
}

function parseRels(xml: string | undefined): Map<string, { target: string; type?: string }> {
  const map = new Map<string, { target: string; type?: string }>();
  if (!xml) return map;
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(m[1] ?? "");
    const id = attrs.get("Id");
    const target = attrs.get("Target");
    if (id && target) {
      map.set(id, { target, type: attrs.get("Type") });
    }
  }
  return map;
}

function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (baseDir ? `${baseDir}/${target}` : target).split("/");
  const stack: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

export function xlsxColumnLetter(index1Based: number): string {
  let v = index1Based;
  let out = "";
  while (v > 0) {
    v -= 1;
    out = String.fromCharCode(65 + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
}

function xlsxColumnIndex(ref: string | undefined): number | undefined {
  const letters = ref?.match(/^([A-Z]+)/i)?.[1]?.toUpperCase();
  if (!letters) return undefined;
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col;
}

// ---- XLSX Builder & Parser ----
export type XlsxCellInput =
  | string
  | number
  | boolean
  | null
  | undefined
  | {
      formula: string;
      value?: number | string | null;
      error?: string;
    };

export interface XlsxSheetInput {
  name: string;
  rows: ReadonlyArray<ReadonlyArray<XlsxCellInput>>;
}

export interface ParsedXlsxCell {
  ref: string;
  row: number;
  col: number;
  value: string | number | boolean | null;
  formula?: string;
  cachedValue?: string;
  rawType?: string;
}

export interface ParsedXlsxSheet {
  name: string;
  rows: ParsedXlsxCell[][];
  formulas: string[];
}

export interface ParsedXlsx {
  sheets: ParsedXlsxSheet[];
}

export function buildXlsx(sheets: readonly XlsxSheetInput[], options: ZipBuildOptions = {}): Buffer {
  if (sheets.length === 0) {
    throw new Error("buildXlsx requires at least one sheet");
  }

  const files: Record<string, string> = {};
  const sheetOverrides = sheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${String(idx + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");

  files["[Content_Types].xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    sheetOverrides +
    `</Types>`;

  files["_rels/.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const sheetTags = sheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${String(idx + 1)}" r:id="rId${String(idx + 1)}"/>`,
    )
    .join("");

  files["xl/workbook.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${sheetTags}</sheets>` +
    `</workbook>`;

  const wbRels = sheets
    .map(
      (_s, idx) =>
        `<Relationship Id="rId${String(idx + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${String(idx + 1)}.xml"/>`,
    )
    .join("");

  files["xl/_rels/workbook.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    wbRels +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  files["xl/styles.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
    `<borders count="1"><border/></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
    `</styleSheet>`;

  sheets.forEach((sheet, idx) => {
    const rowXmls: string[] = [];
    sheet.rows.forEach((row, rIdx) => {
      const rowNum = rIdx + 1;
      const cellXmls: string[] = [];
      row.forEach((cell, cIdx) => {
        if (cell === null || cell === undefined) return;
        const ref = `${xlsxColumnLetter(cIdx + 1)}${String(rowNum)}`;
        if (typeof cell === "number") {
          if (Number.isFinite(cell)) {
            cellXmls.push(`<c r="${ref}"><v>${String(cell)}</v></c>`);
          }
        } else if (typeof cell === "boolean") {
          cellXmls.push(`<c r="${ref}" t="b"><v>${cell ? "1" : "0"}</v></c>`);
        } else if (typeof cell === "string") {
          cellXmls.push(
            `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`,
          );
        } else if (typeof cell === "object" && "formula" in cell) {
          const cleanFormula = cell.formula.startsWith("=") ? cell.formula.slice(1) : cell.formula;
          if (cell.error !== undefined) {
            cellXmls.push(
              `<c r="${ref}" t="e"><f>${escapeXml(cleanFormula)}</f><v>${escapeXml(cell.error)}</v></c>`,
            );
          } else if (typeof cell.value === "number" && Number.isFinite(cell.value)) {
            cellXmls.push(
              `<c r="${ref}"><f>${escapeXml(cleanFormula)}</f><v>${String(cell.value)}</v></c>`,
            );
          } else if (typeof cell.value === "string") {
            cellXmls.push(
              `<c r="${ref}" t="str"><f>${escapeXml(cleanFormula)}</f><v>${escapeXml(cell.value)}</v></c>`,
            );
          } else {
            cellXmls.push(`<c r="${ref}"><f>${escapeXml(cleanFormula)}</f></c>`);
          }
        }
      });
      rowXmls.push(`<row r="${String(rowNum)}">${cellXmls.join("")}</row>`);
    });

    files[`xl/worksheets/sheet${String(idx + 1)}.xml`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetData>${rowXmls.join("")}</sheetData>` +
      `</worksheet>`;
  });

  return buildZip(files, options);
}

export function parseXlsx(buf: Buffer): ParsedXlsx {
  const entries = parseZip(buf);
  const workbookBuf = entries.get("xl/workbook.xml");
  if (!workbookBuf) {
    throw new Error("Invalid XLSX: missing xl/workbook.xml");
  }
  const workbookXml = workbookBuf.toString("utf8");
  const rels = parseRels(entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8"));

  const sharedStrings: string[] = [];
  const sharedBuf = entries.get("xl/sharedStrings.xml");
  if (sharedBuf) {
    const sharedXml = sharedBuf.toString("utf8");
    for (const m of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const parts: string[] = [];
      for (const t of m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeEntities(t[1] ?? ""));
      }
      sharedStrings.push(parts.join(""));
    }
  }

  const sheetTags = [...workbookXml.matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*?)\/?>/g)];
  const sheets: ParsedXlsxSheet[] = [];

  sheetTags.forEach((m, index) => {
    const attrs = parseAttributes(m[1] ?? "");
    const name = attrs.get("name") ?? `Sheet${String(index + 1)}`;
    const rId = attrs.get("r:id") ?? [...attrs.entries()].find(([k]) => k.endsWith(":id"))?.[1];
    let path = `xl/worksheets/sheet${String(index + 1)}.xml`;
    if (rId && rels.has(rId)) {
      path = resolveZipPath("xl", rels.get(rId)!.target);
    }
    const sheetBuf = entries.get(path);
    if (!sheetBuf) {
      throw new Error(`Invalid XLSX: missing worksheet ${path}`);
    }
    const sheetXml = sheetBuf.toString("utf8");
    const rows: ParsedXlsxCell[][] = [];
    const formulas: string[] = [];

    for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowAttrs = parseAttributes(rowMatch[1] ?? "");
      const rowNum = Number(rowAttrs.get("r") ?? rows.length + 1);
      const rowBody = rowMatch[2] ?? "";
      const rowCells: ParsedXlsxCell[] = [];
      let nextCol = 1;

      for (const cellMatch of rowBody.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cellAttrs = parseAttributes(cellMatch[1] ?? "");
        const cellBody = cellMatch[2] ?? "";
        const ref = cellAttrs.get("r") ?? `${xlsxColumnLetter(nextCol)}${String(rowNum)}`;
        const col = xlsxColumnIndex(ref) ?? nextCol;
        const rawType = cellAttrs.get("t") ?? "";

        const fMatch = cellBody.match(/<f\b[^>]*>([\s\S]*?)<\/f>/);
        const formula = fMatch ? decodeEntities(fMatch[1] ?? "").trim() : undefined;
        if (formula !== undefined && formula !== "") {
          formulas.push(formula);
        }

        const vMatch = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeEntities(vMatch[1] ?? "") : undefined;

        let value: string | number | boolean | null = null;
        if (rawType === "s" && rawV !== undefined) {
          value = sharedStrings[Number(rawV)] ?? "";
        } else if (rawType === "inlineStr") {
          const parts: string[] = [];
          for (const t of cellBody.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
            parts.push(decodeEntities(t[1] ?? ""));
          }
          value = parts.join("");
        } else if (rawType === "b" && rawV !== undefined) {
          value = rawV === "1" || rawV.toLowerCase() === "true";
        } else if ((rawType === "str" || rawType === "e") && rawV !== undefined) {
          value = rawV;
        } else if (rawV !== undefined && rawV !== "") {
          const num = Number(rawV);
          value = Number.isFinite(num) ? num : rawV;
        }

        while (rowCells.length < col - 1) {
          const padCol = rowCells.length + 1;
          rowCells.push({
            ref: `${xlsxColumnLetter(padCol)}${String(rowNum)}`,
            row: rowNum,
            col: padCol,
            value: null,
          });
        }
        rowCells[col - 1] = {
          ref,
          row: rowNum,
          col,
          value,
          ...(formula !== undefined ? { formula } : {}),
          ...(rawV !== undefined ? { cachedValue: rawV } : {}),
          ...(rawType !== "" ? { rawType } : {}),
        };
        nextCol = Math.max(nextCol, col + 1);
      }
      rows.push(rowCells);
    }

    sheets.push({ name, rows, formulas });
  });

  return { sheets };
}

// ---- PPTX Builder & Parser ----
export interface PptxSlideInput {
  title: string;
  body?: ReadonlyArray<string>;
  shapes?: ReadonlyArray<{ text: string; kind?: "rect" | "roundRect" }>;
  notes?: string;
}

export interface PptxBuildOptions extends ZipBuildOptions {
  aspectRatio?: "16:9" | "4:3";
}

export interface ParsedPptxSlide {
  index: number;
  texts: string[];
  shapeCount: number;
  imageCount: number;
  notes: string;
}

export interface ParsedPptx {
  slideSize: { cx: number; cy: number } | null;
  slides: ParsedPptxSlide[];
}

export function buildPptx(slides: readonly PptxSlideInput[], options: PptxBuildOptions = {}): Buffer {
  if (slides.length === 0) {
    throw new Error("buildPptx requires at least one slide");
  }
  const ratio = options.aspectRatio ?? "16:9";
  const cx = ratio === "16:9" ? 12192000 : 9144000;
  const cy = ratio === "16:9" ? 6858000 : 6858000;

  const files: Record<string, string> = {};
  const overrides: string[] = [
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`,
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>`,
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`,
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`,
  ];

  slides.forEach((s, idx) => {
    const n = idx + 1;
    overrides.push(
      `<Override PartName="/ppt/slides/slide${String(n)}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
    if (s.notes !== undefined && s.notes.trim() !== "") {
      overrides.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${String(n)}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
    }
  });

  files["[Content_Types].xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    overrides.join("") +
    `</Types>`;

  files["_rels/.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
    `</Relationships>`;

  const sldIdLst = slides
    .map((_s, idx) => `<p:sldId id="${String(256 + idx)}" r:id="rId${String(idx + 2)}"/>`)
    .join("");

  files["ppt/presentation.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${sldIdLst}</p:sldIdLst>` +
    `<p:sldSz cx="${String(cx)}" cy="${String(cy)}" type="${ratio === "16:9" ? "screen16x9" : "screen4x3"}"/>` +
    `<p:notesSz cx="6858000" cy="9144000"/>` +
    `</p:presentation>`;

  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    ...slides.map(
      (_s, idx) =>
        `<Relationship Id="rId${String(idx + 2)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${String(idx + 1)}.xml"/>`,
    ),
    `<Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`,
  ].join("");

  files["ppt/_rels/presentation.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`;

  files["ppt/theme/theme1.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="CairnClean"><a:themeElements><a:clrScheme name="Cairn"><a:dk1><a:srgbClr val="111827"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="059669"/></a:accent2><a:accent3><a:srgbClr val="D97706"/></a:accent3><a:accent4><a:srgbClr val="DC2626"/></a:accent4><a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="0891B2"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="Cairn"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Cairn"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

  files["ppt/slideMasters/slideMaster1.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
    `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
    `</p:sldMaster>`;

  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `</Relationships>`;

  files["ppt/slideLayouts/slideLayout1.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="titleAndObj">` +
    `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
    `</p:sldLayout>`;

  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
    `</Relationships>`;

  const makeTextShape = (
    id: number,
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    lines: readonly string[],
    geom: "rect" | "roundRect" = "rect",
  ) => {
    const paragraphs = lines
      .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join("");
    return (
      `<p:sp>` +
      `<p:nvSpPr><p:cNvPr id="${String(id)}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
      `<p:spPr><a:xfrm><a:off x="${String(x)}" y="${String(y)}"/><a:ext cx="${String(w)}" cy="${String(h)}"/></a:xfrm><a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom></p:spPr>` +
      `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs || "<a:p/>"}</p:txBody>` +
      `</p:sp>`
    );
  };

  slides.forEach((slide, idx) => {
    const n = idx + 1;
    const shapesXml: string[] = [];
    let shapeId = 2;
    shapesXml.push(makeTextShape(shapeId++, "Title", 609600, 365760, cx - 1219200, 914400, [slide.title]));
    if (slide.body && slide.body.length > 0) {
      shapesXml.push(
        makeTextShape(shapeId++, "Body", 609600, 1463040, cx - 1219200, cy - 2000000, slide.body),
      );
    }
    if (slide.shapes) {
      slide.shapes.forEach((sh, sIdx) => {
        shapesXml.push(
          makeTextShape(
            shapeId++,
            `Shape ${String(sIdx + 1)}`,
            609600 + sIdx * 2400000,
            cy - 1400000,
            2200000,
            700000,
            [sh.text],
            sh.kind ?? "roundRect",
          ),
        );
      });
    }

    files[`ppt/slides/slide${String(n)}.xml`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree>` +
      `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
      shapesXml.join("") +
      `</p:spTree></p:cSld></p:sld>`;

    const slideRels: string[] = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
    ];
    if (slide.notes !== undefined && slide.notes.trim() !== "") {
      slideRels.push(
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${String(n)}.xml"/>`,
      );
      const noteParagraphs = slide.notes
        .split("\n")
        .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
        .join("");
      files[`ppt/notesSlides/notesSlide${String(n)}.xml`] =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${noteParagraphs}</p:txBody></p:sp>` +
        `</p:spTree></p:cSld></p:notes>`;
      files[`ppt/notesSlides/_rels/notesSlide${String(n)}.xml.rels`] =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${String(n)}.xml"/>` +
        `</Relationships>`;
    }

    files[`ppt/slides/_rels/slide${String(n)}.xml.rels`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join("")}</Relationships>`;
  });

  return buildZip(files, options);
}

export function parsePptx(buf: Buffer): ParsedPptx {
  const entries = parseZip(buf);
  const presBuf = entries.get("ppt/presentation.xml");
  if (!presBuf) {
    throw new Error("Invalid PPTX: missing ppt/presentation.xml");
  }
  const presXml = presBuf.toString("utf8");
  const sldSzMatch = presXml.match(/<p:sldSz\b([^>]*?)\/?>/);
  let slideSize: { cx: number; cy: number } | null = null;
  if (sldSzMatch) {
    const attrs = parseAttributes(sldSzMatch[1] ?? "");
    const cx = Number(attrs.get("cx"));
    const cy = Number(attrs.get("cy"));
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      slideSize = { cx, cy };
    }
  }

  const presRels = parseRels(entries.get("ppt/_rels/presentation.xml.rels")?.toString("utf8"));
  const slidePaths: string[] = [];
  for (const m of presXml.matchAll(/<p:sldId\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(m[1] ?? "");
    const rId = attrs.get("r:id") ?? [...attrs.entries()].find(([k]) => k.endsWith(":id"))?.[1];
    if (rId && presRels.has(rId)) {
      slidePaths.push(resolveZipPath("ppt", presRels.get(rId)!.target));
    }
  }
  if (slidePaths.length === 0) {
    const fallback = [...entries.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    slidePaths.push(...fallback);
  }

  const slides: ParsedPptxSlide[] = slidePaths.map((slidePath, idx) => {
    const slideBuf = entries.get(slidePath);
    if (!slideBuf) {
      throw new Error(`Invalid PPTX: missing ${slidePath}`);
    }
    const slideXml = slideBuf.toString("utf8");
    const shapeMatches = [...slideXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)];
    const imageCount = [...slideXml.matchAll(/<p:pic\b/g)].length;
    const texts: string[] = [];
    for (const t of slideXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
      const clean = decodeEntities(t[1] ?? "").trim();
      if (clean !== "") texts.push(clean);
    }

    let notes = "";
    const slideFile = slidePath.split("/").pop()!;
    const slideRelsPath = `ppt/slides/_rels/${slideFile}.rels`;
    const slideRels = parseRels(entries.get(slideRelsPath)?.toString("utf8"));
    for (const rel of slideRels.values()) {
      if (rel.type?.endsWith("/notesSlide") || rel.target.includes("notesSlide")) {
        const notesPath = resolveZipPath("ppt/slides", rel.target);
        const notesBuf = entries.get(notesPath);
        if (notesBuf) {
          const notesXml = notesBuf.toString("utf8");
          const parts: string[] = [];
          for (const t of notesXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
            const clean = decodeEntities(t[1] ?? "").trim();
            if (clean !== "") parts.push(clean);
          }
          notes = parts.join(" ");
        }
      }
    }

    return {
      index: idx + 1,
      texts,
      shapeCount: shapeMatches.length,
      imageCount,
      notes,
    };
  });

  return { slideSize, slides };
}

// ---- DOCX Builder & Parser ----
export type DocxBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "toc"; title?: string; entries?: ReadonlyArray<string> }
  | { type: "table"; rows: ReadonlyArray<ReadonlyArray<string>> };

export interface DocxBuildOptions extends ZipBuildOptions {
  footerPageNumbers?: boolean;
}

export interface ParsedDocx {
  headings: Array<{ level: number; text: string }>;
  hasToc: boolean;
  tables: string[][][];
  hasPageNumbers: boolean;
  paragraphs: string[];
  fullText: string;
}

export function buildDocx(blocks: readonly DocxBlock[], options: DocxBuildOptions = {}): Buffer {
  const footerPageNumbers = options.footerPageNumbers ?? true;
  const files: Record<string, string> = {};

  files["[Content_Types].xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    (footerPageNumbers
      ? `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`
      : "") +
    `</Types>`;

  files["_rels/.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;

  const docRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    ...(footerPageNumbers
      ? [
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
        ]
      : []),
  ].join("");

  files["word/_rels/document.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${docRels}</Relationships>`;

  files["word/styles.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/></w:style>` +
    `</w:styles>`;

  if (footerPageNumbers) {
    files["word/footer1.xml"] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr="PAGE"/><w:r><w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve"> PAGE </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p>` +
      `</w:ftr>`;
  }

  const bodyParts: string[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading${String(block.level)}"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(block.text)}</w:t></w:r></w:p>`,
      );
    } else if (block.type === "paragraph") {
      bodyParts.push(
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(block.text)}</w:t></w:r></w:p>`,
      );
    } else if (block.type === "toc") {
      const title = block.title ?? "目录";
      const entries =
        block.entries ??
        blocks
          .filter((b): b is Extract<DocxBlock, { type: "heading" }> => b.type === "heading")
          .map((h) => h.text);
      const entryParagraphs = entries
        .map((e) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(e)}</w:t></w:r></w:p>`)
        .join("");
      bodyParts.push(
        `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr>` +
          `<w:sdtContent>` +
          `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:p>` +
          `<w:p><w:fldSimple w:instr="TOC \\o &quot;1-3&quot; \\h \\z \\u"/></w:p>` +
          entryParagraphs +
          `</w:sdtContent></w:sdt>`,
      );
    } else if (block.type === "table") {
      const trs = block.rows
        .map((row) => {
          const tcs = row
            .map(
              (cell, cIdx) =>
                `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(cell)}${cIdx < row.length - 1 ? "\t" : ""}</w:t></w:r></w:p></w:tc>`,
            )
            .join("");
          return `<w:tr>${tcs}</w:tr>`;
        })
        .join("");
      bodyParts.push(`<w:tbl>${trs}</w:tbl>`);
    }
  }

  const sectPr = footerPageNumbers
    ? `<w:sectPr><w:footerReference w:type="default" r:id="rId2"/></w:sectPr>`
    : `<w:sectPr/>`;

  files["word/document.xml"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<w:body>${bodyParts.join("")}${sectPr}</w:body>` +
    `</w:document>`;

  return buildZip(files, options);
}

export function parseDocx(buf: Buffer): ParsedDocx {
  const entries = parseZip(buf);
  const docBuf = entries.get("word/document.xml");
  if (!docBuf) {
    throw new Error("Invalid DOCX: missing word/document.xml");
  }
  const docXml = docBuf.toString("utf8");

  const headings: Array<{ level: number; text: string }> = [];
  const paragraphs: string[] = [];

  for (const pMatch of docXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const body = pMatch[1] ?? "";
    const textParts: string[] = [];
    for (const t of body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
      textParts.push(decodeEntities(t[1] ?? ""));
    }
    const text = textParts.join("").trim();
    if (text !== "") paragraphs.push(text);

    const styleMatch = body.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
    const styleVal = styleMatch?.[1] ?? "";
    const hMatch = styleVal.match(/^Heading\s*([1-6])$/i) ?? styleVal.match(/^heading\s*([1-6])$/i);
    if (hMatch && text !== "") {
      headings.push({ level: Number(hMatch[1]), text });
    } else {
      const outlineMatch = body.match(/<w:outlineLvl\b[^>]*w:val="(\d+)"/);
      if (outlineMatch && text !== "") {
        headings.push({ level: Number(outlineMatch[1]) + 1, text });
      }
    }
  }

  const hasToc =
    /TOC\s+\\o|Table of Contents|<w:pStyle\b[^>]*w:val="TOCHeading"|<w:instrText[^>]*>\s*TOC\b/i.test(
      docXml,
    );

  const tables: string[][][] = [];
  for (const tblMatch of docXml.matchAll(/<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g)) {
    const rows: string[][] = [];
    for (const trMatch of (tblMatch[1] ?? "").matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
      const cells: string[] = [];
      for (const tcMatch of (trMatch[1] ?? "").matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
        const parts: string[] = [];
        for (const t of (tcMatch[1] ?? "").matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
          parts.push(decodeEntities(t[1] ?? ""));
        }
        cells.push(parts.join("").replace(/\t+/g, " ").trim());
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push(rows);
  }

  let hasPageNumbers = /\bw:instr="PAGE\b|<w:instrText[^>]*>\s*PAGE\b|<w:pgNum\b/i.test(docXml);
  if (!hasPageNumbers) {
    for (const [name, content] of entries.entries()) {
      if (/^word\/(footer|header)\d*\.xml$/.test(name)) {
        const xml = content.toString("utf8");
        if (/\bw:instr="PAGE\b|<w:instrText[^>]*>\s*PAGE\b|<w:pgNum\b/i.test(xml)) {
          hasPageNumbers = true;
          break;
        }
      }
    }
  }

  return {
    headings,
    hasToc,
    tables,
    hasPageNumbers,
    paragraphs,
    fullText: paragraphs.join("\n"),
  };
}
