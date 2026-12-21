// 文档读取（2026-11-06 业主「完善工具层」第二批）：pdf / docx / xlsx → 纯文本。
// **零新增依赖**：zip 容器（docx/xlsx）自写 central-directory 解析（stored + deflate 两法），
// deflate 走 node:zlib 内建；pdf 只做 best-effort 文本层提取（FlateDecode/裸内容流的
// Tj/TJ 操作符），扫描件/加密件失败时明说，不硬造。只读、不出网、路径闸与 read_file 同一口
// （resolveReadTarget：workspace 相对 + 本轮已批准的项目外附件 grant）。
// 诚实边界：复杂 pdf（CJK 编码子表、连字、多栏）提取不保证完整——输出带来源说明，
// 模型要保真时该知道去核对原文。
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { posix } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { resolveReadTarget, ToolError, type Tool, type ToolResult } from "./base.js";

const DOC_MAX_FILE_BYTES = 20 * 1024 * 1024; // 20MB：文档读取不是挖矿
const DOC_MAX_MEMBER_BYTES = 8 * 1024 * 1024;
const DOC_MAX_EXPANDED_BYTES = 16 * 1024 * 1024;
const DOC_MAX_CHARS = 20_000; // 整次 tool_result 的字符帽；正文、状态行与续读说明共用这一帽
const READ_DOC_DEFAULT_LINES = 500;
const READ_DOC_MAX_LINES = 500;
const XLSX_MAX_COLUMNS = 16_384;
const XLSX_MAX_ROW_RECORDS = 100_000;
const XLSX_MAX_ROW_CHARS = 200_000;
const READ_DOC_STATUS_PREFIX = "[read_doc:status] ";
const READ_DOC_STATUS_SHEETS = 20;

type ReadDocKind = "docx" | "pdf" | "xlsx";

interface SheetInfo {
  name: string;
  path: string;
}

interface DocumentSource {
  kind: ReadDocKind;
  totalLines: number;
  lineAt: (line: number) => string;
  sheets?: readonly SheetInfo[];
  sheetIndex?: number;
  nextSheetIndex?: number;
  skippedEmptySheets?: readonly string[];
}

interface PageSlice {
  body: string;
  deliveredLines: number;
  nextOffset: number;
  nextColumn: number;
  complete: boolean;
  reason: "line-limit" | "output-budget" | null;
}

interface NextReadCall {
  path: string;
  sheet?: string;
  offset: number;
  column?: number;
}

function expansionError(): ToolError {
  return new ToolError("read_doc: 解压内容超过上限（单个成员 8 MiB，累计 16 MiB）");
}

function memberLimit(expanded: number): number {
  return Math.min(DOC_MAX_MEMBER_BYTES, DOC_MAX_EXPANDED_BYTES - expanded);
}

function exceedsInflateLimit(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
}

async function readDocumentFile(path: string, display: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") throw new ToolError(`read_doc: 文件不存在: ${display}`);
    if (err.code === "EISDIR") throw new ToolError(`read_doc: ${display} 是目录不是文件`);
    throw err;
  });
  try {
    const stat = await file.stat();
    if (stat.isDirectory()) throw new ToolError(`read_doc: ${display} 是目录不是文件`);
    if (!stat.isFile()) throw new ToolError(`read_doc: 只支持普通文件（${display}）`);
    const tooLarge = () => new ToolError(`read_doc: 文件超过 ${String(DOC_MAX_FILE_BYTES / (1024 * 1024))}MB 上限（${display}）`);
    if (stat.size > DOC_MAX_FILE_BYTES) throw tooLarge();
    // 额外读一个字节检测文件增长，读到的总量仍有硬上限。
    const buf = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await file.read(buf, offset, buf.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > DOC_MAX_FILE_BYTES) throw tooLarge();
    if (offset !== stat.size) throw new ToolError(`read_doc: 文件大小在读取期间变化（${display}），请重试`);
    return buf.subarray(0, offset);
  } finally {
    await file.close();
  }
}

