// 第 1156 页：工具栏重命名提交/失焦共用 renameOriginalTitle，不再各自 find。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readAppSurface();

describe("AppToolbar 重命名原始标题", () => {
  it("绑定会话的原始标题只算一次，Enter/blur 共用同一提交 helper", () => {
    expect(src).toContain("const renameOriginalTitle = barRenaming === null ? \"\" : sessions.find((s) => s.id === barRenaming.id)?.title ?? \"\";");
    expect(src.match(/commitHeaderRename\(\{/g)?.length).toBe(2);
    expect(src.match(/id: barRenaming\.id/g)?.length).toBe(2);
    expect(src.match(/originalTitle: renameOriginalTitle/g)?.length).toBe(2);
    expect(src.match(/onRename: renameSessionById/g)?.length).toBe(2);
    expect(src).not.toContain("const original = sessions.find((s) => s.id === barRenaming.id)?.title ?? \"\";");
  });
});
