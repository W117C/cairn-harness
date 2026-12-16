import test from "node:test";
import assert from "node:assert/strict";
import { selectDisplayName } from "./selectors.ts";

test("selectDisplayName returns user name for logged-in profile", () => {
  assert.equal(selectDisplayName({ id: "u1", name: "Alice" }), "Alice");
});
