import { createHash } from "node:crypto";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { withTimeout } from "../../net";
import type { McpServerConfig } from "./types";

export function mcpTransportType(cfg: McpServerConfig): "stdio" | "http" | "sse" {
  return cfg.type ?? (cfg.command ? "stdio" : cfg.url ? "http" : "stdio");
}

export function mcpCatalogHash(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, (item as Record<string, unknown>)[key]]));
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export interface McpCatalogReview {
  key: string;
  origin: string;
  fingerprint: string;
  tools: string[];
}

const MAX_PAGES = 16;
const MAX_TOOLS = 256;
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

/** Hash the parsed descriptor before any display truncation and independently of page order. */
export async function readRemoteMcpCatalog(
  client: Client,
  cfg: McpServerConfig,
  binding: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ tools: Tool[]; fingerprint: string }> {
  const controller = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const list = async () => {
    const include = new Set(cfg.includeTools ?? []);
    const exclude = new Set(cfg.excludeTools ?? []);
    const cursors = new Set<string>();
    const names = new Set<string>();
    const kept: Tool[] = [];
    let cursor: string | undefined;
    let bytes = 0;
    for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
      requestSignal.throwIfAborted();
      const page = await client.listTools(cursor === undefined ? undefined : { cursor }, { signal: requestSignal });
      bytes += Buffer.byteLength(JSON.stringify(page.tools));
      if (bytes > MAX_CATALOG_BYTES) throw new Error("MCP 目录超过大小上限");
      for (const tool of page.tools) {
        if (!/^[A-Za-z0-9_.-]{1,128}$/u.test(tool.name) || names.has(tool.name)) {
          throw new Error("MCP 目录包含无效或重复的工具名");
        }
        names.add(tool.name);
        if (names.size > MAX_TOOLS) throw new Error("MCP 目录超过工具数上限");
        if ((include.size === 0 || include.has(tool.name)) && !exclude.has(tool.name)) kept.push(tool);
      }
      cursor = page.nextCursor;
      if (cursor === undefined) {
        const sorted = [...kept].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
        return { tools: kept, fingerprint: mcpCatalogHash([binding, sorted]) };
      }
      if (cursors.has(cursor)) throw new Error("MCP 目录分页游标重复");
      cursors.add(cursor);
    }
    throw new Error("MCP 目录超过分页上限");
  };
  try {
    return await withTimeout(list(), timeoutMs, "MCP 远端目录核对");
  } finally {
    controller.abort();
  }
}