// ---- zip 容器解析（EOCD → central directory → local data）----
/** 只索引 central directory，正文需要的成员才读出（stored 直取，deflate inflateRaw）。
 *  只支持单盘无 zip64 的常规档——办公文档都是这个形状；超界当场报错不硬猜。 */
function readZipEntries(buf: Buffer) {
  // EOCD 签名 0x06054b50：从尾部扫（注释最长 65535，扫最后 66KB 足够）。
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66 * 1024); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ToolError("read_doc: zip 容器损坏（找不到 central directory 末端）");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdEnd = cdOffset + buf.readUInt32LE(eocd + 12);
  if (cdEnd > eocd) throw new ToolError("read_doc: zip 容器损坏（central directory 越界）");
  const entries = new Map<string, { method: number; compressedSize: number; expandedSize: number; localOffset: number }>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdEnd || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new ToolError("read_doc: zip 容器损坏（central directory 条目越界）");
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const expandedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cdEnd) throw new ToolError("read_doc: zip 容器损坏（central directory 条目越界）");
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { method, compressedSize, expandedSize, localOffset });
    p = next;
  }

  let expanded = 0;
  function read(name: string): Buffer | undefined {
    const entry = entries.get(name);
    if (entry === undefined) return undefined;
    const { method, compressedSize, expandedSize, localOffset } = entry;
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ToolError(`read_doc: zip 成员头损坏（${name}）`);
    }
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > cdOffset) throw new ToolError(`read_doc: zip 成员越界（${name}）`);
    const limit = memberLimit(expanded);
    if (expandedSize > limit || (method === 0 && compressedSize > limit)) throw expansionError();
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, limit) });
      } catch (error) {
        if (exceedsInflateLimit(error)) throw expansionError();
        throw new ToolError(`read_doc: zip 成员解压失败（${name}）`);
      }
    } else throw new ToolError(`read_doc: zip 成员使用了不支持的压缩方式（${name}）`);
    if (data.length > limit) throw expansionError();
    expanded += data.length;
    return data;
  }
  return { entries, read };
}

type ZipDocument = ReturnType<typeof readZipEntries>;

interface FormulaTag {
  formula: string;
  type?: string;
  sharedIndex?: string;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** 去掉 XML 注释。用字符扫描而不是一次正则替换：嵌套/未闭合的 `<!--` 都不可能在输出里残留。 */
function stripXmlComments(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const start = input.indexOf("<!--", i);
    if (start < 0) { out += input.slice(i); break; }
    out += input.slice(i, start);
    const end = input.indexOf("-->", start + 4);
    if (end < 0) break; // 未闭合注释：后面全丢，宁可少读也不把标记当正文
    i = end + 3;
  }
  return out;
}

/** 去掉尖括号标签。字符扫描而不是 `<[^>]+>` 一次替换：未闭合的 `<script` 不会漏到输出里。 */
function stripAngleBrackets(input: string): string {
  let out = "";
  let inTag = false;
  for (const ch of input) {
    if (ch === "<") { inTag = true; continue; }
    if (ch === ">") { if (inTag) { inTag = false; continue; } }
    if (!inTag) out += ch;
  }
  return out;
}

/** XML 通用洗料：把结构标记换成换行/制表，其余标签剥掉，实体解码，压掉三连以上空行。 */
function xmlToText(xml: string, paragraphTags: boolean): string {
  let t = xml
    .replace(/<(w:tab|a:br)\b[^>]*\/>/g, "\t")
    .replace(/<w:br\b[^>]*\/>/g, "\n");
  if (paragraphTags) t = t.replace(/<\/w:p>/g, "\n").replace(/<w:p\b[^>]*\/>/g, "\n");
  t = stripAngleBrackets(t);
  t = decodeEntities(t).replace(/\n{3,}/g, "\n\n");
  return t.trim();
}

// ---- docx ----
function extractDocx(archive: ZipDocument): string {
  const doc = archive.read("word/document.xml");
  if (doc === undefined) throw new ToolError("read_doc: zip 容器里没有 word/document.xml——不是 docx");
  const text = xmlToText(doc.toString("utf8"), true);
  if (text === "") throw new ToolError("read_doc: docx 里没有可提取的正文（可能是空文档或纯图形）");
  return text;
}

