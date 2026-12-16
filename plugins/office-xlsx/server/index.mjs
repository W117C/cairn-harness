import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const EXCEL_ERROR_RE = /^#(REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!)$/;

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

function colLettersToIndex(letters) {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col;
}

function colIndexToLetters(index1Based) {
  let v = index1Based;
  let out = "";
  while (v > 0) {
    v -= 1;
    out = String.fromCharCode(65 + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
}

function parseCellRef(ref) {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const col = colLettersToIndex(m[1]);
  const row = Number(m[2]);
  if (!Number.isInteger(row) || row < 1 || col < 1) return null;
  return { col, row, normalized: `${m[1].toUpperCase()}${String(row)}` };
}

// Translate relative cell references in a shared-formula master to a follower offset.
function translateSharedFormula(formula, dRow, dCol) {
  let out = "";
  let i = 0;
  const n = formula.length;
  while (i < n) {
    const ch = formula[i];
    if (ch === '"' || ch === "'") {
      // Copy string literals and quoted sheet names verbatim.
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = formula[i];
        out += c;
        i++;
        if (c === quote) {
          if (formula[i] === quote) {
            out += quote;
            i++;
            continue;
          }
          break;
        }
      }
      continue;
    }
    const prev = i > 0 ? formula[i - 1] : "";
    if (/[$A-Za-z]/.test(ch) && !/[A-Za-z0-9_.]/.test(prev)) {
      const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/.exec(formula.slice(i));
      if (m) {
        const colAbs = m[1] === "$";
        const colNum = colLettersToIndex(m[2]);
        const rowAbs = m[3] === "$";
        const rowNum = Number(m[4]);
        if (colNum >= 1 && colNum <= 16384 && rowNum >= 1 && rowNum <= 1048576) {
          const newCol = colAbs ? colNum : colNum + dCol;
          const newRow = rowAbs ? rowNum : rowNum + dRow;
          out += newCol >= 1 && newCol <= 16384 && newRow >= 1 && newRow <= 1048576
            ? `${colAbs ? "$" : ""}${colIndexToLetters(newCol)}${rowAbs ? "$" : ""}${String(newRow)}`
            : "#REF!";
          i += m[0].length;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function parseXlsxRaw(buf) {
  const entries = parseZip(buf);
  const workbookBuf = entries.get("xl/workbook.xml");
  if (!workbookBuf) throw new Error("Invalid XLSX: missing xl/workbook.xml");
  const workbookXml = workbookBuf.toString("utf8");
  const rels = parseRels(entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8"));

  const sharedStrings = [];
  const sharedBuf = entries.get("xl/sharedStrings.xml");
  if (sharedBuf) {
    const sharedXml = sharedBuf.toString("utf8");
    for (const m of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const parts = [];
      for (const t of m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeEntities(t[1] ?? ""));
      }
      sharedStrings.push(parts.join(""));
    }
  }

  const sheetTags = [...workbookXml.matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*?)\/?>/g)];
  const sheets = [];
  sheetTags.forEach((m, index) => {
    const attrs = parseAttributes(m[1] ?? "");
    const name = attrs.get("name") ?? `Sheet${String(index + 1)}`;
    const rId = attrs.get("r:id") ?? [...attrs.entries()].find(([k]) => k.endsWith(":id"))?.[1];
    let path = `xl/worksheets/sheet${String(index + 1)}.xml`;
    if (rId && rels.has(rId)) path = resolveZipPath("xl", rels.get(rId).target);
    const sheetBuf = entries.get(path);
    if (!sheetBuf) throw new Error(`Invalid XLSX: missing worksheet ${path}`);
    const sheetXml = sheetBuf.toString("utf8");

    const cells = new Map();
    const rows = [];
    const formulas = [];
    const pendingFormulas = [];
    const sharedMasters = new Map();

    for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowAttrs = parseAttributes(rowMatch[1] ?? "");
      const rowNum = Number(rowAttrs.get("r") ?? rows.length + 1);
      const rowBody = rowMatch[2] ?? "";
      const rowCells = [];
      let nextCol = 1;

      for (const cellMatch of rowBody.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cellAttrs = parseAttributes(cellMatch[1] ?? "");
        const cellBody = cellMatch[2] ?? "";
        const ref = (cellAttrs.get("r") ?? `${colIndexToLetters(nextCol)}${String(rowNum)}`).toUpperCase();
        const parsedRef = parseCellRef(ref);
        const col = parsedRef ? parsedRef.col : nextCol;
        const rawType = cellAttrs.get("t") ?? "";

        const fMatch = cellBody.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/);
        const fAttrs = fMatch ? parseAttributes(fMatch[1] ?? "") : null;
        const fContent = fMatch ? decodeEntities(fMatch[2] ?? "").trim() : "";
        const sharedSi = fAttrs && fAttrs.get("t") === "shared" ? fAttrs.get("si") : null;

        const vMatch = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeEntities(vMatch[1] ?? "") : undefined;

        let value = null;
        if (rawType === "s" && rawV !== undefined) {
          value = sharedStrings[Number(rawV)] ?? "";
        } else if (rawType === "inlineStr") {
          const parts = [];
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

        const cellObj = {
          ref,
          row: parsedRef ? parsedRef.row : rowNum,
          col,
          value,
          ...(rawV !== undefined ? { cachedValue: rawV, cachedTypedValue: value } : {}),
          ...(rawType !== "" ? { rawType } : {}),
        };
        cells.set(ref, cellObj);
        if (fAttrs) {
          pendingFormulas.push({ ref, cellObj, fAttrs, fContent, rawV, rawType });
        }
        if (sharedSi !== null && fContent !== "") {
          sharedMasters.set(sharedSi, { formula: fContent, row: cellObj.row, col: cellObj.col });
        }
        while (rowCells.length < col - 1) {
          const padCol = rowCells.length + 1;
          rowCells.push({ ref: `${colIndexToLetters(padCol)}${String(rowNum)}`, row: rowNum, col: padCol, value: null });
        }
        rowCells[col - 1] = cellObj;
        nextCol = Math.max(nextCol, col + 1);
      }
      rows.push(rowCells);
    }

    for (const pending of pendingFormulas) {
      const { ref, cellObj, fAttrs, fContent, rawV, rawType } = pending;
      let formula = fContent;
      if (fAttrs.get("t") === "shared" && fContent === "") {
        const si = fAttrs.get("si");
        const master = si !== null ? sharedMasters.get(si) : undefined;
        formula = master
          ? translateSharedFormula(master.formula, cellObj.row - master.row, cellObj.col - master.col)
          : "#REF!";
      }
      if (formula === "") continue;
      cellObj.formula = formula;
      formulas.push({ ref, formula, cachedValue: rawV, cachedTypedValue: cellObj.value, rawType });
    }

    sheets.push({ name, rows, cells, formulas });
  });

  return { sheets };
}

// ---- Independent JS Formula Recalculator ----
class FormulaError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function tokenizeFormula(expr) {
  const tokens = [];
  let i = 0;
  const s = expr.startsWith("=") ? expr.slice(1) : expr;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let val = "";
      while (j < s.length) {
        if (s[j] === '"' && s[j + 1] === '"') {
          val += '"';
          j += 2;
        } else if (s[j] === '"') {
          j++;
          break;
        } else {
          val += s[j++];
        }
      }
      tokens.push({ type: "string", value: val });
      i = j;
      continue;
    }
    if (ch === "'") {
      // Quoted sheet reference: 'Sheet Name'!A1 or 'Sheet Name'!A1:B2
      let j = i + 1;
      let sheetName = "";
      while (j < s.length) {
        if (s[j] === "'" && s[j + 1] === "'") {
          sheetName += "'";
          j += 2;
        } else if (s[j] === "'") {
          j++;
          break;
        } else {
          sheetName += s[j++];
        }
      }
      if (s[j] === "!") {
        j++;
        const refMatch = /^(\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?)/.exec(s.slice(j));
        if (!refMatch) throw new FormulaError("#REF!");
        tokens.push({ type: "ref", sheet: sheetName, ref: refMatch[1] });
        i = j + refMatch[1].length;
        continue;
      }
      throw new FormulaError("#NAME?");
    }
    if (ch === "#") {
      const errMatch = /^#(REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!)/.exec(s.slice(i));
      if (errMatch) {
        tokens.push({ type: "error", value: `#${errMatch[1]}` });
        i += errMatch[0].length;
        continue;
      }
    }
    const twoChar = s.slice(i, i + 2);
    if (twoChar === "<=" || twoChar === ">=" || twoChar === "<>" || twoChar === "!=") {
      tokens.push({ type: "op", value: twoChar });
      i += 2;
      continue;
    }
    if ("+-*/=<>(),;:".includes(ch)) {
      if (ch === "(" || ch === ")" || ch === "," || ch === ";") {
        tokens.push({ type: "punct", value: ch });
      } else {
        tokens.push({ type: "op", value: ch });
      }
      i++;
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(s[i + 1] ?? ""))) {
      const numMatch = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
      if (numMatch) {
        tokens.push({ type: "number", value: Number(numMatch[0]) });
        i += numMatch[0].length;
        continue;
      }
    }
    // Sheet!Ref, Range A1:B2, CellRef, Function or Boolean
    const sheetRefMatch = /^([A-Za-z0-9_.\u4e00-\u9fff]+)!(\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?)/.exec(s.slice(i));
    if (sheetRefMatch) {
      tokens.push({ type: "ref", sheet: sheetRefMatch[1], ref: sheetRefMatch[2] });
      i += sheetRefMatch[0].length;
      continue;
    }
    const rangeMatch = /^(\$?[A-Za-z]+\$?\d+:\$?[A-Za-z]+\$?\d+)/.exec(s.slice(i));
    if (rangeMatch) {
      tokens.push({ type: "ref", sheet: null, ref: rangeMatch[1] });
      i += rangeMatch[0].length;
      continue;
    }
    const identMatch = /^(\$?[A-Za-z_][A-Za-z0-9_$.]*)/.exec(s.slice(i));
    if (identMatch) {
      const raw = identMatch[1];
      const upper = raw.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") {
        tokens.push({ type: "boolean", value: upper === "TRUE" });
      } else if (s[i + raw.length] === "(") {
        tokens.push({ type: "func", value: upper });
      } else if (parseCellRef(raw)) {
        tokens.push({ type: "ref", sheet: null, ref: raw });
      } else {
        tokens.push({ type: "ident", value: raw });
      }
      i += raw.length;
      continue;
    }
    throw new FormulaError("#VALUE!");
  }
  return tokens;
}

