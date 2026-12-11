import {
  FilePenLine,
  FileText,
  GitBranch,
  Globe,
  ListChecks,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { classifyToolCategory, type ToolActionCategory } from "../derived/process-summary";

const CATEGORY_ICONS: Readonly<Record<ToolActionCategory, LucideIcon>> = {
  edit: FilePenLine,
  read: FileText,
  search: Search,
  command: Terminal,
  browser: Globe,
  agent: GitBranch,
  plan: ListChecks,
  other: Wrench,
};

export function toolCategoryIcon(category: ToolActionCategory): LucideIcon {
  return CATEGORY_ICONS[category];
}

export function toolIconFor(tool: string): LucideIcon {
  return CATEGORY_ICONS[classifyToolCategory(tool)];
}
