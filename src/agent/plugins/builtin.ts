import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Resolve the repository or packaged app's first-party built-in plugins directory (`<root>/plugins`). */
export function builtinPluginsRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins");
}