function createWorkbookEvaluator(sheets) {
  const sheetByName = new Map();
  for (const sh of sheets) {
    sheetByName.set(sh.name, sh);
    sheetByName.set(sh.name.toLowerCase(), sh);
  }
  const memo = new Map();
  const visiting = new Set();

  function getSheet(name) {
    const sh = sheetByName.get(name) ?? sheetByName.get(name.toLowerCase());
    if (!sh) throw new FormulaError("#REF!");
    return sh;
  }

  function evalCell(sheetName, refStr) {
    const parsed = parseCellRef(refStr);
    if (!parsed) throw new FormulaError("#REF!");
    const sh = getSheet(sheetName);
    const key = `${sh.name}!${parsed.normalized}`;
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(key)) throw new FormulaError("#REF!");

    const cell = sh.cells.get(parsed.normalized);
    if (!cell) return null;
    if (cell.formula) {
      visiting.add(key);
      try {
        const val = evalFormulaExpr(sh.name, cell.formula);
        memo.set(key, val);
        return val;
      } finally {
        visiting.delete(key);
      }
    }
    if (typeof cell.value === "string" && EXCEL_ERROR_RE.test(cell.value.trim())) {
      throw new FormulaError(cell.value.trim());
    }
    return cell.value ?? null;
  }

  function expandRefValues(defaultSheet, refToken) {
    const targetSheet = refToken.sheet ?? defaultSheet;
    const parts = refToken.ref.split(":");
    if (parts.length === 1) {
      return [evalCell(targetSheet, parts[0])];
    }
    if (parts.length === 2) {
      const a = parseCellRef(parts[0]);
      const b = parseCellRef(parts[1]);
      if (!a || !b) throw new FormulaError("#REF!");
      getSheet(targetSheet);
      const r1 = Math.min(a.row, b.row);
      const r2 = Math.max(a.row, b.row);
      const c1 = Math.min(a.col, b.col);
      const c2 = Math.max(a.col, b.col);
      const vals = [];
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          vals.push(evalCell(targetSheet, `${colIndexToLetters(c)}${String(r)}`));
        }
      }
      return vals;
    }
    throw new FormulaError("#REF!");
  }

  function toNumber(v) {
    if (v === null || v === undefined || v === "") return 0;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new FormulaError("#VALUE!");
    return n;
  }

  function evalFormulaExpr(currentSheet, formula) {
    const tokens = tokenizeFormula(formula);
    let pos = 0;

    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    function parseComparison() {
      let left = parseAdditive();
      while (peek() && peek().type === "op" && ["=", "<>", "!=", "<", ">", "<=", ">="].includes(peek().value)) {
        const op = next().value;
        const right = parseAdditive();
        if (op === "=") left = left === right;
        else if (op === "<>" || op === "!=") left = left !== right;
        else if (op === "<") left = toNumber(left) < toNumber(right);
        else if (op === ">") left = toNumber(left) > toNumber(right);
        else if (op === "<=") left = toNumber(left) <= toNumber(right);
        else if (op === ">=") left = toNumber(left) >= toNumber(right);
      }
      return left;
    }

    function parseAdditive() {
      let left = parseMultiplicative();
      while (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = next().value;
        const right = parseMultiplicative();
        left = op === "+" ? toNumber(left) + toNumber(right) : toNumber(left) - toNumber(right);
      }
      return left;
    }

    function parseMultiplicative() {
      let left = parseUnary();
      while (peek() && peek().type === "op" && (peek().value === "*" || peek().value === "/")) {
        const op = next().value;
        const right = parseUnary();
        if (op === "*") {
          left = toNumber(left) * toNumber(right);
        } else {
          const denom = toNumber(right);
          if (denom === 0) throw new FormulaError("#DIV/0!");
          left = toNumber(left) / denom;
        }
      }
      return left;
    }

    function parseUnary() {
      if (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = next().value;
        const val = parseUnary();
        return op === "-" ? -toNumber(val) : toNumber(val);
      }
      return parsePrimary();
    }

    function collectRangeOrArgValues() {
      const tok = peek();
      if (tok && tok.type === "ref" && tok.ref.includes(":")) {
        next();
        return expandRefValues(currentSheet, tok);
      }
      return [parseComparison()];
    }

    function parseFunctionCall(name) {
      next(); // "("
      if (name === "IF") {
        const cond = parseComparison();
        if (!peek() || peek().type !== "punct" || (peek().value !== "," && peek().value !== ";")) {
          throw new FormulaError("#VALUE!");
        }
        next();
        let thenNode;
        let elseNode;
        if (cond) {
          thenNode = parseComparison();
          if (peek() && peek().type === "punct" && (peek().value === "," || peek().value === ";")) {
            next();
            skipExpr();
          }
          if (!peek() || peek().type !== "punct" || peek().value !== ")") throw new FormulaError("#VALUE!");
          next();
          return thenNode;
        } else {
          skipExpr();
          if (peek() && peek().type === "punct" && (peek().value === "," || peek().value === ";")) {
            next();
            elseNode = parseComparison();
          } else {
            elseNode = false;
          }
          if (!peek() || peek().type !== "punct" || peek().value !== ")") throw new FormulaError("#VALUE!");
          next();
          return elseNode;
        }
      }

      const rawGroups = [];
      if (!(peek() && peek().type === "punct" && peek().value === ")")) {
        while (true) {
          rawGroups.push(...collectRangeOrArgValues());
          if (peek() && peek().type === "punct" && (peek().value === "," || peek().value === ";")) {
            next();
          } else {
            break;
          }
        }
      }
      if (!peek() || peek().type !== "punct" || peek().value !== ")") throw new FormulaError("#VALUE!");
      next();

      const nums = rawGroups.filter((v) => typeof v === "number" && Number.isFinite(v));
      switch (name) {
        case "SUM":
          return nums.reduce((a, b) => a + b, 0);
        case "AVERAGE":
          if (nums.length === 0) throw new FormulaError("#DIV/0!");
          return nums.reduce((a, b) => a + b, 0) / nums.length;
        case "MIN":
          return nums.length === 0 ? 0 : Math.min(...nums);
        case "MAX":
          return nums.length === 0 ? 0 : Math.max(...nums);
        case "COUNT":
          return nums.length;
        case "COUNTA":
          return rawGroups.filter((v) => v !== null && v !== undefined && v !== "").length;
        case "ABS":
          if (rawGroups.length !== 1) throw new FormulaError("#VALUE!");
          return Math.abs(toNumber(rawGroups[0]));
        case "ROUND": {
          if (rawGroups.length < 1 || rawGroups.length > 2) throw new FormulaError("#VALUE!");
          const val = toNumber(rawGroups[0]);
          const digits = rawGroups.length === 2 ? toNumber(rawGroups[1]) : 0;
          const factor = 10 ** digits;
          if (!Number.isFinite(factor) || factor === 0) throw new FormulaError("#NUM!");
          // Excel rounds halves away from zero, unlike Math.round's toward +Infinity.
          const scaled = val * factor;
          if (!Number.isFinite(scaled)) throw new FormulaError("#NUM!");
          const magnitude = Math.round(Math.abs(scaled) + Number.EPSILON * Math.abs(scaled));
          return (val < 0 ? -magnitude : magnitude) / factor;
        }
        default:
          throw new FormulaError("#NAME?");
      }
    }

    function skipExpr() {
      let depth = 0;
      while (peek()) {
        const t = peek();
        if (t.type === "punct" && t.value === "(") {
          depth++;
          next();
        } else if (t.type === "punct" && t.value === ")") {
          if (depth === 0) return;
          depth--;
          next();
        } else if (depth === 0 && t.type === "punct" && (t.value === "," || t.value === ";")) {
          return;
        } else {
          next();
        }
      }
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) throw new FormulaError("#VALUE!");
      if (tok.type === "number" || tok.type === "string" || tok.type === "boolean") {
        next();
        return tok.value;
      }
      if (tok.type === "error") {
        next();
        throw new FormulaError(tok.value);
      }
      if (tok.type === "func") {
        next();
        if (!peek() || peek().type !== "punct" || peek().value !== "(") throw new FormulaError("#VALUE!");
        return parseFunctionCall(tok.value);
      }
      if (tok.type === "ref") {
        next();
        if (tok.ref.includes(":")) throw new FormulaError("#VALUE!");
        return evalCell(tok.sheet ?? currentSheet, tok.ref);
      }
      if (tok.type === "punct" && tok.value === "(") {
        next();
        const val = parseComparison();
        if (!peek() || peek().type !== "punct" || peek().value !== ")") throw new FormulaError("#VALUE!");
        next();
        return val;
      }
      throw new FormulaError("#NAME?");
    }

    const res = parseComparison();
    if (pos < tokens.length) throw new FormulaError("#VALUE!");
    return res;
  }

  return {
    evaluateCell: evalCell,
    evaluateFormula: evalFormulaExpr,
  };
}