// ---- xlsx ----
function attributesOf(tag: string): Map<string, string> {
  return new Map(Array.from(tag.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), (m) =>
    [m[1]!, decodeEntities(m[2] ?? m[3] ?? "")]));
}

function workbookSheetTags(workbook: string): string[] {
  return [...stripXmlComments(workbook).matchAll(
    /<(?:[\w.-]+:)?sheet\b(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/g,
  )].map((match) => match[0]);
}

function resolveWorksheetTarget(target: string): string {
  if (!target || /^[\w+.-]+:|^\/\/|[\\?#]/.test(target)) {
    throw new ToolError("read_doc: xlsx 标签未指向内部工作表");
  }
  return posix.resolve("/xl", target).slice(1);
}

function sheetInfos(archive: ZipDocument, workbook: string): SheetInfo[] {
  const tags = workbookSheetTags(workbook);
  const worksheetMembers = [...archive.entries.keys()]
    .filter((name) => name.startsWith("xl/worksheets/") && name.endsWith(".xml"))
    .sort();
  if (tags.length === 0) {
    const conventional = archive.entries.has("xl/worksheets/sheet1.xml") ? "xl/worksheets/sheet1.xml" : worksheetMembers[0];
    return conventional === undefined ? [] : [{ name: "Sheet1", path: conventional }];
  }

  const relationships = archive.read("xl/_rels/workbook.xml.rels")?.toString("utf8");
  const byId = new Map<string, { target: string; type?: string; external: boolean }>();
  if (relationships !== undefined) {
    for (const match of stripXmlComments(relationships).matchAll(
      /<(?:[\w.-]+:)?Relationship\b(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/g,
    )) {
      const relation = attributesOf(match[0]);
      const id = relation.get("Id");
      const target = relation.get("Target");
      if (id !== undefined && target !== undefined) {
        byId.set(id, { target, type: relation.get("Type"), external: relation.get("TargetMode") === "External" });
      }
    }
  }

  return tags.map((tag, index) => {
    const attributes = attributesOf(tag);
    const name = attributes.get("name") ?? `Sheet${String(index + 1)}`;
    const relationshipId = attributes.get("r:id")
      ?? [...attributes].find(([attribute]) => attribute.endsWith(":id"))?.[1];
    if (relationshipId === undefined) {
      // 旧简化档缺席关系元数据时仍按常规编号读取；声明了关系则必须兑现。
      const path = archive.entries.has(`xl/worksheets/sheet${String(index + 1)}.xml`)
        ? `xl/worksheets/sheet${String(index + 1)}.xml`
        : worksheetMembers[index];
      if (path === undefined) throw new ToolError(`read_doc: xlsx 工作表 ${name} 缺少成员`);
      return { name, path };
    }
    const relation = byId.get(relationshipId);
    if (relation === undefined || relation.external
      || (relation.type !== undefined && !relation.type.endsWith("/worksheet"))) {
      throw new ToolError(`read_doc: xlsx 工作表 ${name} 未指向内部工作表`);
    }
    return { name, path: resolveWorksheetTarget(relation.target) };
  });
}

/** 只保留行的 XML 片段；单元格与 TSV 到真正请求该行时才物化，避免状态生成前整表字符串化。 */
function parseXlsxRows(xml: string): string[] {
  const rows: string[] = [];
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (rows.length >= XLSX_MAX_ROW_RECORDS) {
      throw new ToolError(`read_doc: xlsx 单表行记录超过 ${String(XLSX_MAX_ROW_RECORDS)} 条安全上限`);
    }
    rows.push(row[2] ?? "");
  }
  return rows;
}

function cellColumnNumber(reference: string | undefined): number | undefined {
  const letters = reference?.match(/^([A-Z]+)/i)?.[1]?.toUpperCase();
  if (letters === undefined) return undefined;
  let column = 0;
  for (const char of letters) column = column * 26 + char.charCodeAt(0) - 64;
  if (column < 1 || column > XLSX_MAX_COLUMNS) {
    throw new ToolError(`read_doc: xlsx 单元格列号超过 ${String(XLSX_MAX_COLUMNS)} 上限`);
  }
  return column;
}

function formulaTag(cellBody: string): FormulaTag | undefined {
  const tag = cellBody.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/);
  if (tag === null) return undefined;
  const attributes = attributesOf(tag[1] ?? "");
  return {
    formula: decodeEntities(tag[2] ?? "").replace(/[\t\r\n]/g, " "),
    ...(attributes.get("t") === undefined ? {} : { type: attributes.get("t")! }),
    ...(attributes.get("si") === undefined ? {} : { sharedIndex: attributes.get("si")! }),
  };
}

function cachedFormulaValue(cellBody: string): string | undefined {
  const tag = cellBody.match(/<v\b[^>]*\/>|<v\b[^>]*>([\s\S]*?)<\/v>/);
  if (tag === null) return undefined;
  const value = decodeEntities(tag[1] ?? "").replace(/[\t\r\n]/g, " ");
  return value === "" ? undefined : value;
}

function formulaCellText(
  formula: FormulaTag,
  kind: string,
  cellBody: string,
): string {
  const shared = formula.type === "shared" && formula.sharedIndex !== undefined;
  const formulaText = formula.formula !== ""
    ? `=${formula.formula}`
    : shared
      ? `共享公式 si=${formula.sharedIndex!}，未展开`
      : "[空公式]";
  const cached = cachedFormulaValue(cellBody);
  if (cached === undefined) {
    return `${formulaText} [公式未计算；无缓存]`;
  }
  const cacheKind = kind === "e" || cached.startsWith("#") ? "缓存错误" : "缓存值";
  return `${formulaText} [公式未计算；${cacheKind}=${cached}，未核验]`;
}

function xlsxRowText(body: string, shared: readonly string[]): string {
  const cells: string[] = [];
  let nextColumn = 1;
  let cellChars = 0;
  for (const cell of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const cellAttrs = cell[1] ?? "";
    const cellBody = cell[2] ?? "";
    const column = cellColumnNumber(attributesOf(cellAttrs).get("r")) ?? nextColumn;
    if (column > XLSX_MAX_COLUMNS) {
      throw new ToolError(`read_doc: xlsx 单元格列号超过 ${String(XLSX_MAX_COLUMNS)} 上限`);
    }
    const kind = cellAttrs.match(/t="([^"]*)"/)?.[1] ?? "";
    let value = "";
    const formula = formulaTag(cellBody);
    if (formula !== undefined) {
      value = formulaCellText(formula, kind, cellBody);
    } else if (kind === "s") {
      const v = cellBody.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
      value = v !== undefined ? (shared[Number(v)] ?? "") : "";
    } else if (kind === "inlineStr") {
      const parts: string[] = [];
      for (const text of cellBody.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeEntities(text[1] ?? ""));
      }
      value = parts.join("");
    } else {
      value = decodeEntities(cellBody.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? "");
    }
    value = value.replace(/\t/g, " ").replace(/\n/g, " ");
    while (cells.length < column - 1) cells.push("");
    cellChars += value.length - (cells[column - 1]?.length ?? 0);
    cells[column - 1] = value;
    if (cellChars + Math.max(0, cells.length - 1) > XLSX_MAX_ROW_CHARS) {
      throw new ToolError(`read_doc: xlsx 单行展开超过 ${String(XLSX_MAX_ROW_CHARS)} 字符安全上限`);
    }
    nextColumn = Math.max(nextColumn, column + 1);
  }
  return cells.join("\t");
}

