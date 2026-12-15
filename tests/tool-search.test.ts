import { describe, expect, it } from "vitest";
import {
  searchToolCatalog,
  TOOL_SEARCH_DEFAULT_RESULTS,
  TOOL_SEARCH_MAX_QUERY_CHARS,
  TOOL_SEARCH_MAX_RESULTS,
  type ToolCatalogEntry,
} from "../src/agent/tool-search";

function entry(over: Partial<ToolCatalogEntry> & Pick<ToolCatalogEntry, "name">): ToolCatalogEntry {
  return {
    description: "",
    inputSchema: { type: "object", properties: {} },
    source: "mcp",
    active: false,
    ...over,
  };
}

const CATALOG: ToolCatalogEntry[] = [
  entry({
    name: "mcp__plugin_docs_docs__search_pages",
    description: "Search documentation pages by full text query and return matching sections.",
    server: "docs/docs",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  }),
  entry({
    name: "mcp__plugin_ops_ops__delete_workspace",
    description: "Destructive workspace deletion. Requires an administrator token.",
    server: "ops/ops",
  }),
  entry({
    name: "mcp__plugin_mail_mail__send_message",
    description: "发送邮件并回显投递回执。",
    server: "mail/mail",
  }),
  entry({
    name: "read_file",
    description: "Read a workspace file by relative path.",
    source: "static",
    active: true,
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  }),
];

