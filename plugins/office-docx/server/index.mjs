import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

function isZipBuffer(buf) {
  return buf.length >= 22 && buf[0] === 0x50 && buf[1] === 0x4b;
}

function parseZip(buf) {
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
  if (eocd < 0) throw new Error("Invalid ZIP archive: EOCD not found");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) throw new Error("Invalid ZIP archive: central directory out of bounds");

  const out = new Map();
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
    if (next > cdEnd) throw new Error("Invalid ZIP archive: entry metadata out of bounds");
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
    let data;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(1, expandedSize + 1024, 32 * 1024 * 1024) });
    } else {
      throw new Error(`Unsupported ZIP compression method ${String(method)} for ${name}`);
    }
    out.set(name, data);
    p = next;
  }
  return out;
}

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isXmlSane(xmlBuf) {
  if (!xmlBuf || xmlBuf.length === 0) return false;
  const text = xmlBuf.toString("utf8").trim();
  if (text.length === 0 || text.includes("\u0000")) return false;
  return text.startsWith("<") && text.endsWith(">");
}

function parseDocxRaw(buf) {
  const entries = parseZip(buf);
  const docBuf = entries.get("word/document.xml");
  if (!docBuf) {
    throw new Error("Invalid DOCX: missing word/document.xml");
  }
  const docXml = docBuf.toString("utf8");

  const headings = [];
  const paragraphs = [];

  for (const pMatch of docXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const body = pMatch[1] ?? "";
    const textParts = [];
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
    /TOC\s+\\o|Table of Contents|<w:pStyle\b[^>]*w:val="TOCHeading"|<w:instrText[^>]*>\s*TOC\b/i.test(docXml);

  const tables = [];
  for (const tblMatch of docXml.matchAll(/<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g)) {
    const rows = [];
    for (const trMatch of (tblMatch[1] ?? "").matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
      const cells = [];
      for (const tcMatch of (trMatch[1] ?? "").matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
        const parts = [];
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

  const xmlEntries = [...entries.entries()].filter(([k]) => k.endsWith(".xml") || k.endsWith(".rels"));
  const corruptXmlEntries = xmlEntries.filter(([, v]) => !isXmlSane(v)).map(([k]) => k);

  return {
    entries: [...entries.keys()],
    hasStylesXml: entries.has("word/styles.xml"),
    hasContentTypes: entries.has("[Content_Types].xml"),
    corruptXmlEntries,
    headings,
    hasToc,
    tables,
    hasPageNumbers,
    paragraphs,
    fullText: paragraphs.join("\n"),
  };
}

async function fileExists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function headingLevelFor(level) {
  if (level === 1) return HeadingLevel.HEADING_1;
  if (level === 2) return HeadingLevel.HEADING_2;
  return HeadingLevel.HEADING_3;
}

async function handleInspect(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parseDocxRaw(buf);
  const maxParagraphs = typeof args.maxParagraphs === "number" && args.maxParagraphs > 0 ? Math.min(args.maxParagraphs, 200) : 60;

  return {
    ok: true,
    path: filePath,
    headings: parsed.headings,
    hasToc: parsed.hasToc,
    tableCount: parsed.tables.length,
    tables: parsed.tables,
    hasPageNumbers: parsed.hasPageNumbers,
    paragraphCount: parsed.paragraphs.length,
    paragraphsPreview: parsed.paragraphs.slice(0, maxParagraphs),
    truncated: parsed.paragraphs.length > maxParagraphs,
  };
}

async function handleCreateDocument(args) {
  if (!args.path || typeof args.path !== "string") {
    throw new Error("Missing required parameter: path");
  }
  if (!Array.isArray(args.blocks) || args.blocks.length === 0) {
    throw new Error("Missing required non-empty array: blocks");
  }
  const filePath = resolve(args.path);
  const overwrite = args.overwrite === true;
  if (!overwrite && (await fileExists(filePath))) {
    throw new Error(`Refusing to overwrite existing file: ${filePath}. Pass overwrite: true or choose a new output path.`);
  }

  const children = [];
  let headingsCount = 0;
  let tableCount = 0;
  let hasToc = false;

  if (typeof args.title === "string" && args.title.trim() !== "") {
    children.push(
      new Paragraph({
        text: args.title.trim(),
        heading: HeadingLevel.TITLE,
        spacing: { after: 240 },
      }),
    );
  }

  for (const block of args.blocks) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "heading") {
      const level = block.level === 1 || block.level === 2 || block.level === 3 ? block.level : 1;
      headingsCount++;
      children.push(
        new Paragraph({
          text: String(block.text ?? ""),
          heading: headingLevelFor(level),
          spacing: { before: level === 1 ? 240 : 180, after: 100 },
        }),
      );
    } else if (block.type === "paragraph") {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: String(block.text ?? ""), bold: block.bold === true })],
          spacing: { after: 120 },
        }),
      );
    } else if (block.type === "bullet") {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: String(block.text ?? "") })],
          bullet: { level: 0 },
          spacing: { after: 80 },
        }),
      );
    } else if (block.type === "toc") {
      hasToc = true;
      const tocTitle = typeof block.title === "string" && block.title.trim() !== "" ? block.title.trim() : "Table of Contents";
      children.push(
        new Paragraph({
          text: tocTitle,
          style: "TOCHeading",
          spacing: { before: 120, after: 80 },
        }),
      );
      children.push(
        new TableOfContents(tocTitle, {
          hyperlink: true,
          headingStyleRange: "1-3",
        }),
      );
    } else if (block.type === "table") {
      const rows = Array.isArray(block.rows) ? block.rows : [];
      if (rows.length === 0) continue;
      tableCount++;
      const colCount = Math.max(...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
      const tableRows = rows.map((row, rIdx) => {
        const padded = Array.from({ length: colCount }, (_, cIdx) => String(row?.[cIdx] ?? ""));
        return new TableRow({
          tableHeader: rIdx === 0,
          children: padded.map(
            (cellText) =>
              new TableCell({
                shading: rIdx === 0 ? { type: ShadingType.CLEAR, color: "auto", fill: "E5E7EB" } : undefined,
                margins: { top: 80, bottom: 80, left: 120, right: 120 },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: cellText, bold: rIdx === 0 })],
                  }),
                ],
              }),
          ),
        });
      });
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 4, color: "D1D5DB" },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: "D1D5DB" },
            left: { style: BorderStyle.SINGLE, size: 4, color: "D1D5DB" },
            right: { style: BorderStyle.SINGLE, size: 4, color: "D1D5DB" },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "E5E7EB" },
            insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "E5E7EB" },
          },
          rows: tableRows,
        }),
      );
    }
  }

  const footerPageNumbers = args.footerPageNumbers !== false;
  const footerText = typeof args.footerText === "string" ? args.footerText : "Page ";
  const footers = footerPageNumbers
    ? {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.RIGHT,
              children: [
                new TextRun(footerText),
                new TextRun({ children: [PageNumber.CURRENT] }),
              ],
            }),
          ],
        }),
      }
    : undefined;

  const doc = new Document({
    features: { updateFields: true },
    styles: {
      paragraphStyles: [
        {
          id: "TOCHeading",
          name: "TOC Heading",
          basedOn: "Normal",
          next: "Normal",
          run: { bold: true, size: 28 },
        },
      ],
    },
    sections: [
      {
        ...(footers ? { footers } : {}),
        children,
      },
    ],
  });

  const outBuf = await Packer.toBuffer(doc);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, outBuf);

  return {
    ok: true,
    path: filePath,
    bytes: outBuf.length,
    headingsCount,
    tableCount,
    hasToc,
    hasPageNumbers: footerPageNumbers,
  };
}