function sharedStrings(archive: ZipDocument): string[] {
  const sharedRaw = archive.read("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedRaw !== undefined) {
    const xml = sharedRaw.toString("utf8");
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const parts: string[] = [];
      for (const t of m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) parts.push(decodeEntities(t[1] ?? ""));
      shared.push(parts.join(""));
    }
  }
  return shared;
}

function rowsForSheet(archive: ZipDocument, sheet: SheetInfo): string[] {
  const member = archive.read(sheet.path);
  if (member === undefined) throw new ToolError(`read_doc: xlsx 里没有工作表 ${sheet.name} 的成员`);
  return parseXlsxRows(member.toString("utf8"));
}

function extractXlsx(archive: ZipDocument, requestedSheet: unknown): DocumentSource {
  const workbook = archive.read("xl/workbook.xml")!.toString("utf8");
  const sheets = sheetInfos(archive, workbook);
  if (sheets.length === 0) throw new ToolError("read_doc: xlsx 里没有工作表");
  let requestedIndex: number | undefined;
  if (requestedSheet !== undefined) {
    if (typeof requestedSheet === "number") {
      if (!Number.isInteger(requestedSheet) || requestedSheet < 1 || requestedSheet > sheets.length) {
        throw new ToolError(`read_doc: sheet 序号必须是 1..${String(sheets.length)} 的整数`);
      }
      requestedIndex = requestedSheet - 1;
    } else if (typeof requestedSheet === "string" && requestedSheet !== "") {
      requestedIndex = sheets.findIndex((sheet) => sheet.name === requestedSheet);
      if (requestedIndex < 0) {
        throw new ToolError(`read_doc: 找不到工作表 ${JSON.stringify(requestedSheet)}；可用：${sheets.map((sheet) => sheet.name).join("、")}`);
      }
    } else {
      throw new ToolError("read_doc: sheet 参数必须是工作表名或 1-based 序号");
    }
  }

  let sheetIndex = requestedIndex ?? 0;
  let rows: string[] = [];
  const skippedEmptySheets: string[] = [];
  if (requestedIndex === undefined) {
    while (sheetIndex < sheets.length) {
      rows = rowsForSheet(archive, sheets[sheetIndex]!);
      if (rows.length > 0) break;
      skippedEmptySheets.push(sheets[sheetIndex]!.name);
      sheetIndex += 1;
    }
    if (sheetIndex >= sheets.length) throw new ToolError("read_doc: xlsx 里没有含行的工作表");
  } else {
    rows = rowsForSheet(archive, sheets[sheetIndex]!);
  }

  let nextSheetIndex: number | undefined;
  for (let index = sheetIndex + 1; index < sheets.length; index++) {
    if (rowsForSheet(archive, sheets[index]!).length > 0) {
      nextSheetIndex = index;
      break;
    }
  }
  const shared = sharedStrings(archive);
  return {
    kind: "xlsx",
    totalLines: rows.length,
    lineAt: (line) => xlsxRowText(rows[line - 1] ?? "", shared),
    sheets,
    sheetIndex,
    ...(nextSheetIndex === undefined ? {} : { nextSheetIndex }),
    ...(skippedEmptySheets.length === 0 ? {} : { skippedEmptySheets }),
  };
}