function valuesMatch(evaluated, cachedValue, rawType) {
  if (cachedValue === undefined) return false;
  if (typeof evaluated === "number") {
    const num = Number(cachedValue);
    return Number.isFinite(num) && Math.abs(num - evaluated) <= 1e-6;
  }
  if (typeof evaluated === "boolean") {
    if (rawType === "b") {
      const b = cachedValue === "1" || cachedValue.toLowerCase() === "true";
      return b === evaluated;
    }
    return String(cachedValue).toUpperCase() === String(evaluated).toUpperCase();
  }
  if (evaluated === null) {
    return cachedValue === "" || cachedValue === "0";
  }
  return String(cachedValue) === String(evaluated);
}

async function fileExists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function handleInspect(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parseXlsxRaw(buf);
  const maxRows = typeof args.maxRows === "number" && args.maxRows > 0 ? Math.min(args.maxRows, 200) : 50;

  const summary = parsed.sheets.map((sh) => {
    const preview = sh.rows.slice(0, maxRows).map((r) =>
      r.map((c) => (c.formula ? { ref: c.ref, formula: c.formula, value: c.value } : c.value)),
    );
    return {
      name: sh.name,
      rowCount: sh.rows.length,
      formulaCount: sh.formulas.length,
      formulas: sh.formulas,
      previewRows: preview,
      truncated: sh.rows.length > maxRows,
    };
  });
  return { ok: true, path: filePath, sheetCount: parsed.sheets.length, sheets: summary };
}

