import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import PptxGenJS from "pptxgenjs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const EMU_PER_INCH = 914400;
const EMU_PER_PT = 12700;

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

function parseAttributes(tag) {
  const map = new Map();
  for (const m of tag.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    map.set(m[1], decodeEntities(m[2] ?? m[3] ?? ""));
  }
  return map;
}

function parseRels(xml) {
  const map = new Map();
  if (!xml) return map;
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(m[1] ?? "");
    const id = attrs.get("Id");
    const target = attrs.get("Target");
    if (id && target) map.set(id, { target, type: attrs.get("Type") });
  }
  return map;
}

function resolveZipPath(baseDir, target) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (baseDir ? `${baseDir}/${target}` : target).split("/");
  const stack = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

function extractShapesFromSlide(slideXml) {
  const shapes = [];
  for (const spMatch of slideXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    const spXml = spMatch[0];
    const nameMatch = spXml.match(/<p:cNvPr\b([^>]*?)\/?>/);
    const shapeName = nameMatch ? parseAttributes(nameMatch[1] ?? "").get("name") ?? "" : "";

    const offMatch = spXml.match(/<a:off\b([^>]*?)\/?>/);
    const extMatch = spXml.match(/<a:ext\b([^>]*?)\/?>/);
    let bounds = null;
    if (offMatch && extMatch) {
      const off = parseAttributes(offMatch[1] ?? "");
      const ext = parseAttributes(extMatch[1] ?? "");
      const x = Number(off.get("x"));
      const y = Number(off.get("y"));
      const cx = Number(ext.get("cx"));
      const cy = Number(ext.get("cy"));
      if ([x, y, cx, cy].every(Number.isFinite)) {
        bounds = { x, y, cx, cy };
      }
    }

    const paragraphs = [];
    let maxFontPt = 0;
    for (const pMatch of spXml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const pBody = pMatch[1] ?? "";
      const runs = [];
      for (const rPr of pBody.matchAll(/<a:rPr\b([^>]*?)\/?>/g)) {
        const sz = Number(parseAttributes(rPr[1] ?? "").get("sz"));
        if (Number.isFinite(sz) && sz > 0) maxFontPt = Math.max(maxFontPt, sz / 100);
      }
      for (const t of pBody.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
        runs.push(decodeEntities(t[1] ?? ""));
      }
      const line = runs.join("");
      if (line.trim() !== "") paragraphs.push(line);
    }

    shapes.push({
      name: shapeName,
      bounds,
      paragraphs,
      text: paragraphs.join("\n"),
      fontPt: maxFontPt > 0 ? maxFontPt : 16,
    });
  }
  return shapes;
}

