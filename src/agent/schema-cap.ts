// JSON Schema 有界裁剪共享叶子：只遍历承载子 schema 的关键字，裁剪 description 字符串；
// const / default / enum / type / required 等契约关键字原样保留，未变更节点复用原引用。
import { isRecord } from "../is-record";

export const SCHEMA_DESCRIPTION_CHAR_LIMIT = 600;

const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);
const SCHEMA_VALUE_KEYS = new Set([
  "additionalProperties",
  "additionalItems",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "contains",
  "contentSchema",
  "items",
  "not",
  "if",
  "then",
  "else",
]);
const SCHEMA_ARRAY_KEYS = new Set(["prefixItems", "allOf", "anyOf", "oneOf"]);

export interface CapSchemaOptions {
  /** description 叶子字符上限；缺省 `SCHEMA_DESCRIPTION_CHAR_LIMIT`。 */
  descriptionLimit?: number;
  /** 可选子 schema 最大嵌套层数；达到上限时以合法 object 占位替换。 */
  maxDepth?: number;
}

export function capSchemaDescription(text: string, limit = SCHEMA_DESCRIPTION_CHAR_LIMIT): string {
  if (text.length <= limit) return text;
  const lineEnd = text.lastIndexOf("\n", limit);
  const cut = lineEnd > Math.floor(limit * 0.5) ? lineEnd : limit;
  return text.slice(0, cut) + " …[参数说明截断]";
}

/** 只遍历 JSON Schema 中承载子 schema 的关键字；const/default/enum 等约束值原样保留。 */
export function capSchemaNode(
  value: unknown,
  tally: { clamped: number },
  opts?: CapSchemaOptions,
  depth = 0,
): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = capSchemaNode(item, tally, opts, depth);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (!isRecord(value)) return value;
  if (opts?.maxDepth !== undefined && depth >= opts.maxDepth) {
    tally.clamped++;
    return { type: "object", description: "[嵌套超 " + String(opts.maxDepth) + " 层，已省略]" };
  }

  let out = value;
  let changed = false;
  const capOwn = (key: string, next: unknown): void => {
    if (next === value[key]) return;
    if (!changed) {
      out = { ...value };
      changed = true;
    }
    out[key] = next;
  };

  if (typeof value.description === "string") {
    const description = capSchemaDescription(value.description, opts?.descriptionLimit);
    if (description !== value.description) {
      tally.clamped++;
      capOwn("description", description);
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (SCHEMA_MAP_KEYS.has(key) && isRecord(child)) {
      let mapOut = child;
      let mapChanged = false;
      for (const [name, schema] of Object.entries(child)) {
        const next = capSchemaNode(schema, tally, opts, depth + 1);
        if (next === schema) continue;
        if (!mapChanged) {
          mapOut = { ...child };
          mapChanged = true;
        }
        mapOut[name] = next;
      }
      if (mapChanged) capOwn(key, mapOut);
      continue;
    }
    if (SCHEMA_VALUE_KEYS.has(key)) {
      capOwn(key, capSchemaNode(child, tally, opts, depth + 1));
      continue;
    }
    if (SCHEMA_ARRAY_KEYS.has(key) && Array.isArray(child)) {
      capOwn(key, capSchemaNode(child, tally, opts, depth + 1));
    }
  }
  return out;
}

export function capJsonSchema(
  schema: Record<string, unknown>,
  opts?: CapSchemaOptions,
): { schema: Record<string, unknown>; clamped: number } {
  const tally = { clamped: 0 };
  return {
    schema: capSchemaNode(schema, tally, opts) as Record<string, unknown>,
    clamped: tally.clamped,
  };
}