// ---- pdf（best-effort 文本层）----
/** PDF 字符串转义解法：\\ \( \) \n \r \t \b \f 与八进制 \ddd。 */
function pdfUnescape(raw: string): string {
  return raw.replace(/\\([nrtbf()\\]|\d{1,3})/g, (_m, esc: string) => {
    if (/^\d{1,3}$/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
    return map[esc] ?? esc;
  });
}

/** 收集 pdf 内容流：FlateDecode 用 inflateSync，解不动的按裸流试——只收含文本操作符的流。 */
function collectPdfContentStreams(buf: Buffer): string[] {
  const latin = buf.toString("latin1");
  const segments: string[] = [];
  const STREAM_MARK = "stream";
  let searchFrom = 0;
  let expanded = 0;
  for (;;) {
    const sig = latin.indexOf(STREAM_MARK, searchFrom);
    if (sig < 0) break;
    let start = sig + STREAM_MARK.length;
    if (latin[start] === "\r") start += 1;
    if (latin[start] === "\n") start += 1;
    else { searchFrom = sig + STREAM_MARK.length; continue; } // 不是 stream 后紧跟换行：跳过这个词（"endstream" 尾部同串）
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    const rawBytes = buf.slice(start, end);
    const limit = memberLimit(expanded);
    let data: Buffer;
    try {
      data = inflateSync(rawBytes, { maxOutputLength: Math.max(1, limit) });
    } catch (error) {
      if (exceedsInflateLimit(error)) throw expansionError();
      data = rawBytes;
    }
    if (data.length > limit) throw expansionError();
    expanded += data.length;
    const content = data.toString("latin1");
    if (/\bT[jJ]\b/.test(content)) segments.push(content);
    searchFrom = end + "endstream".length;
  }
  return segments;
}

/** pdf → 文本层。加密件在入口就点名拒绝（「先解除加密再读」的可行动出口）。
 *  导出只为判卷（承诺面证人直接钉函数本体；同 planDecisionFor 先例）。 */
export function extractPdfText(buf: Buffer): string {
  if (/\/Encrypt\b/.test(buf.toString("latin1"))) {
    throw new ToolError("read_doc: 加密 PDF 不支持（先解除加密再读）");
  }
  const segments = collectPdfContentStreams(buf);
  if (segments.length === 0) return "";
  // 每段：换行操作符（Td/TD/T*/ET）位置当行界，段内括号串当文本单元。
  const lines: string[] = [];
  for (const content of segments) {
    for (const seg of content.split(/\bT[dD]\b|\bT\*\b|\bET\b/)) {
      let line = "";
      for (const s of seg.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        line += pdfUnescape(s[1] ?? "");
      }
      if (line.trim() !== "") lines.push(line);
    }
  }
  return lines.join("\n").trim();
}

function textSource(kind: "docx" | "pdf", text: string): DocumentSource {
  const lines = text.split("\n");
  return {
    kind,
    totalLines: lines.length,
    lineAt: (line) => lines[line - 1] ?? "",
  };
}

function integerArg(args: Record<string, unknown>, name: string, fallback: number, max?: number): number {
  const raw = args[name];
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || (max !== undefined && raw > max)) {
    const range = max === undefined ? ">= 1" : `1..${String(max)}`;
    throw new ToolError(`read_doc: ${name} 参数必须是 ${range} 的整数`);
  }
  return raw;
}