describe("tool catalog search", () => {
  it("ranks an exact identifier above semantic prose", () => {
    const result = searchToolCatalog(CATALOG, "delete_workspace");
    expect(result.ok).toBe(true);
    expect(result.hits[0]?.name).toBe("mcp__plugin_ops_ops__delete_workspace");
    expect(result.hits[0]?.matched).toContain("delete");
  });

  it("returns the exact executable schema object and activation hint without activating", () => {
    const result = searchToolCatalog(CATALOG, "search pages");
    const hit = result.hits.find((h) => h.name === "mcp__plugin_docs_docs__search_pages");
    expect(hit).toBeDefined();
    expect(hit!.inputSchema).toBe(CATALOG[0]!.inputSchema);
    expect(hit!.inputSchemaTruncated).toBeUndefined();
    expect(hit!.active).toBe(false);
    expect(hit!.activation).toEqual({
      tool: "mcp_activate",
      server: "docs/docs",
      tool_name: "mcp__plugin_docs_docs__search_pages",
    });
  });

  it("recovers a Chinese paraphrase by CJK bigrams", () => {
    const result = searchToolCatalog(CATALOG, "投递回执");
    expect(result.hits[0]?.name).toBe("mcp__plugin_mail_mail__send_message");
  });

  it("is deterministic by score then name", () => {
    const first = searchToolCatalog(CATALOG, "workspace");
    const second = searchToolCatalog(CATALOG, "workspace");
    expect(second).toEqual(first);
    const scores = first.hits.map((h) => h.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it("bounds result count even when the caller asks for more", () => {
    const result = searchToolCatalog(CATALOG, "workspace mail pages", { maxResults: 99 });
    expect(result.hits.length).toBeLessThanOrEqual(TOOL_SEARCH_MAX_RESULTS);
  });

  it("rejects empty and overlong queries instead of returning a partial catalog", () => {
    expect(searchToolCatalog(CATALOG, "   ")).toMatchObject({ ok: false, hits: [] });
    const long = searchToolCatalog(CATALOG, "x".repeat(TOOL_SEARCH_MAX_QUERY_CHARS + 1));
    expect(long.ok).toBe(false);
    expect(long.error).toContain(String(TOOL_SEARCH_MAX_QUERY_CHARS));
  });

  it("marks a directory that exceeds the scan cap instead of silently truncating", () => {
    const many = Array.from({ length: 6 }, (_, i) => entry({ name: "hidden_tool_" + String(i), description: "hidden capability" }));
    const result = searchToolCatalog(many, "hidden", { scanLimit: 4, maxResults: 8 });
    expect(result.scanned).toBe(4);
    expect(result.truncated).toBe(true);
    expect(result.hits.every((h) => h.name.match(/^hidden_tool_[0-3]$/))).toBe(true);
  });

  it("searches beyond the old 512-entry window and finds positions 513 and 1000", () => {
    const many = Array.from({ length: 1000 }, (_, i) => entry({
      name: i === 512 || i === 999 ? "late_needle_" + String(i + 1) : "filler_" + String(i + 1),
      description: i === 512 || i === 999 ? "needle capability" : "unrelated capability",
    }));
    const result = searchToolCatalog(many, "needle", { maxResults: 8 });
    expect(result.scanned).toBe(1000);
    expect(result.truncated).toBe(false);
    expect(result.hits.map((hit) => hit.name)).toEqual(expect.arrayContaining([
      "late_needle_513",
      "late_needle_1000",
    ]));
  });

  it("ranks a late exact full name in the default top five ahead of noisy prose", () => {
    const noise = Array.from({ length: 1000 }, (_, index) => entry({
      name: "tool_" + String(index),
      description: "mcp__abc__search_orders ".repeat(20),
    }));
    const targetSchema = {
      type: "object",
      properties: { order_id: { type: "string" } },
      required: ["order_id"],
    };
    const target = entry({
      name: "mcp__abc__search_orders",
      description: "other ".repeat(50),
      inputSchema: targetSchema,
    });
    const result = searchToolCatalog([...noise, target], "mcp__abc__search_orders");

    expect(result.scanned).toBe(1001);
    expect(result.hits).toHaveLength(TOOL_SEARCH_DEFAULT_RESULTS);
    expect(result.hits[0]?.name).toBe("mcp__abc__search_orders");
    expect(result.hits[0]?.inputSchema).toBe(targetSchema);
  });

  it("ranks full-name matches by original case, then bare names, then fuzzy matches", () => {
    const query = "MCP__ABC__SEARCH_ORDERS";
    const exact = entry({
      name: query,
      description: "other ".repeat(100),
    });
    const exactDifferentCase = entry({
      name: query.toLowerCase(),
      description: (query + " ").repeat(100),
    });
    const bare = entry({
      name: "mcp__other__search_orders",
      description: (query + " ").repeat(100),
    });
    const fuzzy = entry({
      name: "search_orders_helper",
      description: "unrelated capability",
    });

    const result = searchToolCatalog(
      [fuzzy, bare, exactDifferentCase, exact],
      query,
      { maxResults: 4 },
    );

    expect(result.hits.map((hit) => hit.name)).toEqual([
      query,
      query.toLowerCase(),
      "mcp__other__search_orders",
      "search_orders_helper",
    ]);
  });

  it("marks result-limit truncation even when the whole catalog was searched", () => {
    const many = Array.from({ length: 10 }, (_, i) => entry({
      name: "matching_tool_" + String(i),
      description: "matching capability",
    }));
    const result = searchToolCatalog(many, "matching", { maxResults: 2 });
    expect(result.scanned).toBe(10);
    expect(result.hits).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("caps result and schema descriptions while preserving the executable input contract", () => {
    const inputSchema = {
      type: "object",
      description: "a".repeat(4096),
      properties: {
        foo: {
          type: "string",
          description: "b".repeat(4096),
          enum: ["fixed", "value"],
        },
        description: {
          type: "string",
          description: "field named description",
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 10,
        },
      },
      required: ["foo", "description", "count"],
      additionalProperties: false,
    };
    const longDescription = "find_large capability " + "detail ".repeat(1000);
    const result = searchToolCatalog([
      entry({ name: "find_large", description: longDescription, inputSchema }),
    ], "find_large");
    const hit = result.hits[0];
    expect(hit).toBeDefined();
    expect(hit!.description.length).toBeLessThan(longDescription.length);
    expect(hit!.description).toContain("…[truncated: 描述 ");
    expect(hit!.inputSchemaTruncated).toBe(true);
    expect(hit!.inputSchema).not.toBe(inputSchema);

    const searchedSchema = hit!.inputSchema as {
      description: string;
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, {
        type: string;
        description?: string;
        enum?: string[];
        minimum?: number;
        maximum?: number;
      }>;
    };
    expect(searchedSchema.description.length).toBeLessThan(inputSchema.description.length);
    expect(searchedSchema.description).toContain("参数说明截断");
    expect(searchedSchema.properties.foo!.description!.length)
      .toBeLessThan(inputSchema.properties.foo.description.length);
    expect(searchedSchema.properties.foo!.description).toContain("参数说明截断");
    expect(searchedSchema.properties.foo!.enum).toEqual(["fixed", "value"]);
    expect(searchedSchema.properties.description).toEqual({
      type: "string",
      description: "field named description",
    });
    expect(searchedSchema.properties.count).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 10,
    });
    expect(searchedSchema.required).toEqual(["foo", "description", "count"]);
    expect(searchedSchema.additionalProperties).toBe(false);

    expect(inputSchema.description).toBe("a".repeat(4096));
    expect(inputSchema.properties.foo.description).toBe("b".repeat(4096));
  });

  it("bounds five 4096-character schema descriptions in the model-facing result", () => {
    const catalog = Array.from({ length: 5 }, (_, index) => entry({
      name: "bounded_" + String(index),
      description: "bounded capability",
      inputSchema: { type: "object", description: "a".repeat(4096) },
    }));
    const result = searchToolCatalog(catalog, "bounded");
    expect(result.hits).toHaveLength(5);
    expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThan(10_000);
    expect(result.hits.every((hit) =>
      hit.inputSchemaTruncated === true &&
      (hit.inputSchema.description as string).length < 4096 &&
      (hit.inputSchema.description as string).includes("参数说明截断")
    )).toBe(true);
    expect(catalog.every((candidate) =>
      (candidate.inputSchema.description as string) === "a".repeat(4096)
    )).toBe(true);
  });
});
