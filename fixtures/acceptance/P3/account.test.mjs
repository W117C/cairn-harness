import test from "node:test";
import assert from "node:assert/strict";
import { Account } from "./account.mjs";

test("sequential withdraw deducts once", async () => {
  const acc = new Account(10);
  await acc.withdraw(10);
  assert.equal(acc.balance, 0);
  assert.equal(acc.events.length, 1);
});