async function handleCreateWorkbook(args) {
  const filePath = resolve(String(args.path ?? ""));
  const overwrite = args.overwrite === true;
  if (!args.path || typeof args.path !== "string") {
    throw new Error("Missing required parameter: path");
  }
  if (!Array.isArray(args.sheets) || args.sheets.length === 0) {
    throw new Error("Missing required non-empty array: sheets");
  }
  if (!overwrite && (await fileExists(filePath))) {
    throw new Error(`Refusing to overwrite existing file: ${filePath}. Pass overwrite: true or choose a new output path.`);
  }

  // Build in-memory sheet map so formula cells without explicit cached `value` get accurately populated
  const rawSheets = args.sheets.map((s) => {
    const cells = new Map();
    const rows = Array.isArray(s.rows) ? s.rows : [];
    rows.forEach((row, rIdx) => {
      if (!Array.isArray(row)) return;
      row.forEach((cell, cIdx) => {
        const ref = `${colIndexToLetters(cIdx + 1)}${String(rIdx + 1)}`;
        if (cell && typeof cell === "object" && "formula" in cell) {
          cells.set(ref, { ref, row: rIdx + 1, col: cIdx + 1, formula: String(cell.formula).replace(/^=/, ""), value: cell.value ?? null });
        } else {
          cells.set(ref, { ref, row: rIdx + 1, col: cIdx + 1, value: cell ?? null });
        }
      });
    });
    return { name: String(s.name), rows, cells };
  });
  const evaluator = createWorkbookEvaluator(rawSheets);

  const wb = new ExcelJS.Workbook();
  const sheetStats = [];
  for (const s of args.sheets) {
    const ws = wb.addWorksheet(String(s.name), {
      ...(s.freezeHeader === true ? { views: [{ state: "frozen", ySplit: 1 }] } : {}),
    });
    const rows = Array.isArray(s.rows) ? s.rows : [];
    const colWidths = new Map();
    let formulaCount = 0;

    rows.forEach((row, rIdx) => {
      if (!Array.isArray(row)) return;
      const excelRow = ws.getRow(rIdx + 1);
      row.forEach((cell, cIdx) => {
        const colIdx = cIdx + 1;
        const excelCell = excelRow.getCell(colIdx);
        if (cell === null || cell === undefined) {
          // Preserve null/missing cells — never coerce to 0
          excelCell.value = null;
        } else if (typeof cell === "object" && "formula" in cell) {
          formulaCount++;
          const cleanFormula = String(cell.formula).replace(/^=/, "");
          let resultVal = cell.value;
          if (resultVal === undefined) {
            try {
              resultVal = evaluator.evaluateFormula(String(s.name), cleanFormula);
            } catch (err) {
              resultVal = err instanceof FormulaError ? { error: err.code } : undefined;
            }
          }
          if (resultVal && typeof resultVal === "object" && "error" in resultVal) {
            excelCell.value = { formula: cleanFormula, result: resultVal };
          } else if (resultVal !== undefined && resultVal !== null) {
            excelCell.value = { formula: cleanFormula, result: resultVal };
          } else {
            excelCell.value = { formula: cleanFormula };
          }
          if (typeof cell.numFmt === "string") excelCell.numFmt = cell.numFmt;
        } else {
          excelCell.value = cell;
        }
        const textLen = String(
          cell && typeof cell === "object" && "formula" in cell ? (cell.value ?? cell.formula) : (cell ?? ""),
        ).length;
        colWidths.set(colIdx, Math.max(colWidths.get(colIdx) ?? 10, Math.min(48, textLen + 4)));
      });
      if (rIdx === 0 && rows.length > 1) {
        excelRow.font = { bold: true };
      }
      excelRow.commit();
    });

    if (Array.isArray(s.columnWidths)) {
      s.columnWidths.forEach((w, idx) => {
        if (typeof w === "number" && w > 0) ws.getColumn(idx + 1).width = w;
      });
    } else {
      for (const [colIdx, w] of colWidths) ws.getColumn(colIdx).width = w;
    }

    sheetStats.push({ name: String(s.name), rowCount: rows.length, formulaCount });
  }

  await mkdir(dirname(filePath), { recursive: true });
  const outBuf = Buffer.from(await wb.xlsx.writeBuffer());
  await writeFile(filePath, outBuf);
  return { ok: true, path: filePath, bytes: outBuf.length, sheets: sheetStats };
}