function parsePptxRaw(buf) {
  const entries = parseZip(buf);
  const presBuf = entries.get("ppt/presentation.xml");
  if (!presBuf) throw new Error("Invalid PPTX: missing ppt/presentation.xml");
  const presXml = presBuf.toString("utf8");

  const sldSzMatch = presXml.match(/<p:sldSz\b([^>]*?)\/?>/);
  let slideSize = null;
  if (sldSzMatch) {
    const attrs = parseAttributes(sldSzMatch[1] ?? "");
    const cx = Number(attrs.get("cx"));
    const cy = Number(attrs.get("cy"));
    if (Number.isFinite(cx) && Number.isFinite(cy)) slideSize = { cx, cy };
  }

  const presRels = parseRels(entries.get("ppt/_rels/presentation.xml.rels")?.toString("utf8"));
  const slidePaths = [];
  for (const m of presXml.matchAll(/<p:sldId\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(m[1] ?? "");
    const rId = attrs.get("r:id") ?? [...attrs.entries()].find(([k]) => k.endsWith(":id"))?.[1];
    if (rId && presRels.has(rId)) slidePaths.push(resolveZipPath("ppt", presRels.get(rId).target));
  }
  if (slidePaths.length === 0) {
    const fallback = [...entries.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    slidePaths.push(...fallback);
  }

  const slides = slidePaths.map((slidePath, idx) => {
    const slideBuf = entries.get(slidePath);
    if (!slideBuf) throw new Error(`Invalid PPTX: missing ${slidePath}`);
    const slideXml = slideBuf.toString("utf8");
    const shapes = extractShapesFromSlide(slideXml);
    const imageCount = [...slideXml.matchAll(/<p:pic\b/g)].length;
    const tableCount = [...slideXml.matchAll(/<a:tbl\b/g)].length;
    const texts = [];
    for (const t of slideXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
      const clean = decodeEntities(t[1] ?? "").trim();
      if (clean !== "") texts.push(clean);
    }

    let notes = "";
    const slideFile = slidePath.split("/").pop();
    const slideRelsPath = `ppt/slides/_rels/${slideFile}.rels`;
    const slideRels = parseRels(entries.get(slideRelsPath)?.toString("utf8"));
    for (const rel of slideRels.values()) {
      if (rel.type?.endsWith("/notesSlide") || rel.target.includes("notesSlide")) {
        const notesPath = resolveZipPath("ppt/slides", rel.target);
        const notesBuf = entries.get(notesPath);
        if (notesBuf) {
          const notesXml = notesBuf.toString("utf8");
          const parts = [];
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
      path: slidePath,
      shapes,
      shapeCount: shapes.length,
      imageCount,
      tableCount,
      texts,
      notes,
    };
  });

  return { slideSize, slides };
}

async function fileExists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function estimateTextWidthPt(line, fontPt) {
  let w = 0;
  for (const ch of line) {
    w += ch.charCodeAt(0) > 0x2e00 ? fontPt * 1.02 : fontPt * 0.56;
  }
  return w;
}

async function handleInspect(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parsePptxRaw(buf);
  const ratio = parsed.slideSize ? parsed.slideSize.cx / parsed.slideSize.cy : null;

  return {
    ok: true,
    path: filePath,
    slideSize: parsed.slideSize,
    aspectRatio: ratio !== null ? Number(ratio.toFixed(3)) : null,
    slideCount: parsed.slides.length,
    slides: parsed.slides.map((s) => ({
      index: s.index,
      shapeCount: s.shapeCount,
      imageCount: s.imageCount,
      tableCount: s.tableCount,
      texts: s.texts,
      notes: s.notes,
      boxes: s.shapes
        .filter((sh) => sh.bounds !== null)
        .map((sh) => ({
          name: sh.name,
          xIn: Number((sh.bounds.x / EMU_PER_INCH).toFixed(2)),
          yIn: Number((sh.bounds.y / EMU_PER_INCH).toFixed(2)),
          wIn: Number((sh.bounds.cx / EMU_PER_INCH).toFixed(2)),
          hIn: Number((sh.bounds.cy / EMU_PER_INCH).toFixed(2)),
        })),
    })),
  };
}

async function handleCreatePresentation(args) {
  if (!args.path || typeof args.path !== "string") {
    throw new Error("Missing required parameter: path");
  }
  if (!Array.isArray(args.slides) || args.slides.length === 0) {
    throw new Error("Missing required non-empty array: slides");
  }
  const filePath = resolve(args.path);
  const overwrite = args.overwrite === true;
  if (!overwrite && (await fileExists(filePath))) {
    throw new Error(`Refusing to overwrite existing file: ${filePath}. Pass overwrite: true or choose a new output path.`);
  }

  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  if (typeof args.title === "string" && args.title.trim() !== "") {
    pptx.title = args.title.trim();
  }

  const theme = args.theme && typeof args.theme === "object" ? args.theme : {};
  const bgColor = typeof theme.bgColor === "string" ? theme.bgColor : "FFFFFF";
  const titleColor = typeof theme.titleColor === "string" ? theme.titleColor : "111827";
  const bodyColor = typeof theme.bodyColor === "string" ? theme.bodyColor : "1F2937";
  const accentFill = typeof theme.accentFill === "string" ? theme.accentFill : "EEF2FF";
  const accentBorder = typeof theme.accentBorder === "string" ? theme.accentBorder : "6366F1";

  let slidesWithNotes = 0;

  for (const spec of args.slides) {
    if (!spec || typeof spec !== "object") continue;
    const slide = pptx.addSlide();
    slide.background = { color: bgColor };

    // 1. Title box (0.5, 0.32, 9.0, 0.70)
    slide.addText(String(spec.title ?? "Untitled Slide"), {
      x: 0.5,
      y: 0.32,
      w: 9.0,
      h: 0.70,
      fontSize: 22,
      bold: true,
      color: titleColor,
      valign: "middle",
    });

    let contentY = 1.12;
    if (typeof spec.subtitle === "string" && spec.subtitle.trim() !== "") {
      slide.addText(spec.subtitle.trim(), {
        x: 0.5,
        y: 1.04,
        w: 9.0,
        h: 0.36,
        fontSize: 13,
        color: "4B5563",
      });
      contentY = 1.48;
    }

    const bodyLines = Array.isArray(spec.bullets)
      ? spec.bullets
      : Array.isArray(spec.body)
        ? spec.body
        : typeof spec.body === "string" && spec.body.trim() !== ""
          ? [spec.body]
          : [];
    const shapes = Array.isArray(spec.shapes) ? spec.shapes : [];
    const hasTable = spec.table && Array.isArray(spec.table.rows) && spec.table.rows.length > 0;

    const bottomLimit = 5.28;
    const availableH = bottomLimit - contentY;

    if (bodyLines.length > 0) {
      const hasBottomBlock = shapes.length > 0 || hasTable;
      const bodyH = hasBottomBlock ? Math.max(1.5, Math.min(2.25, availableH * 0.52)) : availableH;
      const useBullets = Array.isArray(spec.bullets) || bodyLines.length > 1;
      const runs = bodyLines.map((line, i) => ({
        text: String(line),
        options: {
          ...(useBullets ? { bullet: true } : {}),
          ...(i < bodyLines.length - 1 ? { breakLine: true } : {}),
          fontSize: 14,
          color: bodyColor,
        },
      }));
      slide.addText(runs, {
        x: 0.5,
        y: contentY,
        w: 9.0,
        h: bodyH,
        valign: "top",
        paraSpaceAfter: 6,
      });
      contentY += bodyH + 0.18;
    }

    if (shapes.length > 0) {
      const shapesAreaH = Math.max(1.1, (hasTable ? (bottomLimit - contentY) * 0.5 : bottomLimit - contentY));
      const cols = shapes.length <= 3 ? shapes.length : Math.ceil(shapes.length / 2);
      const rowsNeeded = Math.ceil(shapes.length / cols);
      const gapX = 0.22;
      const gapY = 0.18;
      const cardW = (9.0 - gapX * (cols - 1)) / cols;
      const cardH = (shapesAreaH - gapY * (rowsNeeded - 1)) / rowsNeeded;

      shapes.forEach((sh, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = typeof sh.x === "number" ? sh.x : 0.5 + col * (cardW + gapX);
        const y = typeof sh.y === "number" ? sh.y : contentY + row * (cardH + gapY);
        const w = typeof sh.w === "number" ? sh.w : cardW;
        const h = typeof sh.h === "number" ? sh.h : cardH;
        const shapeType = sh.kind === "rect" ? pptx.ShapeType.rect : pptx.ShapeType.roundRect;
        const label = sh.title ? `${String(sh.title)}\n${String(sh.text ?? "")}` : String(sh.text ?? "");
        slide.addText(label, {
          shape: shapeType,
          x,
          y,
          w,
          h,
          fill: { color: typeof sh.fillColor === "string" ? sh.fillColor : accentFill },
          line: { color: accentBorder, width: 1 },
          fontSize: 12,
          color: typeof sh.textColor === "string" ? sh.textColor : bodyColor,
          align: "left",
          valign: "top",
          margin: 8,
        });
      });
      contentY += shapesAreaH + 0.16;
    }

    if (hasTable) {
      const tblRows = spec.table.rows.map((r, rIdx) =>
        (Array.isArray(r) ? r : []).map((cell) => ({
          text: String(cell ?? ""),
          options: {
            bold: rIdx === 0,
            fill: { color: rIdx === 0 ? "E5E7EB" : "F9FAFB" },
            fontSize: 11,
            color: bodyColor,
          },
        })),
      );
      slide.addTable(tblRows, {
        x: typeof spec.table.x === "number" ? spec.table.x : 0.5,
        y: typeof spec.table.y === "number" ? spec.table.y : contentY,
        w: typeof spec.table.w === "number" ? spec.table.w : 9.0,
        border: { pt: 0.75, color: "D1D5DB" },
      });
    }

    if (typeof spec.notes === "string" && spec.notes.trim() !== "") {
      slidesWithNotes++;
      slide.addNotes(spec.notes.trim());
    }
  }

  await mkdir(dirname(filePath), { recursive: true });
  const outBuf = Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
  await writeFile(filePath, outBuf);

  return {
    ok: true,
    path: filePath,
    bytes: outBuf.length,
    slideCount: args.slides.length,
    aspectRatio: "16:9",
    slidesWithNotes,
  };
}

async function handleValidate(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parsePptxRaw(buf);

  const requireNotes = args.requireNotes !== false;
  const requireAllSlideNotes = args.requireAllSlideNotes === true;
  const expectedSlideCount = typeof args.expectedSlideCount === "number" ? args.expectedSlideCount : null;

  const issues = [];
  if (parsed.slides.length === 0) issues.push("Presentation contains 0 slides");
  if (expectedSlideCount !== null && parsed.slides.length !== expectedSlideCount) {
    issues.push(`Expected ${String(expectedSlideCount)} slides, got ${String(parsed.slides.length)}`);
  }

  const is16by9 =
    parsed.slideSize !== null &&
    parsed.slideSize.cx > parsed.slideSize.cy &&
    Math.abs(parsed.slideSize.cx / parsed.slideSize.cy - 16 / 9) <= 0.08;
  if (!is16by9) {
    issues.push("Presentation slideSize is not 16:9 widescreen");
  }

  const imageOnlySlides = [];
  const slidesWithoutNotes = [];
  const outOfBounds = [];
  const overlaps = [];
  const overflows = [];

  for (const slide of parsed.slides) {
    if (slide.shapeCount === 0 || (slide.texts.length === 0 && slide.tableCount === 0)) {
      imageOnlySlides.push(slide.index);
      issues.push(`Slide ${String(slide.index)} lacks editable XML text shapes`);
    }
    if (slide.notes.trim() === "") {
      slidesWithoutNotes.push(slide.index);
    }

    const slideCx = parsed.slideSize?.cx ?? 10 * EMU_PER_INCH;
    const slideCy = parsed.slideSize?.cy ?? 5.625 * EMU_PER_INCH;
    const tol = 9144; // 0.01 inch

    const boxed = slide.shapes.filter((sh) => sh.bounds !== null && sh.bounds.cx > 0 && sh.bounds.cy > 0);
    for (const sh of boxed) {
      const b = sh.bounds;
      if (b.x < -tol || b.y < -tol || b.x + b.cx > slideCx + tol || b.y + b.cy > slideCy + tol) {
        outOfBounds.push({ slide: slide.index, shape: sh.name });
        issues.push(`Slide ${String(slide.index)} shape "${sh.name}" extends outside slide bounds`);
      }

      if (sh.text.trim() !== "") {
        const wPt = Math.max(b.cx / EMU_PER_PT - 12, sh.fontPt);
        const hPt = Math.max(b.cy / EMU_PER_PT - 8, sh.fontPt);
        let totalLines = 0;
        for (const para of sh.paragraphs) {
          const lineW = estimateTextWidthPt(para, sh.fontPt);
          totalLines += Math.max(1, Math.ceil(lineW / wPt));
        }
        const neededH = totalLines * sh.fontPt * 1.25;
        if (neededH > hPt * 1.35) {
          overflows.push({
            slide: slide.index,
            shape: sh.name,
            estimatedLines: totalLines,
            neededPt: Math.round(neededH),
            availablePt: Math.round(hPt),
          });
          issues.push(`Slide ${String(slide.index)} shape "${sh.name}" likely overflows text bounds`);
        }
      }
    }

    for (let i = 0; i < boxed.length; i++) {
      for (let j = i + 1; j < boxed.length; j++) {
        const a = boxed[i].bounds;
        const b = boxed[j].bounds;
        const ix = Math.max(0, Math.min(a.x + a.cx, b.x + b.cx) - Math.max(a.x, b.x));
        const iy = Math.max(0, Math.min(a.y + a.cy, b.y + b.cy) - Math.max(a.y, b.y));
        if (ix > tol && iy > tol) {
          const interArea = ix * iy;
          const minArea = Math.min(a.cx * a.cy, b.cx * b.cy);
          if (minArea > 0 && interArea / minArea > 0.1) {
            overlaps.push({ slide: slide.index, shapeA: boxed[i].name, shapeB: boxed[j].name });
            issues.push(`Slide ${String(slide.index)} shapes "${boxed[i].name}" and "${boxed[j].name}" overlap`);
          }
        }
      }
    }
  }

  const hasAnyNotes = slidesWithoutNotes.length < parsed.slides.length;
  if (requireAllSlideNotes && slidesWithoutNotes.length > 0) {
    issues.push(`Slides missing speaker notes: ${slidesWithoutNotes.join(", ")}`);
  } else if (requireNotes && !hasAnyNotes) {
    issues.push("Presentation has no speaker notes on any slide");
  }

  const valid = issues.length === 0;
  return {
    ok: valid,
    valid,
    path: filePath,
    slideCount: parsed.slides.length,
    slideSize: parsed.slideSize,
    is16by9,
    imageOnlySlides,
    slidesWithoutNotes,
    outOfBounds,
    overlaps,
    overflows,
    issues,
  };
}

const server = new Server(
  { name: "office-pptx", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "pptx_inspect",
      description: "Inspect an existing .pptx presentation: extract slide size, aspect ratio, editable shapes, texts, bounding boxes, and speaker notes.",
      annotations: { title: "Inspect PPTX Presentation", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .pptx file to inspect." },
        },
        required: ["path"],
      },
    },
    {
      name: "pptx_create_presentation",
      description: "Create an editable 16:9 .pptx presentation with non-overlapping text boxes/shapes and speaker notes. Refuses to overwrite existing files unless overwrite: true.",
      annotations: { title: "Create PPTX Presentation", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Output .pptx file path." },
          overwrite: { type: "boolean", description: "Allow overwriting an existing file (default false)." },
          title: { type: "string", description: "Optional presentation title metadata." },
          theme: {
            type: "object",
            properties: {
              bgColor: { type: "string" },
              titleColor: { type: "string" },
              bodyColor: { type: "string" },
              accentFill: { type: "string" },
              accentBorder: { type: "string" },
            },
          },
          slides: {
            type: "array",
            description: "Ordered list of slides.",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                subtitle: { type: "string" },
                bullets: { type: "array", items: { type: "string" } },
                body: { type: "array", items: { type: "string" } },
                shapes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      title: { type: "string" },
                      text: { type: "string" },
                      kind: { type: "string", enum: ["rect", "roundRect"] },
                      x: { type: "number" },
                      y: { type: "number" },
                      w: { type: "number" },
                      h: { type: "number" },
                      fillColor: { type: "string" },
                      textColor: { type: "string" },
                    },
                    required: ["text"],
                  },
                },
                table: {
                  type: "object",
                  properties: {
                    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
                    x: { type: "number" },
                    y: { type: "number" },
                    w: { type: "number" },
                  },
                },
                notes: { type: "string", description: "Speaker notes for this slide." },
              },
              required: ["title"],
            },
          },
        },
        required: ["path", "slides"],
      },
    },
    {
      name: "pptx_validate",
      description: "Validate a .pptx file for ZIP/PK integrity, 16:9 aspect ratio, editable XML text shapes, speaker notes, and bounding-box overlap/overflow heuristics.",
      annotations: { title: "Validate PPTX Presentation", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .pptx file to validate." },
          expectedSlideCount: { type: "number", description: "Optional expected number of slides." },
          requireNotes: { type: "boolean", description: "Require speaker notes in presentation (default true)." },
          requireAllSlideNotes: { type: "boolean", description: "Require speaker notes on every single slide (default false)." },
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
    if (name === "pptx_inspect") result = await handleInspect(args);
    else if (name === "pptx_create_presentation") result = await handleCreatePresentation(args);
    else if (name === "pptx_validate") result = await handleValidate(args);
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
