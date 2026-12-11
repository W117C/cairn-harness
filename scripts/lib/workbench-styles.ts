import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Keep the original global stylesheet's rules in production cascade order. */
export function readWorkbenchStyleFiles(renderer: string): { file: string; text: string }[] {
  const entry = readFileSync(join(renderer, "main.tsx"), "utf8");
  const imports = [...entry.matchAll(/^import "\.\/(styles\.css|styles\/[\w-]+\.css)";$/gm)];
  if (!imports.some((match) => match[1] === "styles.css")) {
    throw new Error("Renderer entry is missing styles.css");
  }
  return imports.map((match) => {
    const file = join(renderer, match[1]);
    return { file, text: readFileSync(file, "utf8") };
  });
}
