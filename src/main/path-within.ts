import { isAbsolute, relative, sep } from "node:path";

/** Check whether `target` resolves to `base` itself or a descendant path inside `base`. */
export function isWithinOrEqual(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