async function handleRecalcAndVerify(args) {
  const filePath = resolve(String(args.path ?? ""));
  const buf = await readFile(filePath);
  const parsed = parseXlsxRaw(buf);
  const evaluator = createWorkbookEvaluator(parsed.sheets);

  const errors = [];
  const staleFormulas = [];
  const evaluatedFormulas = [];

  for (const sh of parsed.sheets) {
    // Check non-formula cells for literal Excel error strings
    for (const [ref, cell] of sh.cells) {
      if (!cell.formula && (cell.rawType === "e" || (typeof cell.value === "string" && EXCEL_ERROR_RE.test(cell.value.trim())))) {
        errors.push({ sheet: sh.name, ref, error: String(cell.value), source: "cell" });
      }
    }
    for (const f of sh.formulas) {
      if (f.rawType === "e" || (typeof f.cachedValue === "string" && EXCEL_ERROR_RE.test(f.cachedValue.trim()))) {
        errors.push({ sheet: sh.name, ref: f.ref, formula: f.formula, error: f.cachedValue, source: "cached" });
      }
      try {
        const evaluated = evaluator.evaluateCell(sh.name, f.ref);
        const matchesCached = valuesMatch(evaluated, f.cachedValue, f.rawType);
        evaluatedFormulas.push({
          sheet: sh.name,
          ref: f.ref,
          formula: f.formula,
          evaluated,
          cachedValue: f.cachedValue ?? null,
          matchesCached,
        });
        if (!matchesCached) {
          staleFormulas.push({
            sheet: sh.name,
            ref: f.ref,
            formula: f.formula,
            evaluated,
            cachedValue: f.cachedValue ?? null,
            reason: f.cachedValue === undefined ? "missing cached value" : "cached value differs from recalculated value",
          });
        }
      } catch (err) {
        const code = err instanceof FormulaError ? err.code : String(err instanceof Error ? err.message : err);
        errors.push({ sheet: sh.name, ref: f.ref, formula: f.formula, error: code, source: "recalc" });
      }
    }
  }

  const valid = errors.length === 0 && staleFormulas.length === 0;
  return {
    ok: valid,
    valid,
    path: filePath,
    sheetCount: parsed.sheets.length,
    formulaCount: evaluatedFormulas.length + errors.filter((e) => e.source === "recalc").length,
    errors,
    staleFormulas,
    evaluatedFormulas,
  };
}