function codePointSafeSliceEnd(value: string, end: number): number {
  if (end <= 0 || end >= value.length) return end;
  const before = value.charCodeAt(end - 1);
  const after = value.charCodeAt(end);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
    ? end - 1
    : end;
}

function readPage(
  source: DocumentSource,
  startOffset: number,
  startColumn: number,
  limit: number,
  charBudget: number,
): PageSlice {
  if (startOffset > source.totalLines + 1) {
    throw new ToolError(`read_doc: offset 超出范围（共 ${String(source.totalLines)} 行）`);
  }
  let offset = startOffset;
  let column = startColumn;
  while (offset <= source.totalLines) {
    const line = source.lineAt(offset);
    if (column > line.length + 1) {
      throw new ToolError(`read_doc: column 超出第 ${String(offset)} 行范围（该行 ${String(line.length)} 字符）`);
    }
    if (line.length > 0 && column === line.length + 1) {
      offset += 1;
      column = 1;
      continue;
    }
    break;
  }
  if (offset === source.totalLines + 1 && column !== 1) {
    throw new ToolError("read_doc: column 超出文档末行范围");
  }

  let body = "";
  let used = 0;
  let deliveredLines = 0;
  let reason: PageSlice["reason"] = null;
  while (offset <= source.totalLines && deliveredLines < limit) {
    const line = source.lineAt(offset);
    const remaining = line.slice(column - 1);
    const separator = deliveredLines === 0 ? 0 : 1;
    if (remaining.length + separator <= charBudget - used) {
      if (separator === 1) body += "\n";
      body += remaining;
      used += separator + remaining.length;
      deliveredLines += 1;
      offset += 1;
      column = 1;
      continue;
    }
    const available = charBudget - used - separator;
    if (available > 0) {
      const sliceEnd = codePointSafeSliceEnd(remaining, available);
      if (separator === 1) body += "\n";
      body += remaining.slice(0, sliceEnd);
      used += separator + sliceEnd;
      column += sliceEnd;
      if (sliceEnd > 0) deliveredLines += 1;
    }
    reason = "output-budget";
    break;
  }
  if (reason === null && offset <= source.totalLines) reason = "line-limit";
  if (reason === "output-budget" && offset === startOffset && column === startColumn) {
    throw new ToolError("read_doc: 输出预算不足以推进读取位置");
  }
  return {
    body,
    deliveredLines,
    nextOffset: offset,
    nextColumn: column,
    complete: offset > source.totalLines,
    reason,
  };
}

