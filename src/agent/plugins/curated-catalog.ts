import { createHash } from "node:crypto";
import type { ForeignCompatibility } from "./foreign";
import type {
  MarketplaceCatalog,
  MarketplaceEntry,
  MarketplaceShelf,
} from "./marketplace";

export type CuratedLicense = "AGPL-3.0-only" | "MIT";

export interface CuratedMarketplaceEntry extends MarketplaceEntry {
  readonly license: CuratedLicense;
  readonly readWriteScope: readonly string[];
  readonly compatibility: ForeignCompatibility;
}

export interface CuratedMarketplaceCatalog extends MarketplaceCatalog {
  readonly entries: readonly CuratedMarketplaceEntry[];
}

function deterministicDigest(id: string, version: string): string {
  return createHash("sha256").update(`cairn-curated:${id}@${version}`).digest("hex");
}

const CURATED_PUBLISHED_AT = "2026-11-01T00:00:00.000Z";
const CURATED_EXPIRES_AT = "2027-11-01T00:00:00.000Z";
const CURATED_HOST = "plugins.cairn-agent.org";

export const CURATED_MARKETPLACE_ENTRIES: readonly CuratedMarketplaceEntry[] = [
  {
    id: "office-xlsx",
    name: "Office XLSX 表格助手",
    summary: "读写、校验与格式化 Excel 工作簿（公式、样式与数据透视表导出）。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "MIT",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/office-xlsx-1.0.0.tgz`,
    sha256: deterministicDigest("office-xlsx", "1.0.0"),
    sizeBytes: 18_432,
    capabilities: { skills: 1, commands: 1, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
    permissions: ["filesystem:read", "filesystem:write"],
    readWriteScope: ["workspace:read", "workspace:write", "skills/"],
    compatibility: "direct",
    minAppVersion: "0.1.0",
  },
  {
    id: "office-docx",
    name: "Office DOCX 文档助手",
    summary: "生成与修订 Word 文档（标题层级、表格、批注与版式导出）。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "MIT",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/office-docx-1.0.0.tgz`,
    sha256: deterministicDigest("office-docx", "1.0.0"),
    sizeBytes: 17_920,
    capabilities: { skills: 1, commands: 1, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
    permissions: ["filesystem:read", "filesystem:write"],
    readWriteScope: ["workspace:read", "workspace:write", "skills/"],
    compatibility: "direct",
    minAppVersion: "0.1.0",
  },
  {
    id: "office-pptx",
    name: "Office PPTX 演示文稿助手",
    summary: "编排与导出 PowerPoint 幻灯片（母版版式、图表占位与演讲备注）。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "MIT",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/office-pptx-1.0.0.tgz`,
    sha256: deterministicDigest("office-pptx", "1.0.0"),
    sizeBytes: 19_200,
    capabilities: { skills: 1, commands: 1, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
    permissions: ["filesystem:read", "filesystem:write"],
    readWriteScope: ["workspace:read", "workspace:write", "skills/"],
    compatibility: "direct",
    minAppVersion: "0.1.0",
  },
  {
    id: "code-review-workflow",
    name: "结构化代码审查工作流",
    summary: "只读差异审查、回归风险清单与测试缺口分析工作流。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "MIT",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/code-review-workflow-1.0.0.tgz`,
    sha256: deterministicDigest("code-review-workflow", "1.0.0"),
    sizeBytes: 14_336,
    capabilities: { skills: 1, commands: 1, agents: 1, hooks: 0, mcp: 0, lsp: 0 },
    permissions: ["filesystem:read"],
    readWriteScope: ["workspace:read", "skills/", "agents/"],
    compatibility: "direct",
    minAppVersion: "0.1.0",
  },
  {
    id: "deep-research-workflow",
    name: "深度研究与引用核验工作流",
    summary: "多源文献检索、证据交叉核验与结构化研究报告生成（需配置外部检索服务）。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "AGPL-3.0-only",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/deep-research-workflow-1.0.0.tgz`,
    sha256: deterministicDigest("deep-research-workflow", "1.0.0"),
    sizeBytes: 21_504,
    capabilities: { skills: 1, commands: 1, agents: 1, hooks: 0, mcp: 1, lsp: 0 },
    permissions: ["filesystem:read", "filesystem:write", "network:https"],
    readWriteScope: ["workspace:read", "workspace:write", "skills/", "agents/"],
    compatibility: "needs-env",
    minAppVersion: "0.1.0",
  },
  {
    id: "release-audit-workflow",
    name: "发布前审计与校验工作流",
    summary: "检查变更范围、运行类型与测试校验门并生成可审计发布摘要。",
    author: "Cairn Curated",
    sourceUrl: "https://github.com/cairn-agent/curated-plugins",
    license: "AGPL-3.0-only",
    version: "1.0.0",
    publishedAt: CURATED_PUBLISHED_AT,
    packageUrl: `https://${CURATED_HOST}/packages/release-audit-workflow-1.0.0.tgz`,
    sha256: deterministicDigest("release-audit-workflow", "1.0.0"),
    sizeBytes: 15_872,
    capabilities: { skills: 1, commands: 1, agents: 0, hooks: 1, mcp: 0, lsp: 0 },
    permissions: ["filesystem:read", "shell:verify"],
    readWriteScope: ["workspace:read", "skills/", "hooks/"],
    compatibility: "direct",
    minAppVersion: "0.1.0",
  },
];

const CURATED_SHELVES: readonly MarketplaceShelf[] = [
  {
    id: "office",
    title: "办公文档（Office）",
    entryIds: ["office-xlsx", "office-docx", "office-pptx"],
  },
  {
    id: "workflows",
    title: "编程与研究工作流",
    entryIds: ["code-review-workflow", "deep-research-workflow", "release-audit-workflow"],
  },
];

export function curatedMarketplaceCatalog(): CuratedMarketplaceCatalog {
  return {
    schemaVersion: 1,
    revision: "curated-2026-11-01",
    generatedAt: CURATED_PUBLISHED_AT,
    expiresAt: CURATED_EXPIRES_AT,
    packageHosts: [CURATED_HOST],
    entries: CURATED_MARKETPLACE_ENTRIES.map((entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities },
      permissions: [...entry.permissions],
      readWriteScope: [...entry.readWriteScope],
    })),
    shelves: CURATED_SHELVES.map((shelf) => ({
      ...shelf,
      entryIds: [...shelf.entryIds],
    })),
  };
}