const server = new Server(
  { name: "office-xlsx", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "xlsx_inspect",
      description: "Inspect an existing .xlsx workbook: list sheets, formulas, cached values, and row previews.",
      annotations: { title: "Inspect XLSX Workbook", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .xlsx file to inspect." },
          maxRows: { type: "number", description: "Maximum preview rows per sheet (default 50, max 200)." },
        },
        required: ["path"],
      },
    },
    {
      name: "xlsx_create_workbook",
      description: "Create an editable .xlsx workbook with multiple sheets, formulas, and preserved missing/null cells. Refuses to overwrite existing files unless overwrite: true.",
      annotations: { title: "Create XLSX Workbook", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Output .xlsx file path." },
          overwrite: { type: "boolean", description: "Allow overwriting an existing file (default false)." },
          sheets: {
            type: "array",
            description: "Array of worksheet definitions.",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Worksheet name." },
                freezeHeader: { type: "boolean", description: "Freeze top row (default false)." },
                columnWidths: { type: "array", items: { type: "number" } },
                rows: {
                  type: "array",
                  description: "2D array of cell values (string, number, boolean, null, or { formula, value?, numFmt? }).",
                  items: { type: "array" },
                },
              },
              required: ["name", "rows"],
            },
          },
        },
        required: ["path", "sheets"],
      },
    },
    {
      name: "xlsx_recalc_and_verify",
      description: "Independently recalculate XLSX formulas (SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, IF, arithmetic) and detect formula errors (#REF!, #DIV/0!, #VALUE!, #NAME?, #N/A) or stale cached values.",
      annotations: { title: "Recalculate and Verify XLSX Formulas", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the .xlsx file to verify." },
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
    if (name === "xlsx_inspect") result = await handleInspect(args);
    else if (name === "xlsx_create_workbook") result = await handleCreateWorkbook(args);
    else if (name === "xlsx_recalc_and_verify") result = await handleRecalcAndVerify(args);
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
