import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const vendor = fileURLToPath(new URL("../src/renderer/vendor/cds-official/", import.meta.url));
const reference = JSON.parse(readFileSync(fileURLToPath(new URL("../outputs/claude-parity-reference-2026-11-24/reference-css.json", import.meta.url)), "utf8")) as {
  shortVersion: string;
  tokensSha256: string;
  componentsSha256: string;
  componentCount: number;
};

describe("P1 pinned CDS baseline", () => {
  it("uses the sealed 6.28899.6 token sheet, not the auto-updated local app", () => {
    const bytes = readFileSync(`${vendor}tokens.css`);
    expect(reference.shortVersion).toBe("6.28899.6");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(reference.tokensSha256);
    expect(bytes.byteLength).toBe(35639);
  });

  it("uses the sealed 55-component extraction", () => {
    const bytes = readFileSync(`${vendor}components.json`);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(reference.componentsSha256);
    expect(reference.componentCount).toBe(55);
  });
});
