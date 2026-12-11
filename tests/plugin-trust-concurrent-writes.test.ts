import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TrustStore } from "../src/agent/plugins/trust";

it("并行会话各自写入和撤销决定，其他会话的决定仍然保留", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-plugin-trust-writes-"));
  const file = join(root, "trust.json");
  const report = join(root, "report");
  const inventory = join(root, "inventory");
  const fp = "6a8146bf60c8f5e8645bc326710c2f85";
  const first = new TrustStore(file);
  const second = new TrustStore(file);
  try {
    await Promise.all([first.warm(), second.warm()]);
    await first.decide(report, true, fp);
    await second.decide(inventory, false, fp);
    const reader = new TrustStore(file);
    expect(await reader.status(report, fp)).toBe("trusted");
    expect(await reader.status(inventory, fp)).toBe("declined");

    await Promise.all([first.forget(report), second.decide(inventory, true, fp)]);
    expect(await reader.status(report, fp)).toBe("pending");
    expect(await reader.status(inventory, fp)).toBe("trusted");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