async function handleValidate(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parseDocxRaw(buf);

  const minHeadings = typeof args.minHeadings === "number" ? args.minHeadings : 1;
  const requireToc = args.requireToc !== false;
  const requirePageNumbers = args.requirePageNumbers !== false;
  const minTables = typeof args.minTables === "number" ? args.minTables : 0;

  const issues = [];
  if (!parsed.hasContentTypes) issues.push("Missing [Content_Types].xml");
  if (!parsed.hasStylesXml) issues.push("Missing word/styles.xml");
  if (parsed.corruptXmlEntries.length > 0) {
    issues.push(`Empty or corrupt XML entries: ${parsed.corruptXmlEntries.join(", ")}`);
  }
  if (parsed.headings.length < minHeadings) {
    issues.push(`Expected at least ${String(minHeadings)} styled heading(s), got ${String(parsed.headings.length)}`);
  }
  if (requireToc && !parsed.hasToc) {
    issues.push("Document is missing Table of Contents (TOC)");
  }
  if (requirePageNumbers && !parsed.hasPageNumbers) {
    issues.push("Document is missing footer/header PAGE field numbering");
  }
  if (parsed.tables.length < minTables) {
    issues.push(`Expected at least ${String(minTables)} table(s), got ${String(parsed.tables.length)}`);
  }
  for (let i = 0; i < parsed.tables.length; i++) {
    const tbl = parsed.tables[i];
    if (tbl.length === 0 || tbl[0].length === 0) {
      issues.push(`Table ${String(i + 1)} is empty`);
    }
  }

  const valid = issues.length === 0;
  return {
    ok: valid,
    valid,
    path: filePath,
    checks: {
      zipValid: true,
      hasContentTypes: parsed.hasContentTypes,
      hasStylesXml: parsed.hasStylesXml,
      zeroCorruptXml: parsed.corruptXmlEntries.length === 0,
      headingsCount: parsed.headings.length,
      hasToc: parsed.hasToc,
      tableCount: parsed.tables.length,
      hasPageNumbers: parsed.hasPageNumbers,
      paragraphCount: parsed.paragraphs.length,
    },
    issues,
  };
}