function nextReadCall(source: DocumentSource, path: string, page: PageSlice): NextReadCall | null {
  if (!page.complete) {
    return {
      path,
      ...(source.sheets === undefined || source.sheetIndex === undefined
        ? {}
        : { sheet: source.sheets[source.sheetIndex]!.name }),
      offset: page.nextOffset,
      ...(page.nextColumn > 1 ? { column: page.nextColumn } : {}),
    };
  }
  if (source.sheets !== undefined && source.nextSheetIndex !== undefined) {
    return { path, sheet: source.sheets[source.nextSheetIndex]!.name, offset: 1 };
  }
  return null;
}

function humanPageNotice(
  source: DocumentSource,
  path: string,
  page: PageSlice,
  offset: number,
  column: number,
  limit: number,
  next: NextReadCall | null,
): string {
  const nextText = next === null ? "" : `继续调用 read_doc：${JSON.stringify(next)}`;
  if (page.reason === "output-budget") {
    const where = page.nextColumn > 1
      ? `第 ${String(page.nextOffset)} 行第 ${String(page.nextColumn)} 字符`
      : `第 ${String(page.nextOffset)} 行`;
    return `[read_doc] 已按 ${String(DOC_MAX_CHARS)} 字符总输出预算交付到 ${where}，尚未读完；${nextText}`;
  }
  if (page.reason === "line-limit") {
    const oldBoundary = offset === 1 && source.totalLines > READ_DOC_MAX_LINES ? "行数超 500，" : "";
    return `[read_doc] ${oldBoundary}本次受 limit=${String(limit)} 行限制，尚未读完；${nextText}`;
  }
  if (next !== null && source.sheets !== undefined && source.sheetIndex !== undefined) {
    return `[read_doc] 工作表 ${source.sheets[source.sheetIndex]!.name} 已读完；工作簿共 ${String(source.sheets.length)} 个表，本次只读第 ${String(source.sheetIndex + 1)} 个。${nextText}`;
  }
  if (source.totalLines === 0 && source.sheets !== undefined && source.sheetIndex !== undefined) {
    if (source.sheets.length === 1) {
      return `[read_doc] 工作表 ${source.sheets[source.sheetIndex]!.name} 为空，已读完（0 行）。`;
    }
    return `[read_doc] 工作表 ${source.sheets[source.sheetIndex]!.name} 为空；工作簿共 ${String(source.sheets.length)} 个表，本次只读第 ${String(source.sheetIndex + 1)} 个，不能据此认定整本已读完。`;
  }
  if (source.sheets !== undefined && source.sheets.length > 1 && source.sheetIndex !== undefined) {
    return `[read_doc] 当前工作表已读完；工作簿共 ${String(source.sheets.length)} 个表，本次只读第 ${String(source.sheetIndex + 1)} 个，不能据此认定整本已读完。`;
  }
  if (offset > 1 || column > 1) {
    return `[read_doc] 从第 ${String(offset)} 行第 ${String(column)} 字符开始的本段已读到末行，但本次没有从第 1 行开始，不能据此认定整份已读完。`;
  }
  return `[read_doc] 已读完：第 ${String(offset)}..${String(source.totalLines)} 行，共 ${String(source.totalLines)} 行。`;
}

