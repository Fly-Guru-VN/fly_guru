import { test } from "node:test";
import assert from "node:assert/strict";
import { isExpensePaidBy, paidByOf, PAID_BY_LABELS, PAID_BY_OPTIONS, EXPENSE_PAID_BY } from "@/lib/expensePaidBy";

test("чей расход: только три значения из CHECK 0079", () => {
  assert.deepEqual([...EXPENSE_PAID_BY], ["own", "shared", "owner"]);
  for (const v of EXPENSE_PAID_BY) assert.equal(isExpensePaidBy(v), true);
  for (const v of ["boss", "", null, undefined, 1]) assert.equal(isExpensePaidBy(v), false);
  assert.equal(paidByOf("owner"), "owner");
  assert.equal(paidByOf(null), "shared", "мусор = общий");
  assert.equal(PAID_BY_LABELS.owner, "за Дениса");
  assert.deepEqual(PAID_BY_OPTIONS.map((o) => o.value), [...EXPENSE_PAID_BY]);
});