const server = new Server(
  { name: "office-docx", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "docx_inspect",
      description: "Inspect an existing .docx document: extract styled headings, TOC status, tables, page numbering, and paragraph previews.",
      annotations: { title: "Inspect DOCX Document", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .docx file to inspect." },
          maxParagraphs: { type: "number", description: "Maximum preview paragraphs (default 60, max 200)." },
        },
        required: ["path"],
      },
    },
    {
      name: "docx_create_document",
      description: "Create an editable .docx document with Heading1/2/3, TableOfContents, styled tables, paragraphs, and footer page numbers. Refuses to overwrite existing files unless overwrite: true.",
      annotations: { title: "Create DOCX Document", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Output .docx file path." },
          overwrite: { type: "boolean", description: "Allow overwriting an existing file (default false)." },
          title: { type: "string", description: "Optional document title." },
          footerPageNumbers: { type: "boolean", description: "Include PAGE field in footer (default true)." },
          footerText: { type: "string", description: "Optional prefix before footer page number (default 'Page ')." },
          blocks: {
            type: "array",
            description: "Ordered content blocks: heading, paragraph, bullet, toc, or table.",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["heading", "paragraph", "bullet", "toc", "table"] },
                level: { type: "number", enum: [1, 2, 3] },
                text: { type: "string" },
                bold: { type: "boolean" },
                title: { type: "string" },
                rows: { type: "array", items: { type: "array", items: { type: "string" } } },
              },
              required: ["type"],
            },
          },
        },
        required: ["path", "blocks"],
      },
    },
    {
      name: "docx_validate",
      description: "Validate a .docx file for ZIP/PK integrity, non-corrupt XML, styled headings, TOC presence, table consistency, and footer page numbering.",
      annotations: { title: "Validate DOCX Document", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .docx file to validate." },
          minHeadings: { type: "number", description: "Minimum styled headings required (default 1)." },
          requireToc: { type: "boolean", description: "Require Table of Contents (default true)." },
          requirePageNumbers: { type: "boolean", description: "Require footer/header page numbers (default true)." },
          minTables: { type: "number", description: "Minimum tables required (default 0)." },
        },
        required: ["path"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = req.params.arguments ?? {};
  try {
    let result;
    if (name === "docx_inspect") result = await handleInspect(args);
    else if (name === "docx_create_document") result = await handleCreateDocument(args);
    else if (name === "docx_validate") result = await handleValidate(args);
    else return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      ...(result && typeof result === "object" && result.ok === false ? { isError: true } : {}),
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      isError: true,
    };
  }
});

await server.connect(new StdioServerTransport());