function renderReadDocPage(
  source: DocumentSource,
  path: string,
  offset: number,
  column: number,
  limit: number,
  contentBudget: number,
): string {
  const page = readPage(source, offset, column, limit, contentBudget);
  const next = nextReadCall(source, path, page);
  const documentComplete = page.complete && offset === 1 && column === 1
    && (source.sheets === undefined || source.sheets.length === 1);
  const visibleSheets = source.sheets?.slice(0, READ_DOC_STATUS_SHEETS).map((sheet) => sheet.name);
  const status = {
    complete: page.complete,
    documentComplete,
    kind: source.kind,
    path,
    ...(source.sheets === undefined || source.sheetIndex === undefined
      ? {}
      : {
          sheet: source.sheets[source.sheetIndex]!.name,
          sheetIndex: source.sheetIndex + 1,
          sheetCount: source.sheets.length,
          sheets: visibleSheets,
          ...(source.sheets.length > READ_DOC_STATUS_SHEETS
            ? { sheetsOmitted: source.sheets.length - READ_DOC_STATUS_SHEETS }
            : {}),
          ...(source.skippedEmptySheets === undefined
            ? {}
            : { skippedEmptySheets: source.skippedEmptySheets }),
        }),
    offset,
    column,
    limit,
    deliveredLines: page.deliveredLines,
    totalLines: source.totalLines,
    reason: page.reason ?? (next === null ? "complete" : "next-sheet"),
    next,
  };
  const header = `[read_doc] ${source.kind} · ${path}（提取为纯文本；格式细节如表格线/图片不含）`;
  const notice = humanPageNotice(source, path, page, offset, column, limit, next);
  const body = page.body === "" ? "" : `\n${page.body}`;
  return `${header}${body}\n${notice}\n${READ_DOC_STATUS_PREFIX}${JSON.stringify(status)}`;
}

function renderWithinBudget(
  source: DocumentSource,
  path: string,
  offset: number,
  column: number,
  limit: number,
): string {
  let contentBudget = DOC_MAX_CHARS;
  let out = renderReadDocPage(source, path, offset, column, limit, contentBudget);
  for (let attempt = 0; out.length > DOC_MAX_CHARS && attempt < 20; attempt++) {
    const overflow = out.length - DOC_MAX_CHARS;
    contentBudget = Math.max(0, contentBudget - Math.max(64, overflow + 16));
    out = renderReadDocPage(source, path, offset, column, limit, contentBudget);
  }
  if (out.length > DOC_MAX_CHARS) {
    throw new ToolError("read_doc: 状态与续读说明超过输出预算（路径或工作表名过长）");
  }
  return out;
}

export const read_doc: Tool = {
  name: "read_doc",
  async run(args, ctx): Promise<ToolResult> {
    const rel = typeof args.path === "string" && args.path.trim() !== "" ? args.path : "";
    if (rel === "") throw new ToolError("read_doc: path 参数必须是非空字符串（pdf/docx/xlsx 文件）");
    const offset = integerArg(args, "offset", 1);
    const column = integerArg(args, "column", 1);
    const limit = integerArg(args, "limit", READ_DOC_DEFAULT_LINES, READ_DOC_MAX_LINES);
    const target = await resolveReadTarget(ctx.workspace, rel, "read_doc", ctx.externalReadGrants);
    const buf = await readDocumentFile(target.abs, rel);
    const isZip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b;
    const isPdf = buf.length > 4 && buf.toString("latin1", 0, 5) === "%PDF-";
    let source: DocumentSource;
    if (isZip) {
      const archive = readZipEntries(buf);
      if (archive.entries.has("word/document.xml")) {
        if (args.sheet !== undefined) throw new ToolError("read_doc: sheet 参数只适用于 xlsx");
        source = textSource("docx", extractDocx(archive));
      } else if (archive.entries.has("xl/workbook.xml")) {
        source = extractXlsx(archive, args.sheet);
      }
      else {
        throw new ToolError("read_doc: 是 zip 容器但不是 docx/xlsx（本工具只读这两类 Office 文档与 pdf）");
      }
    } else if (isPdf) {
      if (args.sheet !== undefined) throw new ToolError("read_doc: sheet 参数只适用于 xlsx");
      const text = extractPdfText(buf);
      if (text === "") {
        return { ok: false, output: `read_doc: pdf 没有可提取的文本层（可能是扫描件或纯图文档）：${rel}——要内容需要 OCR，超出本工具能力` };
      }
      source = textSource("pdf", text);
    } else {
      throw new ToolError("read_doc: 只支持 pdf / docx / xlsx（按文件内容判型，不是按扩展名）");
    }
    const out = renderWithinBudget(source, rel, offset, column, limit);
    return { ok: true, output: out };
  },
};
